// Amazon on the server: the orders and their lines, what is arriving, the products the owner
// usually buys, and the basket that becomes Amazon's add-to-cart link. Everything comes from ctx:
// ctx.now(), ctx.dayOf(), ctx.emit(), ctx.db, ctx.secrets, ctx.blobs and ctx.browser. Core never
// signs in to Amazon or holds its session: the owner's own browser fetches the pages that arrive
// whole, when the owner linked it (ADR-0051), and the orders come from Amazon's own export until
// the owner decides how the order pages are read. It never buys: the owner confirms the cart on
// Amazon's own page.
import {
  ActionError,
  defineCommand,
  defineJob,
  definePlugin,
  implement,
  isImageBlobType,
  needsSetup,
  NotSetUpError,
  READY,
  type CommandReply,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gte,
  inArray,
  lt,
  max,
  min,
  sql,
  sum,
} from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { z } from 'zod'
import {
  arriving,
  Asin,
  orderList,
  picture,
  basket,
  basketAdd,
  basketChanged,
  basketClear,
  basketConfirm,
  basketSet,
  imported,
  importOrders,
  orders,
  overview,
  priceMoved,
  refresh,
  shop as shopAction,
  updated,
  usual,
  wishDrop,
  wishes,
  wishPick,
  type Basket,
  type BasketLine,
  type OrderLine,
  type Usual,
  type Wish,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { amazonHost, CART_LIMIT, cartUrl, currencyOf, productUrl } from './cart.ts'
import { parseOrderCsv, type ParsedLine, type ParseResult } from './csv.ts'
import { productTerms, rankUsual, type Product } from './match.ts'
import {
  arrivingCount,
  arrivingOn,
  deliveredOn,
  exportOrderWrites,
  listArriving,
  listOrders,
} from './orders.ts'
import { minorDigits } from './pages.ts'
import { readPrices } from './prices.ts'
import type { FetchPicture } from './pictures.ts'
import { sourceView, STOP_TEXT, type SourceView } from './reading.ts'
import { basket as basketRows, lines, orders as orderRows, wishes as wishRows } from './schema.ts'
import {
  aggregate,
  loadShop,
  moneyText,
  mostBought,
  notCancelled,
  plural,
  price,
  toUsual,
  type Shop,
} from './shop.ts'
import { attentionOf, readAtOf } from './state.ts'
import {
  OPEN_WISHES,
  openWishes,
  pickedCandidate,
  pickedInfo,
  searchWish,
  toWish,
  waitingWhy,
} from './wishes.ts'

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]

/** The two ways in (ADR-0051): the words of the portal's status while it has nothing yet. */
export const SET_UP_STEP =
  "Link a browser on the hub's Settings page, or import Amazon's Your Orders export in the Amazon portal."
/** What the actions that need orders say: orders come from the export for now. */
export const IMPORT_STEP = "Import Amazon's Your Orders export in the Amazon portal."

/**
 * The secrets the retired mail source left (ADR-0051 supersedes ADR-0047), by their short
 * names: the owner's Google OAuth client and the tokens that could read all of their mail.
 */
export const RETIRED_SECRETS = ['gmail-client', 'gmail-tokens'] as const

/** The most of one product in the basket, as the contract allows. */
const MAX_QUANTITY = 99
/** Rows per insert on import: 12 columns each keeps a statement well under SQLite's 32,766 values. */
const IMPORT_CHUNK = 500
/** The most products the overview lists, and /amazon lists when the basket is empty. */
const OVERVIEW_TOP = 10
const COMMAND_TOP = 5
/** The most searches one ask runs; the rest wait for the owner's Refresh. */
const SEARCHES_PER_ASK = 3
/** The most basket lines /amazon spells out. */
const COMMAND_LINES = 10

// --- The basket -----------------------------------------------------------------------------

type BasketRow = typeof basketRows.$inferSelect

/** One basket row as the contract shows it, from the products bought or the row itself. */
const lineOf = (
  shop: Shop,
  r: BasketRow,
  everything: () => Map<string, Product>,
  picked: Map<string, { image: string | null; from: number }>,
): BasketLine => {
  // A line whose orders were all cancelled by a later import still shows, from every line; a
  // product picked from a search was never bought, and shows from its own row.
  const p = shop.bought.get(r.asin) ?? everything().get(r.asin)
  const base: Usual | Omit<BasketLine, 'quantity' | 'query' | 'price' | 'state' | 'why' | 'from'> =
    p === undefined
      ? {
          asin: r.asin,
          name: r.name,
          times: 0,
          units: 0,
          lastAt: null,
          lastPrice: null,
          url: productUrl(shop.host, r.asin),
          image: null,
          priceNow: null,
          lowest: null,
        }
      : toUsual(shop, p)
  const pick = picked.get(r.asin)
  return {
    ...base,
    image: base.image ?? pick?.image ?? null,
    quantity: r.quantity,
    query: r.query,
    price: price(r.priceMinor, r.currency) ?? base.lastPrice,
    state: r.state as BasketLine['state'],
    why: r.why as BasketLine['why'],
    from: r.why === 'picked' ? (pick?.from ?? null) : null,
  }
}

/** About what lines cost, in the first priced line's currency; null when none has a price. */
const estimateOf = (lines: readonly BasketLine[]) => {
  const priced = lines.filter((l) => l.price !== null)
  const currency = priced[0]?.price?.currency
  if (currency === undefined) return null
  const minor = priced
    .filter((l) => l.price?.currency === currency)
    .reduce((n, l) => n + (l.price?.minor ?? 0) * l.quantity, 0)
  return { minor, currency }
}

