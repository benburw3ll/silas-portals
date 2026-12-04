// Orders as a whole (amazon_orders, ADR-0051): the export fills them on import, and what is on
// the way is read from them. The export is history, days old when it arrives: its orders are
// delivered, cancelled or returned, never on the way, so only a read of Amazon's own pages can
// make an order arrive. Pure reads and writes through ctx.db; no I/O beyond it.
import type { PluginContext } from '@silas/sdk'
import { and, asc, desc, eq, gt, gte, inArray, lt, notExists, or, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ORDER_FILTERS, Order, OrderStatus, UnreadOrder } from '../contract.ts'
import { orderUrl, storeHost } from './cart.ts'
import type { ParsedLine } from './csv.ts'
import { lines, orders, unread } from './schema.ts'
import { productLink } from './shop.ts'
import { listedOf } from './state.ts'

type OrderFilter = (typeof ORDER_FILTERS)[number]

/** The statuses a page gives an order still on its way. */
const ON_THE_WAY: readonly OrderStatus[] = ['ordered', 'shipped', 'out-for-delivery']

/**
 * Where a stored order stands today: its status, with what the portal needs to tell whether an
 * on-the-way status still holds. The day is the owner's; `listed` holds the orders the list's first
 * page showed at the last read (state.ts).
 */
export interface Standing {
  today: string
  listed: ReadonlySet<string>
}

export const standingOf = async (ctx: PluginContext): Promise<Standing> => ({
  today: ctx.dayOf(),
  listed: new Set(await listedOf(ctx)),
})

/**
 * The status the portal gives out for a stored order. A page's "on the way" holds while the day
 * Amazon named is still to come, or, with no day to come, while the list's first page showed the
 * order at the last read: the daily read sees only that page, so nothing ever says when an order
 * past it came, and a card of the walk back that reads "ordered" with no day says nothing of
 * today. Such an order's status is unknown, and it is never on the way (#1090).
 */
export function statusNow(
  row: { orderId: string; status: string; expectedDay: string | null },
  at: Standing,
): OrderStatus {
  const status = row.status as OrderStatus
  if (!ON_THE_WAY.includes(status)) return status
  const toCome = row.expectedDay !== null && row.expectedDay >= at.today
  return toCome || at.listed.has(row.orderId) ? status : 'unknown'
}

const CANCELLED = new Set(['cancelled', 'canceled'])

/** An exported order's status from its lines' own words: the export never says "on the way". */
export function exportStatus(statuses: readonly (string | null)[]): OrderStatus {
  const words = statuses.map((s) => (s ?? '').trim().toLowerCase())
  if (words.length > 0 && words.every((w) => CANCELLED.has(w))) return 'cancelled'
  if (words.some((w) => w.includes('return') || w.includes('refund'))) return 'returned'
  return 'delivered'
}

/**
 * The writes that store the orders of an import, one row per order. The export corrects what it
 * has: the time, the total, the store; it sets the status of an order it first saw, and of any
 * order it says was cancelled or returned.
 */
export function exportOrderWrites(
  ctx: PluginContext,
  parsed: readonly ParsedLine[],
): BatchItem<'sqlite'>[] {
  const at = ctx.now().toISOString()
  const byOrder = new Map<string, ParsedLine[]>()
  for (const l of parsed) {
    if (l.orderId === '' || Number.isNaN(Date.parse(l.orderedAt))) continue
    byOrder.set(l.orderId, [...(byOrder.get(l.orderId) ?? []), l])
  }
  const rows: (typeof orders.$inferInsert)[] = []
  for (const [orderId, group] of byOrder) {
    const placed = new Date(Math.min(...group.map((l) => Date.parse(l.orderedAt))))
    const totals = group.map((l) => l.totalMinor).filter((t): t is number => t !== null)
    const currency = group.find((l) => l.currency !== null)?.currency ?? null
    rows.push({
      orderId,
      orderedAt: placed.toISOString(),
      day: ctx.dayOf(placed),
      totalMinor: totals.length === 0 ? null : totals.reduce((a, b) => a + b, 0),
      currency: currency?.length === 3 ? currency : null,
      status: exportStatus(group.map((l) => l.status)),
      expectedDay: null,
      deliveredDay: null,
      store: storeHost(group.find((l) => l.website !== null)?.website ?? null),
      source: 'export',
      seenAt: at,
      createdAt: at,
      updatedAt: at,
    })
  }
  const writes: BatchItem<'sqlite'>[] = []
  for (let i = 0; i < rows.length; i += 500) {
    writes.push(
      ctx.db
        .insert(orders)
        .values(rows.slice(i, i + 500))
        .onConflictDoUpdate({
          target: orders.orderId,
          set: {
            orderedAt: sql`excluded.ordered_at`,
            day: sql`excluded.day`,
            totalMinor: sql`coalesce(excluded.total_minor, ${orders.totalMinor})`,
            currency: sql`coalesce(excluded.currency, ${orders.currency})`,
            store: sql`coalesce(excluded.store, ${orders.store})`,
            status: sql`case when ${orders.source} = 'export' or excluded.status in ('cancelled', 'returned') then excluded.status else ${orders.status} end`,
            seenAt: sql`excluded.seen_at`,
            updatedAt: sql`excluded.updated_at`,
          },
        }),
    )
  }
  return writes
}

