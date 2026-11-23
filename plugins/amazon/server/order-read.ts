// The order reader (#1017): what the owner ordered and what is on its way, from Amazon's own
// pages in the owner's own browser. Once an hour (and on the owner's Refresh) it reads the
// store's orders list ONCE, after the browser drew it (ADR-0052: only once the owner turned that
// on for the store's site), and fetches an order's details page, which arrives whole, only for an
// order the portal holds no lines of yet, at most DETAILS_PER_RUN a read. Everything waits its
// turn at the browser link's pace. A sign-in page, a robot check or a refusal of the link stops
// the read with the words that exist; it never retries around one. The details page's address is
// built from an order id checked against its shape, on the store's own host: never taken from a
// page. What is kept is as narrow as ADR-0051 point 4: never an address, a recipient, a payment
// method or a tracking number, and never the page. Logs hold counts, never a name or an id.
// An order the reader leaves out is logged with one reason word (UnreadReason) and, when the page
// gave its id and day, kept as a not-read row (amazon_unread, #1034) the body shows with a link to
// Amazon, until a later read or import has the order.
// The walk back through older list pages (history.ts, #1038) reads each of its pages' orders
// through readListed() too: as history, never news, and leaving an order the portal holds as it is.
import type { PluginContext } from '@silas/sdk'
import { eq, inArray, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { delivered, ordered } from '../contract.ts'
import { currencyOf, orderDetailsUrl, ordersUrl } from './cart.ts'
import type { ParsedLine } from './csv.ts'
import { addDays } from './days.ts'
import { lineWrites } from './lines.ts'
import { browserOrderWrites } from './orders.ts'
import {
  parseListPager,
  parseOrderList,
  readOrderDetails,
  type LeftOut,
  type ListedOrder,
  type ListPager,
  type OrderDetails,
  type OrderList,
  type UnreadReason,
} from './pages.ts'
import { keepPictures, type FetchPicture } from './pictures.ts'
import { linkState, pageChanged, pageGood, readPage, STOP_TEXT, type ReadStop } from './reading.ts'
import { lines, orders, unread } from './schema.ts'
import type { Shop } from './shop.ts'
import { closeSent } from './sent.ts'
import { keepSkeleton, type WriteSkeleton } from './skeleton.ts'
import { getState, KEYS, stateWrite } from './state.ts'

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]

/** The most details pages one read fetches; the rest wait for the next read. */
export const DETAILS_PER_RUN = 5

/**
 * What the drawn read waits for once the page loaded: no card still the empty placeholder a
 * fetch gets. A page with none (a sign-in, a robot check, an empty list, a changed page) is read
 * at once and told apart by pageKind(), so it never waits out the timeout.
 */
export const ORDERS_DRAWN = { gone: '.csd-encrypted-sensitive' } as const

/** The day the reader first read the orders list: what came before is history, not news. */
const SINCE = 'ordersSince'

/**
 * A line's status in the export's words, from its order's: the rule lineWrites() moves by. An
 * order whose status words are new (#1034) starts at the weakest, for a later read to move up.
 */
export const LINE_STATUS: Record<ListedOrder['status'], string> = {
  ordered: 'Ordered',
  shipped: 'Shipped',
  'out-for-delivery': 'Shipped',
  delivered: 'Shipped',
  cancelled: 'Cancelled',
  returned: 'Returned',
  unknown: 'Ordered',
}

const OPEN = new Set<ListedOrder['status']>(['ordered', 'shipped', 'out-for-delivery'])

/** An order the read has news of: its id and how many products and items. */
interface News {
  orderId: string
  items: number
  units: number
}

/** Where the walk back may start (#1038): the first page's pager, and the orders it listed. */
export interface WalkStart {
  pager: ListPager
  /** The first page's orders: the hourly read's to tell, so the walk leaves them alone. */
  ids: ReadonlySet<string>
}

