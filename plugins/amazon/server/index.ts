// Amazon on the server: the order lines, the products the owner usually buys, and the basket
// that becomes Amazon's add-to-cart link. Everything comes from ctx: ctx.now(), ctx.dayOf(),
// ctx.emit(), ctx.db and ctx.secrets. It never signs in to Amazon, never fetches an Amazon page
// and never buys: the order lines come from Amazon's own export, which the owner imports, and,
// once the owner connects Gmail, from Amazon's order emails (ADR-0047); the owner confirms the
// cart on Amazon's own page.
import { setTimeout as sleep } from 'node:timers/promises'
import {
  ActionError,
  defineCommand,
  defineJob,
  definePlugin,
  failing,
  implement,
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
  gt,
  gte,
  lt,
  max,
  min,
  sql,
  sum,
} from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { z } from 'zod'
import {
  Asin,
  basket,
  basketAdd,
  basketChanged,
  basketClear,
  basketSet,
  imported,
  importOrders,
  mail,
  mailCheck,
  mailConnect,
  mailDisconnect,
  orders,
  overview,
  updated,
  usual,
  type Basket,
  type BasketLine,
  type MailState,
  type OrderLine,
  type Usual,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { amazonHost, cartUrl, productUrl, STORES } from './cart.ts'
import { parseOrderCsv, type ParsedLine, type ParseResult } from './csv.ts'
import {
  CALLBACK_PORT,
  exchangeCode,
  gmail,
  GmailError,
  pkce,
  readClient,
  readTokens,
  SCOPE,
  signInUrl,
  TOKENS_SECRET,
  type Fetch,
  type GmailMessage,
} from './gmail.ts'
import { amazonSender, authenticated, mailQuery, parseOrderEmail } from './mail.ts'
import { productTerms, rankUsual, type Product } from './match.ts'
import { basket as basketRows, lines, mailCheck as checkRow, mailSeen } from './schema.ts'

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]

/** The one step that sets the portal up: the same words in its status, its errors and /amazon. */
export const SET_UP_STEP =
  "Import Amazon's Your Orders export in the Amazon portal, or connect Gmail there to read Amazon's order emails."

/** The steps before Gmail can be read (ADR-0047), and the cause when Google refuses it. */
export const STORE_CLIENT_STEP =
  'Store your Google OAuth desktop client with `cli secrets set amazon.gmail-client`.'
export const CONNECT_STEP = 'Open Amazon in the console and press Connect Gmail to sign in.'
export const RECONNECT_CAUSE =
  'Google refused the Gmail sign-in. Open Amazon in the console and press Connect Gmail again.'

/** How far back Gmail is searched: older orders come from the export. */
export const MAIL_DAYS = 90
/** The most messages one check lists, and reads: the rest wait for the next check. */
const MAIL_LIST_MAX = 1000
const MAIL_READ_MAX = 150
const DAY_MS = 86_400_000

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
  host: string
  /** Products from lines that weren't cancelled, by ASIN. */
  bought: Map<string, Product>
  products: Product[]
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
    })
    .from(lines)
    .orderBy(desc(lines.orderedAt), asc(lines.orderId), asc(lines.asin))
  const bought = aggregate(rows.filter((r) => !isCancelled(r.status)))
  return {
    rows,
    host: amazonHost(rows.map((r) => r.website)),
    bought,
    products: [...bought.values()],
  }
}