/**
 * The writes that store orders as Amazon's own orders list showed them (ADR-0052). A new order
 * is stored whole. One already stored keeps its time, its day, its total and its store (the
 * export corrects those), and takes the page's status and days: the export never says what is
 * on the way. A cancelled or returned order stays so, whatever a later page says.
 */
export function browserOrderWrites(
  ctx: PluginContext,
  rows: readonly (typeof orders.$inferInsert)[],
): BatchItem<'sqlite'>[] {
  if (rows.length === 0) return []
  return [
    ctx.db
      .insert(orders)
      .values([...rows])
      .onConflictDoUpdate({
        target: orders.orderId,
        set: {
          status: sql`case when ${orders.status} in ('cancelled', 'returned') then ${orders.status} else excluded.status end`,
          expectedDay: sql`excluded.expected_day`,
          deliveredDay: sql`coalesce(excluded.delivered_day, ${orders.deliveredDay})`,
          totalMinor: sql`coalesce(${orders.totalMinor}, excluded.total_minor)`,
          currency: sql`coalesce(${orders.currency}, excluded.currency)`,
          store: sql`coalesce(${orders.store}, excluded.store)`,
          seenAt: sql`excluded.seen_at`,
          updatedAt: sql`excluded.updated_at`,
        },
      }),
  ]
}

/** A price for the contract: null unless it has whole minor units and a three-letter currency. */
const priceOf = (minor: number | null, currency: string | null) =>
  minor !== null && Number.isInteger(minor) && currency?.length === 3 ? { minor, currency } : null

/**
 * Each order's products, in the order they were stored, each linking to its page on the store
 * `hostOf` gives for its order (#1036).
 */
export async function itemsOf(
  ctx: PluginContext,
  orderIds: readonly string[],
  hostOf: (orderId: string) => string | null,
): Promise<Map<string, Order['items']>> {
  const out = new Map<string, Order['items']>()
  if (orderIds.length === 0) return out
  const rows = await ctx.db
    .select({
      orderId: lines.orderId,
      asin: lines.asin,
      name: lines.name,
      quantity: lines.quantity,
      unitPriceMinor: lines.unitPriceMinor,
      currency: lines.currency,
      image: lines.image,
    })
    .from(lines)
    .where(inArray(lines.orderId, [...orderIds]))
    .orderBy(asc(lines.createdAt), asc(lines.asin))
  for (const r of rows) {
    const items = out.get(r.orderId) ?? []
    items.push({
      asin: r.asin,
      name: r.name,
      quantity: r.quantity,
      unitPrice: priceOf(r.unitPriceMinor, r.currency),
      image: r.image,
      url: productLink(hostOf(r.orderId), r.asin),
    })
    out.set(r.orderId, items)
  }
  return out
}

/** Orders for the contract, with their products and their page on the store. */
async function toOrders(
  ctx: PluginContext,
  rows: readonly (typeof orders.$inferSelect)[],
  host: string,
): Promise<Order[]> {
  const at = await standingOf(ctx)
  // A product links to its order's own store when it is an allowed one, else the portal's.
  const stores = new Map(rows.map((r) => [r.orderId, storeHost(r.store) ?? host]))
  const items = await itemsOf(
    ctx,
    rows.map((r) => r.orderId),
    (id) => stores.get(id) ?? null,
  )
  return rows.map((r) => ({
    orderId: r.orderId,
    orderedAt: r.orderedAt,
    day: r.day,
    total: priceOf(r.totalMinor, r.currency),
    status: statusNow(r, at),
    read: true,
    expectedDay: r.expectedDay,
    deliveredDay: r.deliveredDay,
    // The order's own store when it is an allowed one, else the portal's; never another host.
    url: orderUrl(r.store ?? host, r.orderId),
    items: items.get(r.orderId) ?? [],
  }))
}