/** What a read did. */
export interface OrdersRead {
  /** Pages the browser answered: the list, and each details page. */
  pages: number
  /** Why it read nothing more, in the owner's words, or null. */
  why: string | null
  /** Lines new to the portal, and stored lines whose status moved. */
  added: number
  moved: number
  /** Orders written: new, or a stored one the list said something of. */
  written: number
  /** Cards the reader didn't know, and details pages it couldn't read: never written as orders. */
  unknown: number
  /** How many of them are kept as not-read rows (an id and a day were known). */
  kept: number
  /** New orders left for a later read, past DETAILS_PER_RUN. */
  waiting: number
  /** Sent cart lines a later order held, now out of the cart (#1019). */
  cartClosed: number
  /** Where the walk back may start: null unless the list was read with nothing stopping it. */
  walk: WalkStart | null
}

const nothing = (why: string | null, pages = 0): OrdersRead => ({
  pages,
  why,
  added: 0,
  moved: 0,
  written: 0,
  unknown: 0,
  kept: 0,
  waiting: 0,
  cartClosed: 0,
  walk: null,
})

/** An order left out, and at which step: the list's card or its details page. */
type Left = LeftOut & { step: 'list' | 'details' }

/** One log line per order left out: the step and the reason word, never an id or page text. */
function logLeft(ctx: PluginContext, left: readonly Left[]): void {
  for (const l of left) ctx.log.info({ step: l.step, reason: l.reason }, 'order not read')
}

/** Whether a stop came from a page the browser did answer (Amazon's), not from the link. */
export const ANSWERED: ReadonlySet<ReadStop> = new Set(['sign-in', 'changed', 'failed'])

/**
 * A time inside the owner's day: the pages give the day an order was placed, not its hour, and
 * every row keeps a UTC time with the day ctx.dayOf() gives it.
 */
export function timeOfDay(ctx: PluginContext, day: string): string {
  for (const hour of ['12', '00', '23', '06', '18']) {
    const at = new Date(`${day}T${hour}:00:00.000Z`)
    if (ctx.dayOf(at) === day) return at.toISOString()
  }
  return new Date(`${day}T12:00:00.000Z`).toISOString()
}

/** The day reading began, or null before the first read. */
async function sinceDay(ctx: PluginContext): Promise<string | null> {
  const v = await getState(ctx, SINCE)
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null
}

export interface OrderReadDeps {
  fetchPicture: FetchPicture
  writeSkeleton: WriteSkeleton
}

/** How one list page's orders are read. */
export interface ListedOpts {
  /**
   * A page of the walk back (#1038): its orders are history, never news, and an order the portal
   * holds already is left as it is.
   */
  history: boolean
  /** The most details pages to ask for. */
  most: number
  /** Orders left alone: on the walk, the first page's, which are the hourly read's to tell. */
  skip?: ReadonlySet<string>
}

/** What reading one list page's orders did. */
export interface ListedRead {
  /** Details pages asked of the browser, and the ones Amazon answered. */
  asked: number
  pages: number
  /** A stop that ended the read (a sign-in, a robot check, the link's own), in words, or null. */
  stop: string | null
  added: number
  moved: number
  written: number
  /** Orders left out, and how many of them are kept as not-read rows. */
  unknown: number
  kept: number
  /** New orders left for a later read, past `most`. */
  waiting: number
  /** Details pages read whole. */
  details: number
  /** Orders first seen, and whether each is news by its day (never on the walk). */
  firstSeen: (News & { day: string; news: boolean })[]
  /** Orders the page shows delivered that weren't before (never on the walk). */
  arrived: News[]
  /** The products that got a picture now. */
  pictured: string[]
}

/**
 * The orders one list page gave, read: details for the orders with no lines yet (open ones first,
 * at most `opts.most`), then the orders, their lines and the not-read rows written together, and
 * a picture for each new product (`pictured` holds the products that have one). Off the walk, a
 * stored order takes the list's status and days.
 */