const toUsual = (host: string, p: Product): Usual => ({
  asin: p.asin,
  name: p.name,
  times: p.times,
  units: p.units,
  lastAt: p.lastAt,
  lastPrice: price(p.lastPriceMinor, p.currency),
  url: productUrl(host, p.asin),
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
    out.push({ ...toUsual(shop.host, p), quantity: r.quantity, query: r.query })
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

/** The portal master's daily line (ADR-0025): what was ordered that day, cancelled lines left out. */
const dailyLine = async (day: string, ctx: PluginContext): Promise<string | null> => {
  const [r] = await ctx.db
    .select({ items: sum(lines.quantity), orders: countDistinct(lines.orderId) })
    .from(lines)
    .where(and(eq(lines.day, day), notCancelled))
  const n = Number(r?.items ?? 0)
  const m = r?.orders ?? 0
  return m === 0
    ? null
    : `Ordered ${plural(n, 'item', 'items')} in ${plural(m, 'order', 'orders')}.`
}

/** LIKE's own characters, escaped with a backslash. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

const toOrderLine = (r: typeof lines.$inferSelect): OrderLine => ({
  orderId: r.orderId,
  orderedAt: r.orderedAt,
  day: r.day,
  asin: r.asin,
  name: r.name,
  quantity: r.quantity,
  unitPrice: price(r.unitPriceMinor, r.currency),
  status: r.status,
})

// --- Writing order lines --------------------------------------------------------------------

/** How strong a status from an email is: a later email may move a line up, never down. */
const RANK: Record<string, number> = { Ordered: 1, Shipped: 2, Cancelled: 3 }
const stronger = (a: string | null, b: string | null): string | null =>
  (RANK[b ?? ''] ?? 0) > (RANK[a ?? ''] ?? 0) ? b : a
/** Whether an email's status moves a stored line: the same rule as the `mail` upsert's setWhere. */
const movesUp = (stored: string | null, next: string | null): boolean =>
  (next === 'Cancelled' && !['cancelled', 'canceled'].includes((stored ?? '').toLowerCase())) ||
  (next === 'Shipped' && stored === 'Ordered')

/**
 * The writes that store parsed order lines, one row per (order id, ASIN), how many are new and,
 * under `mail`, how many stored lines move to a stronger status (#963).
 * A line the contract couldn't show back is skipped, not stored.
 * - `export`: the export is the full record, so it overwrites every field of a line it names.
 * - `mail`: an email never overwrites: a product already stored keeps its stored name (an
 *   email's may be cut short), an order already stored keeps its time, and a stored line only
 *   moves up from Ordered to Shipped, or to Cancelled.
 */
const lineWrites = async (
  ctx: PluginContext,
  parsed: readonly ParsedLine[],
  policy: 'export' | 'mail',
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
    if (policy === 'mail' && prev !== undefined) {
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
  if (policy === 'mail') {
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
    policy === 'mail'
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

const commandReply = async (arg: string, ctx: PluginContext): Promise<CommandReply> => {
  const shop = await loadShop(ctx)
  if (shop.rows.length === 0) return { text: `**Amazon:** ${SET_UP_STEP}` }
  const cleared = arg.trim().toLowerCase() === 'clear'
  const view = cleared ? await clearBasket(ctx, shop) : await basketView(ctx, shop)
  const lead = cleared ? 'Emptied the basket. ' : ''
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

// --- Gmail (ADR-0047) ----------------------------------------------------------------------

/** The step before Gmail can be read, or null when it is signed in. Reads secrets only. */
const mailStep = async (ctx: PluginContext): Promise<string | null> => {
  if ((await readTokens(ctx))?.refresh_token != null) return null
  return (await readClient(ctx)) === null ? STORE_CLIENT_STEP : CONNECT_STEP
}

const lastCheck = async (ctx: PluginContext) =>
  (await ctx.db.select().from(checkRow).where(eq(checkRow.id, 1)))[0] ?? null

const mailState = async (ctx: PluginContext): Promise<MailState> => {
  const step = await mailStep(ctx)
  const check = await lastCheck(ctx)
  const [read] = await ctx.db.select({ n: count() }).from(mailSeen).where(gt(mailSeen.lines, 0))
  return {
    connected: step === null,
    client: step !== STORE_CLIENT_STEP,
    step,
    checkedAt: check?.checkedAt ?? null,
    added: check?.added ?? 0,
    error: check?.error ?? null,
    emails: read?.n ?? 0,
  }
}

const recordCheck = (ctx: PluginContext, row: Omit<typeof checkRow.$inferInsert, 'id'>) =>
  ctx.db
    .insert(checkRow)
    .values({ id: 1, ...row })
    .onConflictDoUpdate({ target: checkRow.id, set: row })

/** One Gmail message that couldn't be read is marked read and passed over, not retried forever. */
const unreadable = (err: unknown): boolean =>
  err instanceof z.ZodError || (err instanceof GmailError && err.status === 404)

/**
 * A refusal worth one more try after a pause: Gmail now and then answers a message's fetch with
 * a 403 (its rate limits), a 429 or a 5xx, and the same fetch works a moment later.
 */
const transient = (err: unknown): boolean =>
  err instanceof GmailError &&
  !err.reauth &&
  (err.status === 403 || err.status === 429 || err.status >= 500)

/** What a failed check tells the widget and the status, never a token or an email's words. */
const failureOf = (err: unknown) => {
  const g = err instanceof GmailError ? err : null
  const reauth = g?.reauth ?? false
  const message = reauth
    ? RECONNECT_CAUSE
    : (g?.message ??
      (err instanceof z.ZodError
        ? 'Gmail sent data in an unexpected shape'
        : "Couldn't reach Gmail"))
  return { http: g?.status ?? null, reauth, message, kind: (err as Error).name }
}

/** The portal's state (#206): needs setup until it has orders; failing while Google refuses Gmail. */
const portalStatus = async (ctx: PluginContext): Promise<PortalStatus> => {
  if (!(await hasOrders(ctx))) return needsSetup(SET_UP_STEP)
  if ((await lastCheck(ctx))?.reauth === true && (await ctx.secrets.has(TOKENS_SECRET))) {
    return failing(RECONNECT_CAUSE)
  }
  return READY
}

export function amazonPlugin(opts: { fetch?: Fetch; retryMs?: readonly number[] } = {}) {
  const http: Fetch = opts.fetch ?? ((input, init) => fetch(input, init))
  /** The pauses before each new try of a message Gmail refused for a moment. */
  const retryMs = opts.retryMs ?? [2_000, 8_000]
  /** One Gmail check at a time. */
  let inflight: Promise<void> | null = null

  /** One message, tried again after each pause while Gmail's refusal looks passing. */
  async function fetchMessage(
    ctx: PluginContext,
    api: ReturnType<typeof gmail>,
    id: string,
  ): Promise<GmailMessage> {
    for (let i = 0; ; i += 1) {
      try {
        return await api.message(id)
      } catch (err) {
        const pause = retryMs[i]
        if (!transient(err) || pause === undefined) throw err
        await sleep(pause, undefined, { signal: ctx.signal })
      }
    }
  }

  /**
   * Reads the Amazon emails of the last MAIL_DAYS days that aren't read yet, oldest first, and
   * stores their lines with the messages marked read, in one batch. Only an email Gmail vouches
   * for (`authenticated`) is parsed. When Gmail keeps refusing a message, the check stops there
   * and still stores what it read before it, so the next check goes on from that message
   * instead of starting over. A failure is recorded for the widget and the status.
   */
  async function checkOnce(ctx: PluginContext): Promise<void> {
    const tokens = await readTokens(ctx)
    if (tokens?.refresh_token == null) return
    const at = ctx.now().toISOString()
    try {
      const api = gmail(ctx, http, tokens)
      const ids = await api.search(mailQuery([...STORES], MAIL_DAYS), MAIL_LIST_MAX)
      const seen = new Set(
        (await ctx.db.select({ id: mailSeen.messageId }).from(mailSeen)).map((r) => r.id),
      )
      // Gmail lists newest first: the oldest unread go first, so an order's confirmation is read
      // before its shipment even when a first check leaves a backlog for the next one.
      const todo = ids
        .filter((id) => !seen.has(id))
        .reverse()
        .slice(0, MAIL_READ_MAX)
      const parsed: ParsedLine[] = []
      const read: (typeof mailSeen.$inferInsert)[] = []
      let refused = 0
      let unread = 0
      let stop: ReturnType<typeof failureOf> | null = null
      for (const id of todo) {
        let got: ParsedLine[] = []
        let receivedAt = at
        let msg: GmailMessage | null = null
        try {
          msg = await fetchMessage(ctx, api, id)
        } catch (err) {
          if (ctx.signal.aborted) throw err
          if (!unreadable(err)) {
            // Kept unread: the next check starts from it, with what came before already stored.
            stop = failureOf(err)
            break
          }
          unread += 1
        }
        if (msg !== null) {
          // One email the parser can't take is marked read with no lines, never retried forever.
          try {
            receivedAt = msg.receivedAt.toISOString()
            const sender = amazonSender(msg.from)
            if (sender !== null && authenticated(msg.authResults, sender.store)) {
              got = parseOrderEmail(msg).lines
            } else {
              refused += 1
            }
          } catch {
            got = []
            unread += 1
          }
        }
        parsed.push(...got)
        read.push({ messageId: id, receivedAt, lines: got.length, seenAt: at })
      }
      const { writes, added, moved } = await lineWrites(ctx, parsed, 'mail')
      const cutoff = new Date(ctx.now().getTime() - (MAIL_DAYS + 7) * DAY_MS).toISOString()
      await ctx.db.batch([
        ...writes,
        ...(read.length > 0 ? [ctx.db.insert(mailSeen).values(read).onConflictDoNothing()] : []),
        ctx.db.delete(mailSeen).where(lt(mailSeen.receivedAt, cutoff)),
        recordCheck(ctx, {
          checkedAt: at,
          added,
          error: stop?.message ?? null,
          reauth: stop?.reauth ?? false,
        }),
      ])
      ctx.log.info(
        {
          emails: read.length,
          left: todo.length - read.length,
          lines: parsed.length,
          added,
          moved,
          refused,
          unread,
        },
        'Gmail checked',
      )
      if (stop !== null) {
        ctx.log.warn(
          { http: stop.http, reauth: stop.reauth, kind: stop.kind },
          'Gmail check stopped early',
        )
      }
      const c = await emitUpdated(ctx)
      // A check that only moved a line to Shipped or Cancelled still tells the listeners (#963).
      if (added + moved > 0) ctx.emit(imported, { added, orders: c.orders, at })
    } catch (err) {
      if (ctx.signal.aborted) throw err
      const f = failureOf(err)
      await recordCheck(ctx, { checkedAt: at, added: 0, error: f.message, reauth: f.reauth })
      ctx.log.warn({ http: f.http, reauth: f.reauth, kind: f.kind }, 'Gmail check failed')
      await emitUpdated(ctx)
    }
  }

  const checkNow = (ctx: PluginContext): Promise<void> => {
    inflight ??= checkOnce(ctx).finally(() => {
      inflight = null
    })
    return inflight
  }

  return definePlugin({
    manifest,
    knows: { dailyLine },
    status: portalStatus,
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
            .map((p) => toUsual(shop.host, p)),
          basket: await basketView(ctx, shop),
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
          .select()
          .from(lines)
          .where(where)
          .orderBy(desc(lines.orderedAt), asc(lines.orderId), asc(lines.asin))
          .limit(limit)
        return { lines: rows.map(toOrderLine), total: total?.n ?? 0 }
      }),

      implement(usual, async ({ query, limit }, ctx) => {
        const shop = await loadShop(ctx)
        if (shop.rows.length === 0) throw new NotSetUpError(SET_UP_STEP)
        const words = query.trim()
        const found = words === '' ? [] : rankUsual(words, shop.products, limit)
        return { products: found.map((p) => toUsual(shop.host, p)) }
      }),

      implement(basket, async (_input, ctx) => basketView(ctx, await loadShop(ctx))),

      implement(basketAdd, async ({ items }, ctx) => {
        const shop = await loadShop(ctx)
        if (shop.rows.length === 0) throw new NotSetUpError(SET_UP_STEP)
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
          matched.push({ ...toUsual(shop.host, product), quantity: want.quantity, query })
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
        // The whole file lands, or none of it.
        if (writes.length > 0) await ctx.db.batch(writes as Batch)
        const counted = { added, updated: stored - added, skipped: skipped + parsed.skipped }
        ctx.log.info(counted, 'orders imported')
        const c = await emitUpdated(ctx)
        ctx.emit(imported, { added, orders: c.orders, at })
        return { ...counted, orders: c.orders }
      }),

      implement(mail, async (_input, ctx) => mailState(ctx)),

      implement(mailConnect, async (_input, ctx) => {
        const client = await readClient(ctx)
        if (client === null) throw new NotSetUpError(STORE_CLIENT_STEP)
        const { verifier, challenge } = pkce()
        const result = await ctx.loopback.receive({
          port: CALLBACK_PORT,
          path: '/',
          url: (state) => signInUrl(client, state, challenge),
          handle: async (query) => {
            const error = query.get('error')
            if (error !== null) return { ok: false, message: `Google said: ${error}` }
            const code = query.get('code')
            if (code === null || code === '') {
              return { ok: false, message: 'Google sent no sign-in code. Try again.' }
            }
            // Google lets the owner untick a scope on its page: without Gmail there is nothing to read.
            const granted = query.get('scope')
            if (granted !== null && !granted.split(' ').includes(SCOPE)) {
              return {
                ok: false,
                message: 'Gmail read access was not allowed. Connect again and tick it.',
              }
            }
            try {
              await exchangeCode(ctx, http, client, code, verifier)
            } catch (err) {
              if (err instanceof GmailError) return { ok: false, message: err.message }
              throw err
            }
            return {
              ok: true,
              message:
                'Gmail is connected. You can close this tab: Amazon reads your order emails now.',
            }
          },
        })
        if (result.ok) await checkNow(ctx)
        return { connected: result.ok, message: result.message }
      }),

      implement(mailCheck, async (_input, ctx) => {
        await checkNow(ctx)
        return mailState(ctx)
      }),

      implement(mailDisconnect, async (_input, ctx) => {
        await ctx.secrets.delete(TOKENS_SECRET)
        await ctx.db.delete(checkRow)
        ctx.log.info({}, 'Gmail sign-in forgotten')
        await emitUpdated(ctx)
        return mailState(ctx)
      }),
    ],
    events: [updated, imported, basketChanged],
    jobs: [
      defineJob({
        name: 'amazon.readMail',
        description:
          'Reads new Amazon order emails in Gmail, when Gmail is connected, and adds their order lines.',
        schedule: '23 * * * *',
        catchUp: true,
        timeoutMs: 5 * 60_000,
        run: checkNow,
      }),
    ],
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