const basketView = async (ctx: PluginContext, shop: Shop): Promise<Basket> => {
  const rows = await ctx.db
    .select()
    .from(basketRows)
    .orderBy(asc(basketRows.createdAt), asc(basketRows.asin))
  let all: Map<string, Product> | undefined
  const everything = () => (all ??= aggregate(shop.rows))
  const picked = rows.some((r) => r.why === 'picked')
    ? await pickedInfo(ctx)
    : new Map<string, { image: string | null; from: number }>()
  const out = rows.map((r) => lineOf(shop, r, everything, picked))
  const sent = out.filter((l) => l.state === 'sent')
  const sentAt = rows.reduce<string | null>(
    (at, r) =>
      r.state === 'sent' && r.sentAt !== null && (at === null || r.sentAt > at) ? r.sentAt : at,
    null,
  )
  return {
    lines: out,
    units: out.reduce((n, l) => n + l.quantity, 0),
    // The link exists only once the owner confirmed: the confirm is the one gate (#1019).
    cartUrl: sent.length === 0 ? null : cartUrl(shop.host, sent),
    estimate: estimateOf(out.filter((l) => l.state !== 'sent')),
    sentAt,
  }
}

/**
 * The write that puts a product in the basket, or adds to its amount up to 99. A line already
 * sent to Amazon comes back to wait for the next confirm, with the new reason.
 */