export async function readListed(
  ctx: PluginContext,
  store: string,
  deps: OrderReadDeps,
  list: OrderList,
  opts: ListedOpts,
  pictured: ReadonlySet<string>,
): Promise<ListedRead> {
  const currency = currencyOf(store)
  const today = ctx.dayOf()
  const skip = opts.skip ?? new Set<string>()
  const left: Left[] = list.unread
    .filter((u) => u.orderId === null || !skip.has(u.orderId))
    .map((u) => ({ ...u, step: 'list' }))
  const leave = (order: ListedOrder, reason: UnreadReason) => {
    left.push({ step: 'details', reason, orderId: order.orderId, day: order.day })
  }
  const listed = list.orders.filter((o) => !skip.has(o.orderId))

  // What the portal holds of the listed orders, and of the ones it couldn't read, already.
  const asked = [
    ...new Set([
      ...listed.map((o) => o.orderId),
      ...left.flatMap((u) => (u.orderId === null ? [] : [u.orderId])),
    ]),
  ]
  const before = new Map(
    (asked.length === 0
      ? []
      : await ctx.db.select().from(orders).where(inArray(orders.orderId, asked))
    ).map((r) => [r.orderId, r]),
  )
  const held = new Map<string, Set<string>>()
  for (const l of asked.length === 0
    ? []
    : await ctx.db
        .select({ orderId: lines.orderId, asin: lines.asin })
        .from(lines)
        .where(inArray(lines.orderId, asked))) {
    held.set(l.orderId, (held.get(l.orderId) ?? new Set()).add(l.asin))
  }
  const since = opts.history ? null : await sinceDay(ctx)
  const isNews = (day: string) => !opts.history && day >= addDays(since ?? today, -1)

  // The orders with no lines yet get their details page: the ones on their way first.
  const fresh = listed
    .filter((o) => !held.has(o.orderId))
    .sort((a, b) => Number(OPEN.has(b.status)) - Number(OPEN.has(a.status)))
  const toRead = fresh.slice(0, Math.max(0, opts.most))
  let asks = 0
  let pages = 0
  let stop: string | null = null
  let detailsChanged = 0
  const read: { order: ListedOrder; details: OrderDetails }[] = []
  for (const order of toRead) {
    const url = orderDetailsUrl(store, order.orderId)
    if (url === null) {
      leave(order, 'no-url')
      continue
    }
    // One order's odd page (a digital order's, say) is that order's alone: it doesn't say
    // Amazon changed its pages, nor holds back the orders after it.
    asks += 1
    const page = await readPage(ctx, url, 'order-details', {
      quiet: true,
      onChanged: (html) => keepSkeleton(ctx, deps.writeSkeleton, 'order-details', html),
    })
    if (!page.ok) {
      if (ANSWERED.has(page.stop)) pages += 1
      if (page.stop === 'failed' || page.stop === 'changed') {
        leave(order, page.stop === 'failed' ? 'details-failed' : 'details-other')
        if (page.stop === 'changed') detailsChanged += 1
        continue
      }
      // A sign-in, a robot check or the link's own stop ends the read here.
      stop = STOP_TEXT[page.stop]
      break
    }
    pages += 1
    const details = readOrderDetails(page.html, currency)
    if ('reason' in details || details.orderId !== order.orderId) {
      leave(order, 'reason' in details ? details.reason : 'other-id')
      detailsChanged += 1
      await keepSkeleton(ctx, deps.writeSkeleton, 'order-details', page.html)
      continue
    }
    read.push({ order, details })
  }
  // Old orders' odd pages (digital ones, say) on the walk don't say Amazon changed its pages.
  if (!opts.history && detailsChanged > 0 && read.length === 0) await pageChanged(ctx)

  const at = ctx.now().toISOString()
  const rows: (typeof orders.$inferInsert)[] = []
  const parsed: ParsedLine[] = []
  const pictures: { asin: string; src: string | null }[] = []
  const firstSeen: ListedRead['firstSeen'] = []
  const arrived: News[] = []
  const row = (order: ListedOrder, orderedAt: string, day: string, total: number | null) => ({
    orderId: order.orderId,
    orderedAt,
    day,
    totalMinor: total,
    currency: total === null ? null : currency,
    status: order.status,
    expectedDay: order.expectedDay,
    deliveredDay: order.deliveredDay,
    store,
    source: 'browser',
    seenAt: at,
    createdAt: at,
    updatedAt: at,
  })

  // New orders, whole: the list's status and days, the details page's products.
  for (const { order, details } of read) {
    const day = order.day ?? details.day
    if (day === null) {
      leave(order, 'no-day')
      continue
    }
    const orderedAt = timeOfDay(ctx, day)
    rows.push(row(order, orderedAt, day, order.totalMinor ?? details.totalMinor))
    const onList = new Map(order.items.map((i) => [i.asin, i]))
    for (const item of details.items) {
      parsed.push({
        orderId: order.orderId,
        orderedAt,
        asin: item.asin,
        name: item.name ?? onList.get(item.asin)?.name ?? item.asin,
        quantity: item.quantity,
        unitPriceMinor: item.unitPriceMinor,
        currency: item.unitPriceMinor === null ? null : currency,
        status: LINE_STATUS[order.status],
        website: store,
        totalMinor: null,
        almBrand: item.almBrand ?? onList.get(item.asin)?.almBrand ?? null,
      })
      pictures.push({
        asin: item.asin,
        src: item.imageSrc ?? onList.get(item.asin)?.imageSrc ?? null,
      })
    }
    if (opts.history) continue
    const items = details.items.length
    const units = details.items.reduce((n, i) => n + i.quantity, 0)
    const was = before.get(order.orderId)
    // An order cancelled before the reader first saw it is no news.
    if (was === undefined && order.status !== 'cancelled') {
      firstSeen.push({ orderId: order.orderId, items, units, day, news: isNews(day) })
    }
    if (isNews(day) && order.status === 'delivered' && was?.status !== 'delivered') {
      arrived.push({ orderId: order.orderId, items, units })
    }
  }

  // Orders the portal holds: the list's status and days; their lines' status moves up. The walk
  // leaves them as they are.
  for (const order of opts.history ? [] : listed) {
    const asins = held.get(order.orderId)
    const was = before.get(order.orderId)
    if (asins === undefined || was === undefined) continue
    // Words the reader doesn't know say nothing new of an order whose status it knew (#1034).
    if (order.status === 'unknown' && was.status !== 'unknown') continue
    rows.push(row(order, was.orderedAt, was.day, order.totalMinor))
    const final = was.status === 'cancelled' || was.status === 'returned'
    const status = final ? (was.status as ListedOrder['status']) : order.status
    for (const item of order.items) {
      if (!asins.has(item.asin)) continue
      parsed.push({
        orderId: order.orderId,
        orderedAt: was.orderedAt,
        asin: item.asin,
        name: item.name ?? item.asin,
        quantity: item.quantity ?? 1,
        unitPriceMinor: null,
        currency: null,
        status: LINE_STATUS[status],
        website: store,
        totalMinor: null,
        // Filled only on a stored line that has none (lineWrites, #1131).
        almBrand: item.almBrand,
      })
    }
    if (status === 'delivered' && was.status !== 'delivered' && isNews(was.day)) {
      arrived.push({
        orderId: order.orderId,
        items: asins.size,
        units: order.items.reduce((n, i) => n + (i.quantity ?? 1), 0),
      })
    }
  }

  // The orders left out that the page gave an id and a day of, and the portal holds nothing of:
  // a not-read row each. An order read now, or held already, is one no longer.
  const keep = new Map<string, typeof unread.$inferInsert>()
  for (const l of left) {
    if (l.orderId === null || l.day === null || l.reason === 'duplicate') continue
    if (before.has(l.orderId) || held.has(l.orderId) || keep.has(l.orderId)) continue
    keep.set(l.orderId, {
      orderId: l.orderId,
      orderedAt: timeOfDay(ctx, l.day),
      day: l.day,
      store,
      reason: l.reason,
      seenAt: at,
      createdAt: at,
      updatedAt: at,
    })
  }
  const unreadWrites = [
    ...(keep.size === 0
      ? []
      : [
          ctx.db
            .insert(unread)
            .values([...keep.values()])
            .onConflictDoUpdate({
              target: unread.orderId,
              set: {
                reason: sql`excluded.reason`,
                seenAt: sql`excluded.seen_at`,
                updatedAt: sql`excluded.updated_at`,
              },
            }),
        ]),
    ...(rows.length === 0
      ? []
      : [
          ctx.db.delete(unread).where(
            inArray(
              unread.orderId,
              rows.map((r) => r.orderId),
            ),
          ),
        ]),
  ]

  const { writes, added, moved } = await lineWrites(ctx, parsed, 'browser')
  const batch = [
    ...browserOrderWrites(ctx, rows),
    ...writes,
    ...unreadWrites,
    ...(!opts.history && since === null ? [stateWrite(ctx, SINCE, today)] : []),
  ]
  // The orders and their lines land together, or not at all.
  if (batch.length > 0) await ctx.db.batch(batch as Batch)

  // A small picture of each new product, kept on its lines.
  const kept = await keepPictures(ctx, deps.fetchPicture, pictures, pictured)
  for (const [asin, id] of kept) {
    await ctx.db.update(lines).set({ image: id }).where(eq(lines.asin, asin))
  }
  logLeft(ctx, left)
  // One line per order read with its status unknown: its status words, masked, never its id.
  const ids = new Set(listed.map((o) => o.orderId))
  for (const n of list.newWords) {
    if (!ids.has(n.orderId)) continue
    ctx.log.info({ step: 'list', reason: 'status-unknown', words: n.words }, 'order status unknown')
  }
  // One line per order first written on its way with no day named: the line that said so, masked
  // the same way. Past the list's first page such an order is never on the way (orders.ts); the
  // log shows what those cards say, for the reader to learn (#1090, #1091).
  const written = new Set(read.map((r) => r.order.orderId))
  for (const n of list.noDay) {
    if (!written.has(n.orderId)) continue
    ctx.log.info(
      { step: 'list', reason: 'no-day', history: opts.history, words: n.words },
      'order on its way with no day',
    )
  }
  return {
    asked: asks,
    pages,
    stop,
    added,
    moved,
    written: rows.length,
    unknown: left.length,
    kept: keep.size,
    waiting: fresh.length - toRead.length,
    details: read.length,
    firstSeen,
    arrived,
    pictured: [...kept.keys()],
  }
}

