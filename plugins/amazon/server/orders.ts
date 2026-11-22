// Orders as a whole (amazon_orders, ADR-0051): the export fills them on import, and what is on
// the way is read from them. The export is history, days old when it arrives: its orders are
// delivered, cancelled or returned, never on the way, so only a read of Amazon's own pages can
// make an order arrive. Pure reads and writes through ctx.db; no I/O beyond it.
import type { PluginContext } from '@silas/sdk'
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ArrivingOrder, OrderStatus } from '../contract.ts'
import { storeHost } from './cart.ts'
import type { ParsedLine } from './csv.ts'
import { lines, orders } from './schema.ts'

/** The statuses of an order still on its way. */
export const OPEN: readonly OrderStatus[] = ['ordered', 'shipped', 'out-for-delivery', 'unknown']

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

/** Each order's products, in the order they were stored. */
export async function itemsOf(
  ctx: PluginContext,
  orderIds: readonly string[],
): Promise<Map<string, ArrivingOrder['items']>> {
  const out = new Map<string, ArrivingOrder['items']>()
  if (orderIds.length === 0) return out
  const rows = await ctx.db
    .select({
      orderId: lines.orderId,
      asin: lines.asin,
      name: lines.name,
      quantity: lines.quantity,
      image: lines.image,
    })
    .from(lines)
    .where(inArray(lines.orderId, [...orderIds]))
    .orderBy(asc(lines.createdAt), asc(lines.asin))
  for (const r of rows) {
    const items = out.get(r.orderId) ?? []
    items.push({ asin: r.asin, name: r.name, quantity: r.quantity, image: r.image })
    out.set(r.orderId, items)
  }
  return out
}

const openWhere = (today: string, withToday: boolean) =>
  withToday
    ? or(
        inArray(orders.status, [...OPEN]),
        and(eq(orders.status, 'delivered'), eq(orders.deliveredDay, today)),
      )
    : inArray(orders.status, [...OPEN])

/**
 * The orders on the way, soonest first (an order with no day after those with one), and with
 * `withToday` the ones delivered today, after them.
 */
export async function listArriving(
  ctx: PluginContext,
  withToday: boolean,
): Promise<ArrivingOrder[]> {
  const today = ctx.dayOf()
  const rows = await ctx.db
    .select()
    .from(orders)
    .where(openWhere(today, withToday))
    .orderBy(
      sql`case when ${orders.status} = 'delivered' then 1 else 0 end`,
      sql`case when ${orders.expectedDay} is null then 1 else 0 end`,
      asc(orders.expectedDay),
      asc(orders.orderedAt),
    )
  const items = await itemsOf(
    ctx,
    rows.map((r) => r.orderId),
  )
  return rows.map((r) => ({
    orderId: r.orderId,
    status: r.status as OrderStatus,
    expectedDay: r.expectedDay,
    deliveredDay: r.status === 'delivered' ? r.deliveredDay : null,
    items: items.get(r.orderId) ?? [],
  }))
}

export async function arrivingCount(ctx: PluginContext): Promise<number> {
  const [r] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(orders)
    .where(inArray(orders.status, [...OPEN]))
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