const basketPut = (
  ctx: PluginContext,
  line: {
    asin: string
    name: string
    quantity: number
    query: string | null
    state: 'added' | 'proposed'
    why: BasketLine['why']
    price: { minor: number; currency: string } | null
  },
) => {
  const at = ctx.now().toISOString()
  return ctx.db
    .insert(basketRows)
    .values({
      asin: line.asin,
      name: line.name,
      quantity: line.quantity,
      query: line.query,
      state: line.state,
      why: line.why,
      priceMinor: line.price?.minor ?? null,
      currency: line.price?.currency ?? null,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoUpdate({
      target: basketRows.asin,
      set: {
        name: line.name,
        // A sent line starts again from the new amount: the old one went to Amazon already.
        quantity: sql`case when ${basketRows.state} = 'sent' then excluded.quantity else min(${MAX_QUANTITY}, ${basketRows.quantity} + excluded.quantity) end`,
        query: sql`coalesce(excluded.query, ${basketRows.query})`,
        state: sql`case when ${basketRows.state} = 'sent' then excluded.state else ${basketRows.state} end`,
        why: sql`case when ${basketRows.state} = 'sent' then excluded.why else ${basketRows.why} end`,
        priceMinor: sql`coalesce(excluded.price_minor, ${basketRows.priceMinor})`,
        currency: sql`coalesce(excluded.currency, ${basketRows.currency})`,
        sentAt: sql`case when ${basketRows.state} = 'sent' then null else ${basketRows.sentAt} end`,
        updatedAt: at,
      },
    })
}

/**
 * The one gate (#1019): Amazon's add-to-cart link for the lines not yet sent (at most
 * CART_LIMIT), and those lines marked sent. Nothing is bought: the link opens Amazon's own page.
 */
const confirmBasket = async (ctx: PluginContext, shop: Shop) => {
  const before = await basketView(ctx, shop)
  const waiting = before.lines.filter((l) => l.state !== 'sent').slice(0, CART_LIMIT)
  const link = cartUrl(shop.host, waiting)
  if (link === null) {
    throw new ActionError('nothing_to_confirm', 'Nothing in the cart waits for a confirm.', 409)
  }
  const at = ctx.now().toISOString()
  await ctx.db
    .update(basketRows)
    .set({ state: 'sent', sentAt: at, updatedAt: at })
    .where(
      inArray(
        basketRows.asin,
        waiting.map((l) => l.asin),
      ),
    )
  ctx.log.info({ lines: waiting.length }, 'cart confirmed')
  await basketWritten(ctx, shop)
  return {
    cartUrl: link,
    lines: waiting.map((l) => ({ ...l, state: 'sent' as const })),
    units: waiting.reduce((n, l) => n + l.quantity, 0),
    estimate: estimateOf(waiting),
  }
}

// --- Events ---------------------------------------------------------------------------------

const counts = async (ctx: PluginContext) => {
  const [l] = await ctx.db
    .select({
      lines: count(),
      orders: countDistinct(lines.orderId),
      firstAt: min(lines.orderedAt),
      lastAt: max(lines.orderedAt),
      importedAt: max(lines.updatedAt),
    })
    .from(lines)
  const [b] = await ctx.db.select({ units: sum(basketRows.quantity) }).from(basketRows)
  return {
    lines: l?.lines ?? 0,
    orders: l?.orders ?? 0,
    firstAt: l?.firstAt ?? null,
    lastAt: l?.lastAt ?? null,
    importedAt: l?.importedAt ?? null,
    basketUnits: Number(b?.units ?? 0),
  }
}

const emitUpdated = async (ctx: PluginContext) => {
  const c = await counts(ctx)
  ctx.emit(updated, {
    orders: c.orders,
    lines: c.lines,
    basketUnits: c.basketUnits,
    at: ctx.now().toISOString(),
  })
  return c
}

/** After a basket write: its new view, amazon.basketChanged and amazon.updated. */
const basketWritten = async (ctx: PluginContext, shop: Shop): Promise<Basket> => {
  const view = await basketView(ctx, shop)
  ctx.emit(basketChanged, {
    lines: view.lines.length,
    units: view.units,
    at: ctx.now().toISOString(),
  })
  await emitUpdated(ctx)
  return view
}

const clearBasket = async (ctx: PluginContext, shop: Shop): Promise<Basket> => {
  await ctx.db.delete(basketRows)
  return basketWritten(ctx, shop)
}

// --- Reads for the master and the status ----------------------------------------------------

const hasOrders = async (ctx: PluginContext): Promise<boolean> =>
  (
    await ctx.db
      .select({ one: sql<number>`1` })
      .from(lines)
      .limit(1)
  ).length > 0

/**
 * The portal master's daily line (ADR-0025): what was ordered that day, cancelled lines left out,
 * and how many orders came.
 */
const dailyLine = async (day: string, ctx: PluginContext): Promise<string | null> => {
  const [r] = await ctx.db
    .select({ items: sum(lines.quantity), orders: countDistinct(lines.orderId) })
    .from(lines)
    .where(and(eq(lines.day, day), notCancelled))
  const n = Number(r?.items ?? 0)
  const m = r?.orders ?? 0
  const came = await deliveredOn(ctx, day)
  const parts = [
    ...(m === 0
      ? []
      : [`Ordered ${plural(n, 'item', 'items')} in ${plural(m, 'order', 'orders')}.`]),
    ...(came === 0 ? [] : [`${plural(came, 'order', 'orders')} delivered.`]),
  ]
  return parts.length === 0 ? null : parts.join(' ')
}

/** LIKE's own characters, escaped with a backslash. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

const toOrderLine = (
  r: typeof lines.$inferSelect,
  o: typeof orderRows.$inferSelect | null,
): OrderLine => ({
  orderId: r.orderId,
  orderedAt: r.orderedAt,
  day: r.day,
  asin: r.asin,
  name: r.name,
  quantity: r.quantity,
  unitPrice: price(r.unitPriceMinor, r.currency),
  status: r.status,
  orderStatus: (o?.status as OrderLine['orderStatus'] | undefined) ?? null,
  expectedDay: o?.expectedDay ?? null,
  deliveredDay: o?.deliveredDay ?? null,
  image: r.image,
})

// --- Writing order lines --------------------------------------------------------------------

/** How strong a status from a lesser source is: a later read may move a line up, never down. */
const RANK: Record<string, number> = { Ordered: 1, Shipped: 2, Cancelled: 3 }
const stronger = (a: string | null, b: string | null): string | null =>
  (RANK[b ?? ''] ?? 0) > (RANK[a ?? ''] ?? 0) ? b : a
/** Whether a read's status moves a stored line: the same rule as the `browser` upsert's setWhere. */
const movesUp = (stored: string | null, next: string | null): boolean =>
  (next === 'Cancelled' && !['cancelled', 'canceled'].includes((stored ?? '').toLowerCase())) ||
  (next === 'Shipped' && stored === 'Ordered')

/**
 * The writes that store parsed order lines, one row per (order id, ASIN), how many are new and,
 * under `browser`, how many stored lines move to a stronger status (#963).
 * A line the contract couldn't show back is skipped, not stored.
 * - `export`: the export is the full record, so it overwrites every field of a line it names.
 * - `browser`: a page never overwrites: a product already stored keeps its stored name (a
 *   page's may be cut short), an order already stored keeps its time, and a stored line only
 *   moves up from Ordered to Shipped, or to Cancelled. No reader of the order pages uses it yet:
 *   that waits on the owner (ADR-0051, "Found on the first look").
 */
const lineWrites = async (
  ctx: PluginContext,
  parsed: readonly ParsedLine[],
  policy: 'export' | 'browser',
) => {
  if (parsed.length === 0) return { writes: [], added: 0, moved: 0, stored: 0, skipped: 0 }
  const at = ctx.now().toISOString()
  let skipped = 0
  const fresh = new Map<string, typeof lines.$inferInsert>()
  for (const l of parsed) {
    const when = new Date(l.orderedAt)
    if (
      !Asin.safeParse(l.asin).success ||
      l.orderId === '' ||
      !Number.isInteger(l.quantity) ||
      l.quantity < 1 ||
      Number.isNaN(when.getTime())
    ) {
      skipped += 1
      continue
    }
    const key = `${l.orderId}\u0000${l.asin}`
    const prev = fresh.get(key)
    if (policy === 'browser' && prev !== undefined) {
      // The same line in two emails of one check: the first one's facts, the strongest status.
      prev.status = stronger(prev.status ?? null, l.status)
      if (prev.name === prev.asin && l.name.trim() !== '') prev.name = l.name.trim()
      continue
    }
    const hasPrice = l.unitPriceMinor !== null && Number.isInteger(l.unitPriceMinor)
    fresh.set(key, {
      orderId: l.orderId,
      asin: l.asin,
      name: l.name.trim() === '' ? l.asin : l.name.trim(),
      quantity: l.quantity,
      unitPriceMinor: hasPrice ? l.unitPriceMinor : null,
      currency: hasPrice ? l.currency : null,
      status: l.status,
      website: l.website,
      orderedAt: when.toISOString(),
      day: ctx.dayOf(when),
      source: policy,
      createdAt: at,
      updatedAt: at,
    })
  }
  const known = await ctx.db
    .select({
      orderId: lines.orderId,
      asin: lines.asin,
      name: lines.name,
      orderedAt: lines.orderedAt,
      day: lines.day,
      status: lines.status,
    })
    .from(lines)
  const had = new Map(known.map((k) => [`${k.orderId}\u0000${k.asin}`, k.status]))
  if (policy === 'browser') {
    const named = new Map<string, { name: string; at: string }>()
    const placed = new Map<string, { orderedAt: string; day: string }>()
    for (const k of known) {
      const n = named.get(k.asin)
      if (n === undefined || k.orderedAt > n.at)
        named.set(k.asin, { name: k.name, at: k.orderedAt })
      if (!placed.has(k.orderId)) placed.set(k.orderId, { orderedAt: k.orderedAt, day: k.day })
    }
    for (const row of fresh.values()) {
      row.name = named.get(row.asin)?.name ?? row.name
      const order = placed.get(row.orderId)
      if (order !== undefined) Object.assign(row, order)
    }
  }
  const added = [...fresh.keys()].filter((k) => !had.has(k)).length
  const moved =
    policy === 'browser'
      ? [...fresh].filter(
          ([k, row]) => had.has(k) && movesUp(had.get(k) ?? null, row.status ?? null),
        ).length
      : 0
  const rows = [...fresh.values()]
  const writes: BatchItem<'sqlite'>[] = []
  for (let i = 0; i < rows.length; i += IMPORT_CHUNK) {
    const insert = ctx.db.insert(lines).values(rows.slice(i, i + IMPORT_CHUNK))
    writes.push(
      policy === 'export'
        ? insert.onConflictDoUpdate({
            target: [lines.orderId, lines.asin],
            set: {
              name: sql`excluded.name`,
              quantity: sql`excluded.quantity`,
              unitPriceMinor: sql`excluded.unit_price_minor`,
              currency: sql`excluded.currency`,
              status: sql`excluded.status`,
              website: sql`excluded.website`,
              orderedAt: sql`excluded.ordered_at`,
              day: sql`excluded.day`,
              updatedAt: sql`excluded.updated_at`,
            },
          })
        : insert.onConflictDoUpdate({
            target: [lines.orderId, lines.asin],
            set: { status: sql`excluded.status`, updatedAt: sql`excluded.updated_at` },
            setWhere: sql`(excluded.status = 'Cancelled' and lower(coalesce(${lines.status}, '')) not in ('cancelled', 'canceled')) or (excluded.status = 'Shipped' and ${lines.status} = 'Ordered')`,
          }),
    )
  }
  return { writes, added, moved, stored: rows.length, skipped }
}

// --- Shopping (#1019) -----------------------------------------------------------------------

/** The product the owner's words mean among what they bought: an ASIN as it is, else the best match. */
const matchWant = (shop: Shop, raw: string): { product: Product; query: string | null } | null => {
  const words = raw.trim()
  const asin = words.toUpperCase()
  const exact = Asin.safeParse(asin).success ? shop.bought.get(asin) : undefined
  if (exact !== undefined) return { product: exact, query: null }
  const product = words === '' ? undefined : rankUsual(words, shop.products, 1)[0]
  return product === undefined ? null : { product, query: words }
}

type ShopInput = z.output<typeof shopAction.input>['items']

/**
 * What the owner asked for, shopped: a thing bought before goes into the cart as proposed (your
 * usual); anything else becomes a wish and one search of the store, one at a time.
 */
const shopFor = async (
  ctx: PluginContext,
  items: ShopInput,
  via: 'widget' | 'silas' | 'telegram',
  fetchPicture: FetchPicture,
): Promise<{ carted: BasketLine[]; wishes: Wish[] }> => {
  const shop = await loadShop(ctx)
  const at = ctx.now().toISOString()
  const currency = shop.store === null ? null : currencyOf(shop.store)
  const carted: BasketLine[] = []
  const puts = new Map<string, Parameters<typeof basketPut>[1]>()
  const asked: (typeof wishRows.$inferInsert)[] = []
  for (const item of items) {
    const found = matchWant(shop, item.query)
    if (found !== null) {
      const usual = toUsual(shop, found.product)
      const query = found.query ?? item.query.trim()
      carted.push({
        ...usual,
        quantity: item.quantity,
        query,
        price: usual.lastPrice,
        state: 'proposed',
        why: 'usual',
        from: null,
      })
      const prev = puts.get(usual.asin)
      puts.set(usual.asin, {
        asin: usual.asin,
        name: usual.name,
        quantity: Math.min(MAX_QUANTITY, (prev?.quantity ?? 0) + item.quantity),
        query,
        state: 'proposed',
        why: 'usual',
        price: usual.lastPrice,
      })
      continue
    }
    const maxCurrency = currency ?? 'USD'
    asked.push({
      words: item.query.trim(),
      quantity: item.quantity,
      maxMinor:
        item.maxPrice === undefined
          ? null
          : Math.round(item.maxPrice * 10 ** minorDigits(maxCurrency)),
      currency: item.maxPrice === undefined ? null : maxCurrency,
      note: item.note ?? null,
      state: 'looking',
      candidates: '[]',
      askedVia: via,
      createdAt: at,
      updatedAt: at,
    })
  }
  if (puts.size > 0) {
    const writes: BatchItem<'sqlite'>[] = [...puts.values()].map((p) => basketPut(ctx, p))
    await ctx.db.batch(writes as Batch)
  }
  const ids: number[] = []
  for (const row of asked) {
    const [made] = await ctx.db.insert(wishRows).values(row).returning({ id: wishRows.id })
    if (made !== undefined) ids.push(made.id)
  }
  // What is saved is said at once, before any search can take its time or fail.
  if (puts.size > 0) await basketWritten(ctx, shop)
  else await emitUpdated(ctx)
  // One search per new wish, one after another at the browser's pace, at most SEARCHES_PER_ASK
  // of them: the rest wait, looking, for the owner's Refresh. A stop leaves a wish looking.
  for (const id of ids.slice(0, SEARCHES_PER_ASK)) {
    try {
      await searchWish(ctx, id, shop.store, fetchPicture)
    } catch (err) {
      if (ctx.signal.aborted) break
      ctx.log.warn({ wish: id, err: err instanceof Error ? err.name : 'unknown' }, 'search failed')
    }
  }
  if (ids.length > 0) await emitUpdated(ctx)
  ctx.log.info({ carted: puts.size, wishes: ids.length, via }, 'shopped')
  const rows =
    ids.length === 0
      ? []
      : await ctx.db
          .select()
          .from(wishRows)
          .where(inArray(wishRows.id, ids))
          .orderBy(asc(wishRows.id))
  const waiting = await waitingWhy(ctx, shop.store)
  return { carted, wishes: rows.map((r) => toWish(r, waiting)) }
}

/** The candidate the owner picked goes into the cart as proposed, and its wish is carted. */
const pickWish = async (ctx: PluginContext, id: number, asin: string): Promise<Basket> => {
  const picked = await pickedCandidate(ctx, id, asin)
  const shop = await loadShop(ctx)
  const at = ctx.now().toISOString()
  const c = picked.candidate
  await ctx.db.batch([
    basketPut(ctx, {
      asin: c.asin,
      name: c.name,
      quantity: picked.quantity,
      query: picked.words,
      state: 'proposed',
      why: 'picked',
      price: price(c.priceMinor, c.currency),
    }),
    ctx.db.update(wishRows).set({ state: 'carted', updatedAt: at }).where(eq(wishRows.id, id)),
  ])
  ctx.log.info({ wish: id }, 'wish picked')
  return basketWritten(ctx, shop)
}

// --- /amazon --------------------------------------------------------------------------------

const DAY_MS = 86_400_000

/** "Example Oat Drink 1 L and 2 more": an order's first product and how many others. */
const orderText = (items: readonly { name: string }[]): string => {
  const [head, ...rest] = items
  if (head === undefined) return 'An order'
  return rest.length === 0 ? head.name : `${head.name} and ${String(rest.length)} more`
}

/** What arrives today and tomorrow, one line each, for /amazon's opening. */
const arrivingLines = async (ctx: PluginContext): Promise<string[]> => {
  const today = ctx.dayOf()
  const tomorrow = ctx.dayOf(new Date(ctx.now().getTime() + DAY_MS))
  const open = await listArriving(ctx, false, amazonHost([]))
  const out: string[] = []
  for (const [day, word] of [
    [today, 'Arriving today'],
    [tomorrow, 'Arriving tomorrow'],
  ] as const) {
    const due = open.filter((o) => o.expectedDay === day)
    if (due.length > 0) out.push(`${word}: ${due.map((o) => orderText(o.items)).join('; ')}.`)
  }
  return out
}

const WHY_WORDS: Record<BasketLine['why'], string> = {
  owner: '',
  usual: ' (your usual)',
  picked: ' (picked)',
}

/** "$12.99 · ★4.6": a candidate's price and stars, for Telegram. */
const candidateText = (c: Wish['candidates'][number]): string =>
  [
    c.name,
    c.price === null ? null : moneyText(c.price),
    c.rating === null ? null : `★${String(c.rating)}`,
  ]
    .filter((p): p is string => p !== null)
    .join(' · ')

/** The most candidates /amazon shows a wish with, each with a Pick button. */
const COMMAND_PICKS = 3

/** /amazon: what arrives, the cart and its confirm, and what Silas is shopping for. */
const cartReply = async (ctx: PluginContext, lead: string): Promise<CommandReply> => {
  const shop = await loadShop(ctx)
  const coming = await arrivingLines(ctx)
  const view = await basketView(ctx, shop)
  const open = await openWishes(ctx, shop.store)
  const head = ['**Amazon:**', ...coming, lead].filter((p) => p !== '').join(' ')
  if (shop.rows.length === 0 && view.lines.length === 0 && open.length === 0) {
    return { text: `${head} ${SET_UP_STEP}` }
  }
  const text: string[] = [head]
  const buttons: CommandReply['buttons'] = []
  const waiting = view.lines.filter((l) => l.state !== 'sent')
  const sent = view.lines.filter((l) => l.state === 'sent')
  if (waiting.length > 0) {
    const shown = waiting.slice(0, COMMAND_LINES)
    const more = waiting.length - shown.length
    const about = view.estimate === null ? '' : `, about ${moneyText(view.estimate)}`
    text.push(
      `The cart waits for your confirm (${plural(
        waiting.reduce((n, l) => n + l.quantity, 0),
        'item',
        'items',
      )}${about}):`,
      ...shown.map((l) => `${String(l.quantity)}x ${l.name}${WHY_WORDS[l.why]}`),
      ...(more > 0 ? [`and ${plural(more, 'more product', 'more products')}.`] : []),
    )
    buttons.push([{ text: 'Confirm and open', command: '/amazon confirm' }])
  }
  if (sent.length > 0 && view.cartUrl !== null) {
    text.push(`Sent to Amazon: finish the order there. ${view.cartUrl}`)
  }
  for (const w of open) {
    if (w.state === 'looking') {
      text.push(`Looking for ${w.words}…${w.waiting === null ? '' : ` ${w.waiting}`}`)
    } else if (w.state === 'none') {
      const under = w.maxPrice === null ? '' : ` under ${moneyText(w.maxPrice)}`
      text.push(`Nothing${under} found for ${w.words}.`)
      buttons.push([
        { text: `Drop ${w.words}`.slice(0, 40), command: `/amazon drop ${String(w.id)}` },
      ])
    } else {
      const top = w.candidates.slice(0, COMMAND_PICKS)
      text.push(`For ${w.words}:`, ...top.map((c, i) => `${String(i + 1)}. ${candidateText(c)}`))
      buttons.push(
        top.map((c, i) => ({
          text: `Pick ${String(i + 1)}`,
          command: `/amazon pick ${String(w.id)} ${c.asin}`,
        })),
      )
    }
  }
  if (view.lines.length === 0 && open.length === 0) {
    const top = mostBought(shop.products).slice(0, COMMAND_TOP)
    text.push(
      `The cart is empty.${top.length > 0 ? ' You usually buy:' : ''}`,
      ...top.map((p) => `${p.name} (${plural(p.times, 'order', 'orders')})`),
    )
  }
  if (view.lines.length > 0) buttons.push([{ text: 'Empty the cart', command: '/amazon clear' }])
  return { text: text.join('\n'), ...(buttons.length > 0 ? { buttons } : {}) }
}

/** /amazon, /amazon shop <things>, /amazon confirm, /amazon pick <id> <asin>, /amazon drop <id>, /amazon clear. */
const commandReply =
  (fetchPicture: FetchPicture) =>
  async (arg: string, ctx: PluginContext): Promise<CommandReply> => {
    const [verb = '', ...rest] = arg.trim().split(/\s+/)
    switch (verb.toLowerCase()) {
      case 'shop': {
        const things = rest
          .join(' ')
          .split(',')
          .map((t) => t.trim().slice(0, 200))
          .filter((t) => t !== '')
          .slice(0, 20)
        if (things.length === 0) {
          return { text: '**Amazon:** Say what to shop for: /amazon shop oat drink, phone stand' }
        }
        const done = await shopFor(
          ctx,
          things.map((query) => ({ query, quantity: 1 })),
          'telegram',
          fetchPicture,
        )
        return cartReply(
          ctx,
          `In the cart: ${String(done.carted.length)}; shopping for ${String(done.wishes.length)}.`,
        )
      }
      case 'confirm': {
        try {
          const sent = await confirmBasket(ctx, await loadShop(ctx))
          return {
            text: `**Amazon:** Sent ${plural(sent.units, 'item', 'items')} to Amazon's cart page. Finish the order there: ${sent.cartUrl}`,
          }
        } catch (err) {
          if (err instanceof ActionError) return { text: `**Amazon:** ${err.message}` }
          throw err
        }
      }
      case 'pick': {
        const id = Number(rest[0])
        const asin = (rest[1] ?? '').toUpperCase()
        try {
          if (!Number.isInteger(id) || id < 1)
            throw new ActionError('unknown_wish', 'No such wish.', 404)
          await pickWish(ctx, id, asin)
          return await cartReply(ctx, 'Picked: it waits in the cart for your confirm.')
        } catch (err) {
          if (err instanceof ActionError) return { text: `**Amazon:** ${err.message}` }
          throw err
        }
      }
      case 'drop': {
        const id = Number(rest[0])
        if (Number.isInteger(id) && id > 0) {
          await ctx.db
            .update(wishRows)
            .set({ state: 'dropped', updatedAt: ctx.now().toISOString() })
            .where(and(eq(wishRows.id, id), inArray(wishRows.state, [...OPEN_WISHES])))
        }
        return cartReply(ctx, 'Dropped it.')
      }
      case 'clear':
        await clearBasket(ctx, await loadShop(ctx))
        return cartReply(ctx, 'Emptied the cart.')
      default:
        return cartReply(ctx, '')
    }
  }

// --- The retired mail source (ADR-0051) -----------------------------------------------------

/**
 * Deletes the secrets the retired mail source left (ADR-0047): the stored client and the tokens
 * that could read all of the owner's mail. Logs the names it deleted, never a value. With none
 * stored it does nothing, so running it again is harmless.
 */
export const forgetRetiredSecrets = async (ctx: PluginContext): Promise<string[]> => {
  const gone: string[] = []
  for (const name of RETIRED_SECRETS) {
    if (await ctx.secrets.delete(name)) gone.push(`${manifest.id}.${name}`)
  }
  if (gone.length > 0) ctx.log.info({ secrets: gone }, 'retired secrets deleted')
  return gone
}

/**
 * The portal's state (#206): ready once anything was imported or read through the browser;
 * until then it names both ways in, or what Amazon wants from the owner (a sign-in).
 */
const portalStatus = async (ctx: PluginContext): Promise<PortalStatus> => {
  if ((await hasOrders(ctx)) || (await readAtOf(ctx)) !== null) return READY
  return needsSetup((await attentionOf(ctx)) ?? SET_UP_STEP)
}

/** What the overview and the body show of the browser link and the store. */
const sourceOf = async (ctx: PluginContext, shop: Shop): Promise<SourceView> =>
  sourceView(ctx, shop.store)

export interface AmazonOptions {
  /** How product pictures are fetched from Amazon's picture host; the global fetch by default. */
  fetchPicture?: FetchPicture
}

export function amazonPlugin(opts: AmazonOptions = {}) {
  const fetchPicture: FetchPicture = opts.fetchPicture ?? ((url, init) => fetch(url, init))
  /**
   * The retired secrets are deleted once per start of core, at the portal's first state check:
   * core has no start hook for a portal without a service (ADR-0034), and the hub, the console
   * and `cli doctor` ask every portal's state as soon as they open. A failure is tried again at
   * the next check.
   */
  let forgotten: Promise<unknown> | null = null
  const forgetOnce = (ctx: PluginContext): Promise<unknown> => {
    forgotten ??= forgetRetiredSecrets(ctx).catch((err: unknown) => {
      forgotten = null
      ctx.log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'retired secrets kept')
    })
    return forgotten
  }

  return definePlugin({
    manifest,
    knows: { dailyLine },
    status: async (ctx) => {
      await forgetOnce(ctx)
      return portalStatus(ctx)
    },
    // A message with one of the owner's product words ("broccoli") gets this portal's tools (#140).
    terms: async (ctx) =>
      productTerms(
        (await loadShop(ctx)).products.map((p) => p.name),
        300,
      ),
    actions: [
      implement(overview, async (_input, ctx) => {
        const shop = await loadShop(ctx)
        const c = await counts(ctx)
        return {
          orders: c.orders,
          lines: c.lines,
          firstAt: c.firstAt,
          lastAt: c.lastAt,
          importedAt: c.importedAt,
          top: mostBought(shop.products)
            .slice(0, OVERVIEW_TOP)
            .map((p) => toUsual(shop, p)),
          basket: await basketView(ctx, shop),
          arriving: await arrivingCount(ctx),
          arrivingToday: await arrivingOn(ctx, ctx.dayOf()),
          source: await sourceOf(ctx, shop),
          store: shop.store,
        }
      }),

      implement(orders, async ({ query, since, before, limit }, ctx) => {
        const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
        const where = and(
          ...words.map((w) => sql`${lines.name} LIKE ${`%${escapeLike(w)}%`} ESCAPE '\\'`),
          since === undefined ? undefined : gte(lines.day, since),
          before === undefined ? undefined : lt(lines.day, before),
        )
        const [total] = await ctx.db.select({ n: count() }).from(lines).where(where)
        const rows = await ctx.db
          .select({ line: lines, order: orderRows })
          .from(lines)
          .leftJoin(orderRows, eq(orderRows.orderId, lines.orderId))
          .where(where)
          .orderBy(desc(lines.orderedAt), asc(lines.orderId), asc(lines.asin))
          .limit(limit)
        return {
          lines: rows.map((r) => toOrderLine(r.line, r.order)),
          total: total?.n ?? 0,
        }
      }),

      implement(arriving, async ({ today }, ctx) => ({
        orders: await listArriving(ctx, today, (await loadShop(ctx)).host),
      })),

      implement(orderList, async (input, ctx) =>
        listOrders(ctx, input, (await loadShop(ctx)).host),
      ),

      implement(picture, async ({ id }, ctx) => {
        const blob = await ctx.blobs.get(id)
        if (blob === null || !isImageBlobType(blob.type)) {
          throw new ActionError('not_found', 'That picture is gone.', 404)
        }
        return { type: blob.type, data: Buffer.from(blob.data).toString('base64') }
      }),

      implement(refresh, async (_input, ctx) => {
        const shop = await loadShop(ctx)
        const before = await sourceOf(ctx, shop)
        // The reads that exist run here, each at the browser's pace. The order pages aren't
        // read: that waits on the owner (ADR-0051).
        let pages = 0
        let note: string | null = !before.linked
          ? STOP_TEXT['not-linked']
          : before.away
            ? STOP_TEXT.away
            : null
        if (note === null) {
          // The owner's press: the things still waiting for a search get it (#1019).
          for (const w of await openWishes(ctx, shop.store)) {
            if (w.state !== 'looking') continue
            const done = await searchWish(ctx, w.id, shop.store, fetchPicture)
            if (!done.searched) {
              note = done.why
              break
            }
            pages += 1
          }
        }
        if (note === null) {
          // Today's prices, when the daily read hasn't happened yet (#1020).
          const read = await readPrices(ctx, shop, fetchPicture)
          pages += read.pages
          note = read.why
        }
        if (pages === 0) note ??= 'Nothing to read now: new orders come from the export.'
        ctx.log.info({ pages }, 'refreshed')
        return { pages, source: await sourceOf(ctx, shop), note }
      }),

      implement(usual, async ({ query, limit }, ctx) => {
        const shop = await loadShop(ctx)
        if (shop.rows.length === 0) throw new NotSetUpError(IMPORT_STEP)
        const words = query.trim()
        const found = words === '' ? [] : rankUsual(words, shop.products, limit)
        return { products: found.map((p) => toUsual(shop, p)) }
      }),

      implement(basket, async (_input, ctx) => basketView(ctx, await loadShop(ctx))),

      implement(basketAdd, async ({ items }, ctx) => {
        const shop = await loadShop(ctx)
        if (shop.rows.length === 0) throw new NotSetUpError(IMPORT_STEP)
        const matched: BasketLine[] = []
        const unmatched: string[] = []
        const adds = new Map<string, Parameters<typeof basketPut>[1]>()
        for (const want of items) {
          const found = matchWant(shop, want.query)
          if (found === null) {
            unmatched.push(want.query)
            continue
          }
          const { product, query } = found
          const usual = toUsual(shop, product)
          matched.push({
            ...usual,
            quantity: want.quantity,
            query,
            price: usual.lastPrice,
            state: 'added',
            why: 'owner',
            from: null,
          })
          const prev = adds.get(product.asin)
          adds.set(product.asin, {
            asin: product.asin,
            name: product.name,
            quantity: Math.min(MAX_QUANTITY, (prev?.quantity ?? 0) + want.quantity),
            query: query ?? prev?.query ?? null,
            state: 'added',
            why: 'owner',
            price: usual.lastPrice,
          })
        }
        if (adds.size === 0)
          return { lines: matched, unmatched, basket: await basketView(ctx, shop) }
        // One upsert per product: a product already in the basket adds to its amount, up to 99,
        // and keeps the words it came from unless these are newer words.
        const writes: BatchItem<'sqlite'>[] = [...adds.values()].map((a) => basketPut(ctx, a))
        await ctx.db.batch(writes as Batch)
        return { lines: matched, unmatched, basket: await basketWritten(ctx, shop) }
      }),

      implement(basketSet, async ({ asin, quantity }, ctx) => {
        const shop = await loadShop(ctx)
        const [held] = await ctx.db
          .select({ asin: basketRows.asin })
          .from(basketRows)
          .where(eq(basketRows.asin, asin))
        const product = shop.bought.get(asin)
        if (held === undefined && product === undefined) {
          throw new ActionError(
            'unknown_product',
            `${asin} isn't in the basket or in any order imported so far.`,
            404,
          )
        }
        const at = ctx.now().toISOString()
        if (quantity === 0) {
          await ctx.db.delete(basketRows).where(eq(basketRows.asin, asin))
        } else if (held !== undefined) {
          // A line changed after its confirm waits for the next one.
          await ctx.db
            .update(basketRows)
            .set({
              quantity,
              state: sql`case when ${basketRows.state} = 'sent' then 'added' else ${basketRows.state} end`,
              sentAt: null,
              updatedAt: at,
            })
            .where(eq(basketRows.asin, asin))
        } else if (product !== undefined) {
          await ctx.db
            .insert(basketRows)
            .values({
              asin,
              name: product.name,
              quantity,
              query: null,
              priceMinor: product.lastPriceMinor,
              currency: product.currency,
              createdAt: at,
              updatedAt: at,
            })
            .onConflictDoUpdate({ target: basketRows.asin, set: { quantity, updatedAt: at } })
        }
        return basketWritten(ctx, shop)
      }),

      implement(basketClear, async (_input, ctx) => clearBasket(ctx, await loadShop(ctx))),

      implement(shopAction, async ({ items, via }, ctx) => shopFor(ctx, items, via, fetchPicture)),

      implement(wishes, async (_input, ctx) => ({
        wishes: await openWishes(ctx, (await loadShop(ctx)).store),
      })),

      implement(wishPick, async ({ id, asin }, ctx) => ({ basket: await pickWish(ctx, id, asin) })),

      implement(wishDrop, async ({ id }, ctx) => {
        const at = ctx.now().toISOString()
        await ctx.db
          .update(wishRows)
          .set({ state: 'dropped', updatedAt: at })
          .where(and(eq(wishRows.id, id), inArray(wishRows.state, [...OPEN_WISHES])))
        await emitUpdated(ctx)
        return { wishes: await openWishes(ctx, (await loadShop(ctx)).store) }
      }),

      implement(basketConfirm, async (_input, ctx) => confirmBasket(ctx, await loadShop(ctx))),

      implement(importOrders, async ({ csv }, ctx) => {
        let parsed: ParseResult
        try {
          parsed = parseOrderCsv(csv)
        } catch (err) {
          const message = err instanceof Error ? err.message : 'This is not an Amazon orders CSV.'
          throw new ActionError('bad_file', message, 400)
        }
        const at = ctx.now().toISOString()
        const { writes, added, stored, skipped } = await lineWrites(ctx, parsed.lines, 'export')
        // The whole file lands, or none of it: its lines and its orders together.
        const all = [...writes, ...exportOrderWrites(ctx, parsed.lines)]
        if (all.length > 0) await ctx.db.batch(all as Batch)
        const counted = { added, updated: stored - added, skipped: skipped + parsed.skipped }
        ctx.log.info(counted, 'orders imported')
        const c = await emitUpdated(ctx)
        ctx.emit(imported, { added, orders: c.orders, at })
        return { ...counted, orders: c.orders }
      }),
    ],
    events: [updated, imported, basketChanged, priceMoved],
    jobs: [
      defineJob({
        name: 'amazon.readPrices',
        description:
          "Reads today's prices of what the owner buys from their Buy Again page, through their browser: at most two pages, once a day, nothing with the browser closed.",
        schedule: '20 7 * * *',
        catchUp: true,
        run: async (ctx) => {
          await readPrices(ctx, await loadShop(ctx), fetchPicture)
        },
      }),
    ],
    commands: [
      defineCommand({
        command: 'amazon',
        description:
          'What arrives, the Amazon cart and its confirm; "/amazon shop oat drink, phone stand" shops for things.',
        run: commandReply(fetchPicture),
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default amazonPlugin()