/**
 * One read of the store's orders: the list once, drawn, and details for the orders with no lines
 * yet. Reads nothing while no store is known, the browser isn't linked or is closed, the owner
 * paused the extension, the store isn't allowed, the extension is too old or drawn reading is off
 * for the store: `why` says which. Each list it understood sets `ordersAt`. Sends amazon.ordered for an order first seen and amazon.delivered when one arrives, for
 * orders placed since reading began (the first read's older orders are history).
 */
export async function readOrders(
  ctx: PluginContext,
  shop: Shop,
  deps: OrderReadDeps,
): Promise<OrdersRead> {
  const store = shop.store
  if (store === null) return nothing('No Amazon store is known yet.')
  const link = await linkState(ctx)
  if (!link.linked) return nothing(STOP_TEXT['not-linked'])
  if (link.away) return nothing(STOP_TEXT.away)
  if (link.paused) return nothing(STOP_TEXT.paused)
  if (!link.allowed.includes(store)) return nothing(STOP_TEXT['host-not-allowed'])
  if (link.extensionOld) return nothing(STOP_TEXT['extension-too-old'])
  if (!link.drawn.includes(store)) return nothing(STOP_TEXT['drawn-not-granted'])

  const currency = currencyOf(store)
  const today = ctx.dayOf()
  const listed = await readPage(ctx, ordersUrl(store), 'orders', {
    drawn: ORDERS_DRAWN,
    onChanged: (html) => keepSkeleton(ctx, deps.writeSkeleton, 'orders', html),
  })
  if (!listed.ok) {
    return nothing(STOP_TEXT[listed.stop], ANSWERED.has(listed.stop) ? 1 : 0)
  }
  const list = parseOrderList(listed.html, { today, currency })
  if (list === null || (list.cards > 0 && list.orders.length === 0)) {
    // An orders page that gives no order while it has cards: Amazon changed its pages.
    await pageChanged(ctx)
    await keepSkeleton(ctx, deps.writeSkeleton, 'orders', listed.html)
    logLeft(
      ctx,
      (list?.unread ?? []).map((u) => ({ ...u, step: 'list' })),
    )
    ctx.log.info({ cards: list?.cards ?? 0 }, 'orders not understood')
    return { ...nothing(STOP_TEXT.changed, 1), unknown: list?.unknown ?? 0 }
  }
  if (list.unknown > 0) await keepSkeleton(ctx, deps.writeSkeleton, 'orders', listed.html)
  await pageGood(ctx)
  const ids = new Set([
    ...list.orders.map((o) => o.orderId),
    ...list.unread.flatMap((u) => (u.orderId === null ? [] : [u.orderId])),
  ])
  // The list was read and understood, even with no order on it: the body's first read is done.
  // The orders it showed are the ones an "on the way" with no day to come holds for (orders.ts).
  await ctx.db.batch([
    stateWrite(ctx, KEYS.ordersAt, ctx.now().toISOString()),
    stateWrite(ctx, KEYS.listed, [...ids]),
  ])

  const done = await readListed(
    ctx,
    store,
    deps,
    list,
    { history: false, most: DETAILS_PER_RUN },
    new Set(shop.images.keys()),
  )

  // A sent cart line a later order holds leaves the cart (#1019): that order is news too, to the
  // shopping list that sent it, however old the reader thinks it is.
  const at = ctx.now().toISOString()
  const cart = await closeSent(ctx)
  const news = done.firstSeen.filter((o) => o.news || cart.orders.has(o.orderId))
  for (const n of news) {
    ctx.emit(ordered, { orderId: n.orderId, items: n.items, units: n.units, at })
  }
  for (const n of done.arrived) {
    ctx.emit(delivered, { orderId: n.orderId, items: n.items, units: n.units, at })
  }
  const unknown = done.unknown
  ctx.log.info(
    {
      cards: list.cards,
      orders: list.orders.length,
      details: done.details,
      written: done.written,
      added: done.added,
      moved: done.moved,
      unknown,
      kept: done.kept,
      waiting: done.waiting,
      ordered: news.length,
      delivered: done.arrived.length,
      cart: cart.closed,
    },
    'orders read',
  )
  const notUnderstood =
    unknown === 0
      ? null
      : `${String(unknown)} ${unknown === 1 ? 'order' : 'orders'} on Amazon's page could not be read.${done.kept === 0 ? '' : ' Orders shows them as not read, to open on Amazon.'}`
  // The walk back starts from this page's filter, unless something stopped the read (#1038).
  const pager = done.stop === null ? parseListPager(listed.html) : null
  return {
    pages: 1 + done.pages,
    why: done.stop ?? notUnderstood,
    added: done.added,
    moved: done.moved,
    written: done.written,
    unknown,
    kept: done.kept,
    waiting: done.waiting,
    cartClosed: cart.closed,
    walk: pager === null ? null : { pager, ids },
  }
}