/**
 * On the way on a day, statusNow() as a query: a status that says so, while Amazon's expected day
 * is still to come or the list's first page showed the order at the last read; or a status the
 * reader could not read (`unknown`, #1034) while its expected day is to come. So no order sits in
 * Arriving for good: not one whose words are new, nor one the list no longer shows (#1090).
 */
const openNow = (at: Standing) =>
  or(
    and(
      inArray(orders.status, [...ON_THE_WAY]),
      or(
        gte(orders.expectedDay, at.today),
        at.listed.size === 0 ? undefined : inArray(orders.orderId, [...at.listed]),
      ),
    ),
    and(eq(orders.status, 'unknown'), gte(orders.expectedDay, at.today)),
  )

const openWhere = (at: Standing, withToday: boolean) =>
  withToday
    ? or(openNow(at), and(eq(orders.status, 'delivered'), eq(orders.deliveredDay, at.today)))
    : openNow(at)

/**
 * The orders on the way, soonest first (an order with no day after those with one), and with
 * `withToday` the ones delivered today, after them.
 */
export async function listArriving(
  ctx: PluginContext,
  withToday: boolean,
  host: string,
): Promise<Order[]> {
  const rows = await ctx.db
    .select()
    .from(orders)
    .where(openWhere(await standingOf(ctx), withToday))
    .orderBy(
      sql`case when ${orders.status} = 'delivered' then 1 else 0 end`,
      sql`case when ${orders.expectedDay} is null then 1 else 0 end`,
      asc(orders.expectedDay),
      asc(orders.orderedAt),
    )
  return toOrders(ctx, rows, host)
}

/** LIKE's own characters, escaped with a backslash. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

/** A filter's orders: Arriving is what is on the way today, as the Arriving list has it. */
const filterWhere = (filter: OrderFilter, at: Standing): SQL | undefined =>
  filter === 'all'
    ? undefined
    : filter === 'arriving'
      ? openNow(at)
      : inArray(orders.status, filter === 'delivered' ? ['delivered'] : ['cancelled', 'returned'])

/**
 * The orders Amazon's list showed that the reader could not read (amazon_unread), newest first:
 * only those the portal holds no order of from either source.
 */
const unreadRows = (ctx: PluginContext, where: SQL | undefined, limit: number) =>
  ctx.db
    .select()
    .from(unread)
    .where(
      and(
        where,
        notExists(
          ctx.db
            .select({ id: orders.orderId })
            .from(orders)
            .where(eq(orders.orderId, unread.orderId)),
        ),
      ),
    )
    .orderBy(desc(unread.orderedAt), asc(unread.orderId))
    .limit(limit)

/** A not-read order for the contract: its day and its page on the store, nothing more. */
const unreadOrder = (r: typeof unread.$inferSelect, host: string): UnreadOrder => ({
  orderId: r.orderId,
  orderedAt: r.orderedAt,
  day: r.day,
  url: orderUrl(r.store ?? host, r.orderId),
  read: false,
})

/** The not-read orders placed in a span of days (amazon.orders), newest first. */
export async function listUnread(
  ctx: PluginContext,
  input: { since?: string | undefined; before?: string | undefined; limit: number },
  host: string,
): Promise<UnreadOrder[]> {
  const rows = await unreadRows(
    ctx,
    and(
      input.since === undefined ? undefined : gte(unread.day, input.since),
      input.before === undefined ? undefined : lt(unread.day, input.before),
    ),
    input.limit,
  )
  return rows.map((r) => unreadOrder(r, host))
}

/**
 * Whole orders, newest first: those with a product whose name has every word, in the filter's
 * statuses, placed before `before`. One more than the limit is read to tell whether there is more.
 * With every status and no words, the orders the reader could not read come too, in their place,
 * with `read: false`, no products and an unknown status (#1034).
 */
