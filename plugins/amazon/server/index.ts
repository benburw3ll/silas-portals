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
import { and, asc, count, countDistinct, desc, eq, gte, lt, max, min, sql, sum } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import {
  arriving,
  Asin,
  orderList,
  picture,
  basket,
  basketAdd,
  basketChanged,
  basketClear,
  basketSet,
  imported,
  importOrders,
  orders,
  overview,
  refresh,
  updated,
  usual,
  type Basket,
  type BasketLine,
  type OrderLine,
  type Usual,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { amazonHost, cartUrl, ordersHost, productUrl, STORES } from './cart.ts'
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
import type { FetchPicture } from './pictures.ts'
import { sourceView, STOP_TEXT, type SourceView } from './reading.ts'
import { basket as basketRows, lines, orders as orderRows } from './schema.ts'
import { attentionOf, readAtOf } from './state.ts'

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
/** The most basket lines /amazon spells out. */
const COMMAND_LINES = 10

/** Amazon's status for an order that never went out, in either spelling. */
const CANCELLED = new Set(['cancelled', 'canceled'])
const isCancelled = (status: string | null): boolean =>
  status !== null && CANCELLED.has(status.trim().toLowerCase())
/** The same test in SQL. */
const notCancelled = sql`lower(trim(coalesce(${lines.status}, ''))) not in ('cancelled', 'canceled')`

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`

/** A price for the contract: null unless it has whole minor units and a three-letter currency. */
const price = (minor: number | null, currency: string | null) =>
  minor !== null && Number.isInteger(minor) && currency?.length === 3 ? { minor, currency } : null

// --- Products: the order lines summed per ASIN ---------------------------------------------

interface Row {
  orderId: string
  asin: string
  name: string
  quantity: number
  unitPriceMinor: number | null
  currency: string | null
  status: string | null
  website: string | null
  orderedAt: string
  image: string | null
}

/** Sums lines, newest first, per ASIN: the newest line gives the name, the newest priced one the price. */
const aggregate = (rows: readonly Row[]): Map<string, Product> => {
  const out = new Map<string, Product>()
  const seen = new Map<string, Set<string>>()
  for (const r of rows) {
    let p = out.get(r.asin)
    let ids = seen.get(r.asin)
    if (p === undefined || ids === undefined) {
      p = {
        asin: r.asin,
        name: r.name,
        times: 0,
        units: 0,
        lastAt: r.orderedAt,
        lastPriceMinor: null,
        currency: null,
      }
      ids = new Set()
      out.set(r.asin, p)
      seen.set(r.asin, ids)
    }
    ids.add(r.orderId)
    p.times = ids.size
    p.units += r.quantity
    if (p.lastPriceMinor === null && price(r.unitPriceMinor, r.currency) !== null) {
      p.lastPriceMinor = r.unitPriceMinor
      p.currency = r.currency
    }
  }
  return out
}

/** What every read starts from: all lines, newest first, and the products the owner bought. */
interface Shop {
  rows: Row[]
  /** The store links go to: the one most orders came from, else the owner's pick, else amazon.com. */
  host: string
  /** The store the browser reads: the one most orders came from, else the owner's pick, or null. */
  store: string | null
  /** Each product's picture (a blob id), by ASIN. */
  images: Map<string, string>
  /** Products from lines that weren't cancelled, by ASIN. */
  bought: Map<string, Product>
  products: Product[]
}

/** The store the owner picked (the master's `store` want), as a host, or null. */
const pickedStore = async (ctx: PluginContext): Promise<string | null> => {
  const picked = (await ctx.wants()).store
  return typeof picked === 'string' && STORES.has(picked) ? `www.${picked}` : null
}

const loadShop = async (ctx: PluginContext): Promise<Shop> => {
  const rows = await ctx.db
    .select({
      orderId: lines.orderId,
      asin: lines.asin,
      name: lines.name,
      quantity: lines.quantity,
      unitPriceMinor: lines.unitPriceMinor,
      currency: lines.currency,
      status: lines.status,
      website: lines.website,
      orderedAt: lines.orderedAt,
      image: lines.image,
    })
    .from(lines)
    .orderBy(desc(lines.orderedAt), asc(lines.orderId), asc(lines.asin))
  const bought = aggregate(rows.filter((r) => !isCancelled(r.status)))
  const store = ordersHost(rows.map((r) => r.website)) ?? (await pickedStore(ctx))
  const images = new Map<string, string>()
  for (const r of rows) if (r.image !== null && !images.has(r.asin)) images.set(r.asin, r.image)
  return {
    rows,
    host: store ?? amazonHost([]),
    store,
    images,
    bought,
    products: [...bought.values()],
  }
}

const toUsual = (shop: Shop, p: Product): Usual => ({
  asin: p.asin,
  name: p.name,
  times: p.times,
  units: p.units,
  lastAt: p.lastAt,
  lastPrice: price(p.lastPriceMinor, p.currency),
  url: productUrl(shop.host, p.asin),
  image: shop.images.get(p.asin) ?? null,
})

/** Most orders first, then most units, then the newest. */
const mostBought = (products: readonly Product[]): Product[] =>
  [...products].sort(
    (a, b) => b.times - a.times || b.units - a.units || b.lastAt.localeCompare(a.lastAt),
  )

// --- The basket -----------------------------------------------------------------------------

const basketView = async (ctx: PluginContext, shop: Shop): Promise<Basket> => {
  const rows = await ctx.db
    .select()
    .from(basketRows)
    .orderBy(asc(basketRows.createdAt), asc(basketRows.asin))
  // A line whose orders were all cancelled by a later import still shows, from every line.
  let everything: Map<string, Product> | undefined
  const out: BasketLine[] = []
  for (const r of rows) {
    const p = shop.bought.get(r.asin) ?? (everything ??= aggregate(shop.rows)).get(r.asin)
    if (p === undefined) continue
    const usual = toUsual(shop, p)
    out.push({ ...usual, quantity: r.quantity, query: r.query, price: usual.lastPrice })
  }
  return {
    lines: out,
    units: out.reduce((n, l) => n + l.quantity, 0),
    cartUrl: cartUrl(shop.host, out),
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

const commandReply = async (arg: string, ctx: PluginContext): Promise<CommandReply> => {
  const shop = await loadShop(ctx)
  const coming = await arrivingLines(ctx)
  if (shop.rows.length === 0) {
    return { text: [`**Amazon:** ${SET_UP_STEP}`, ...coming].join('\n') }
  }
  const cleared = arg.trim().toLowerCase() === 'clear'
  const view = cleared ? await clearBasket(ctx, shop) : await basketView(ctx, shop)
  const lead = [...coming, ''].join(' ').trimStart() + (cleared ? 'Emptied the basket. ' : '')
  if (view.lines.length === 0 || view.cartUrl === null) {
    const top = mostBought(shop.products).slice(0, COMMAND_TOP)
    return {
      text: [
        `**Amazon:** ${lead}The basket is empty.${top.length > 0 ? ' You usually buy:' : ''}`,
        ...top.map((p) => `${p.name} (${plural(p.times, 'order', 'orders')})`),
      ].join('\n'),
    }
  }
  const shown = view.lines.slice(0, COMMAND_LINES)
  const more = view.lines.length - shown.length
  return {
    text: [
      `**Amazon:** ${lead}The basket holds ${plural(view.units, 'item', 'items')}:`,
      ...shown.map((l) => `${String(l.quantity)}x ${l.name}`),
      ...(more > 0 ? [`and ${plural(more, 'more product', 'more products')}.`] : []),
      `Open on Amazon to confirm: ${view.cartUrl}`,
    ].join('\n'),
    buttons: [[{ text: 'Empty the basket', command: '/amazon clear' }]],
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

export function amazonPlugin() {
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
        // The reads that exist run here, each at the browser's pace (#1019, #1020). The order
        // pages aren't read: that waits on the owner (ADR-0051).
        const note = !before.linked
          ? STOP_TEXT['not-linked']
          : before.away
            ? STOP_TEXT.away
            : 'Nothing to read yet: new orders come from the export.'
        ctx.log.info({ pages: 0 }, 'refreshed')
        return { pages: 0, source: await sourceOf(ctx, shop), note }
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
        const adds = new Map<string, { name: string; quantity: number; query: string | null }>()
        for (const want of items) {
          const words = want.query.trim()
          const asin = words.toUpperCase()
          // An ASIN the owner has bought is taken as it is; anything else goes through the ranking.
          const exact = Asin.safeParse(asin).success ? shop.bought.get(asin) : undefined
          const product =
            exact ?? (words === '' ? undefined : rankUsual(words, shop.products, 1)[0])
          if (product === undefined) {
            unmatched.push(want.query)
            continue
          }
          const query = exact === undefined ? words : null
          const usual = toUsual(shop, product)
          matched.push({ ...usual, quantity: want.quantity, query, price: usual.lastPrice })
          const prev = adds.get(product.asin)
          adds.set(product.asin, {
            name: product.name,
            quantity: Math.min(MAX_QUANTITY, (prev?.quantity ?? 0) + want.quantity),
            query: query ?? prev?.query ?? null,
          })
        }
        if (adds.size === 0)
          return { lines: matched, unmatched, basket: await basketView(ctx, shop) }
        const at = ctx.now().toISOString()
        // One upsert per product: a product already in the basket adds to its amount, up to 99,
        // and keeps the words it came from unless these are newer words.
        const writes: BatchItem<'sqlite'>[] = [...adds].map(([asin, a]) =>
          ctx.db
            .insert(basketRows)
            .values({
              asin,
              name: a.name,
              quantity: a.quantity,
              query: a.query,
              createdAt: at,
              updatedAt: at,
            })
            .onConflictDoUpdate({
              target: basketRows.asin,
              set: {
                name: a.name,
                quantity: sql`min(${MAX_QUANTITY}, ${basketRows.quantity} + excluded.quantity)`,
                query: sql`coalesce(excluded.query, ${basketRows.query})`,
                updatedAt: at,
              },
            }),
        )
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
          await ctx.db
            .update(basketRows)
            .set({ quantity, updatedAt: at })
            .where(eq(basketRows.asin, asin))
        } else if (product !== undefined) {
          await ctx.db
            .insert(basketRows)
            .values({
              asin,
              name: product.name,
              quantity,
              query: null,
              createdAt: at,
              updatedAt: at,
            })
            .onConflictDoUpdate({ target: basketRows.asin, set: { quantity, updatedAt: at } })
        }
        return basketWritten(ctx, shop)
      }),

      implement(basketClear, async (_input, ctx) => clearBasket(ctx, await loadShop(ctx))),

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
    events: [updated, imported, basketChanged],
    commands: [
      defineCommand({
        command: 'amazon',
        description: 'The Amazon basket and its add-to-cart link; "/amazon clear" empties it.',
        run: commandReply,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default amazonPlugin()