export async function listOrders(
  ctx: PluginContext,
  input: {
    query?: string | undefined
    status: OrderFilter
    before?: string | undefined
    beforeId?: string | undefined
    limit: number
  },
  host: string,
): Promise<{ orders: Order[]; more: boolean }> {
  // Past the last order shown: older, or placed at the same time with a later id (the tie order).
  const past = (table: typeof orders | typeof unread): SQL | undefined =>
    input.before === undefined
      ? undefined
      : input.beforeId === undefined
        ? lt(table.orderedAt, input.before)
        : or(
            lt(table.orderedAt, input.before),
            and(eq(table.orderedAt, input.before), gt(table.orderId, input.beforeId)),
          )
  const words = (input.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const every = input.status === 'all'
  const matching =
    words.length === 0
      ? undefined
      : inArray(
          orders.orderId,
          ctx.db
            .select({ id: lines.orderId })
            .from(lines)
            .where(
              and(...words.map((w) => sql`${lines.name} LIKE ${`%${escapeLike(w)}%`} ESCAPE '\\'`)),
            ),
        )
  const rows = await ctx.db
    .select()
    .from(orders)
    .where(and(matching, filterWhere(input.status, await standingOf(ctx)), past(orders)))
    .orderBy(desc(orders.orderedAt), asc(orders.orderId))
    .limit(input.limit + 1)
  const notRead =
    every && words.length === 0 ? await unreadRows(ctx, past(unread), input.limit + 1) : []
  // Both lists newest first, merged in place; the first `limit` of them are this page.
  type Row = { at: string; id: string } & (
    | { read: (typeof rows)[number]; unread?: undefined }
    | { read?: undefined; unread: (typeof notRead)[number] }
  )
  const merged: Row[] = [
    ...rows.map((r): Row => ({ at: r.orderedAt, id: r.orderId, read: r })),
    ...notRead.map((r): Row => ({ at: r.orderedAt, id: r.orderId, unread: r })),
  ].sort((a, b) => (a.at === b.at ? a.id.localeCompare(b.id) : a.at < b.at ? 1 : -1))
  const page = merged.slice(0, input.limit)
  const read = await toOrders(
    ctx,
    page.flatMap((m) => (m.read === undefined ? [] : [m.read])),
    host,
  )
  const byId = new Map(read.map((o) => [o.orderId, o]))
  return {
    orders: page.flatMap((m): Order[] => {
      if (m.unread !== undefined) {
        return [
          {
            ...unreadOrder(m.unread, host),
            total: null,
            status: 'unknown',
            expectedDay: null,
            deliveredDay: null,
            items: [],
          },
        ]
      }
      const o = byId.get(m.id)
      return o === undefined ? [] : [o]
    }),
    more: merged.length > input.limit,
  }
}

/**
 * One order by its id, with its products and, for a product the cart sent, the owner's words
 * for it (amazon_lines.asked); null when the portal holds no such order.
 */
export async function orderById(
  ctx: PluginContext,
  orderId: string,
  host: string,
): Promise<(Order & { items: (Order['items'][number] & { asked: string | null })[] }) | null> {
  const rows = await ctx.db.select().from(orders).where(eq(orders.orderId, orderId))
  const [found] = await toOrders(ctx, rows, host)
  if (found === undefined) return null
  const asked = new Map(
    (
      await ctx.db
        .select({ asin: lines.asin, asked: lines.asked })
        .from(lines)
        .where(eq(lines.orderId, orderId))
    ).map((r) => [r.asin, r.asked]),
  )
  return { ...found, items: found.items.map((i) => ({ ...i, asked: asked.get(i.asin) ?? null })) }
}

/** How many orders are expected on a day and still on the way. */
export async function arrivingOn(ctx: PluginContext, day: string): Promise<number> {
  const [r] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(orders)
    .where(and(openNow({ ...(await standingOf(ctx)), today: day }), eq(orders.expectedDay, day)))
  return r?.n ?? 0
}

export async function arrivingCount(ctx: PluginContext): Promise<number> {
  const [r] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(orders)
    .where(openNow(await standingOf(ctx)))
  return r?.n ?? 0
}

/** How many orders were delivered on a day: the daily line's second half. */
export async function deliveredOn(ctx: PluginContext, day: string): Promise<number> {
  const [r] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(orders)
    .where(and(eq(orders.status, 'delivered'), eq(orders.deliveredDay, day)))
  return r?.n ?? 0
}
