// What happens to a cart line after the confirm (#1019, #1331). A confirm either handed its links
// over (`linked`: no cart is known to hold it, so the next confirm takes it again) or a cart on
// Amazon was found to hold it (`sent`); whether the owner ordered is learnt from the orders read
// later. A sent or linked line whose product an order holds that was placed on or after the day
// it was sent, and that the portal first stored after it was sent, leaves the cart, its words go
// onto that order's line (amazon_lines.asked, which amazon.order answers, so the shopping list
// can tick it), and the wish it was picked for closes. One no order answers is cleared after
// SENT_DAYS. A cart read that no longer holds a sent line re-opens it as linked, unless an order
// since may hold it. Reads and writes through ctx.db only; logs hold counts.
import type { PluginContext } from '@silas/sdk'
import { and, asc, eq, inArray, lt, notInArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { basket, lines, orders, wishes } from './schema.ts'
import type { Shop } from './shop.ts'
import { ordersAtOf } from './state.ts'
import { storedCandidates } from './wishes.ts'

/** The states a confirm leaves a line in: a cart holds it, or only its links were handed over. */
const CONFIRMED = ['sent', 'linked'] as const

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]

/** How long a sent line waits for an order that holds it. */
export const SENT_DAYS = 14

const DAY_MS = 86_400_000

/**
 * Takes out of the cart each sent line a later order holds. Answers how many left, and the
 * orders that held them (those are news to the shopping list even when they are old).
 */
export async function closeSent(
  ctx: PluginContext,
): Promise<{ closed: number; orders: Set<string> }> {
  const sent = await ctx.db
    .select()
    .from(basket)
    .where(inArray(basket.state, [...CONFIRMED]))
  const none = { closed: 0, orders: new Set<string>() }
  if (sent.length === 0) return none
  const held = await ctx.db
    .select({
      orderId: lines.orderId,
      asin: lines.asin,
      day: orders.day,
      createdAt: orders.createdAt,
    })
    .from(lines)
    .innerJoin(orders, eq(orders.orderId, lines.orderId))
    .where(
      and(
        inArray(
          lines.asin,
          sent.map((s) => s.asin),
        ),
        notInArray(orders.status, ['cancelled']),
      ),
    )
    .orderBy(asc(orders.orderedAt), asc(orders.orderId))
  const carted = await ctx.db
    .select({ id: wishes.id, words: wishes.words, candidates: wishes.candidates })
    .from(wishes)
    .where(eq(wishes.state, 'carted'))
  const at = ctx.now().toISOString()
  const writes: BatchItem<'sqlite'>[] = []
  const closedOrders = new Set<string>()
  const closedWishes = new Set<number>()
  let closed = 0
  for (const line of sent) {
    if (line.sentAt === null || Number.isNaN(Date.parse(line.sentAt))) continue
    const sentDay = ctx.dayOf(new Date(line.sentAt))
    // Placed on or after the day it was sent (the pages give no hour), and new to the portal
    // since: an order already stored when the owner confirmed was placed before it.
    const sentAt = line.sentAt
    const order = held.find(
      (h) => h.asin === line.asin && h.day >= sentDay && h.createdAt >= sentAt,
    )
    if (order === undefined) continue
    closed += 1
    closedOrders.add(order.orderId)
    writes.push(
      ctx.db
        .delete(basket)
        .where(and(eq(basket.asin, line.asin), inArray(basket.state, [...CONFIRMED]))),
    )
    if (line.query !== null) {
      writes.push(
        ctx.db
          .update(lines)
          .set({ asked: line.query, updatedAt: at })
          .where(and(eq(lines.orderId, order.orderId), eq(lines.asin, line.asin))),
      )
    }
    if (line.why === 'picked') {
      for (const w of carted) {
        const picked = storedCandidates(w.candidates).some((c) => c.asin === line.asin)
        if (picked && w.words === line.query) closedWishes.add(w.id)
      }
    }
  }
  if (closedWishes.size > 0) {
    writes.push(
      ctx.db
        .update(wishes)
        .set({ state: 'ordered', updatedAt: at })
        .where(and(inArray(wishes.id, [...closedWishes]), eq(wishes.state, 'carted'))),
    )
  }
  if (writes.length === 0) return none
  await ctx.db.batch(writes as Batch)
  ctx.log.info(
    { closed, orders: closedOrders.size, wishes: closedWishes.size },
    'sent lines ordered',
  )
  return { closed, orders: closedOrders }
}

/** Clears the sent and linked lines no order answered within SENT_DAYS; answers how many went. */
export async function clearStaleSent(ctx: PluginContext): Promise<number> {
  const before = new Date(ctx.now().getTime() - SENT_DAYS * DAY_MS).toISOString()
  const gone = await ctx.db
    .delete(basket)
    .where(and(inArray(basket.state, [...CONFIRMED]), lt(basket.sentAt, before)))
    .returning({ asin: basket.asin })
  if (gone.length > 0) ctx.log.info({ cleared: gone.length }, 'sent lines cleared')
  return gone.length
}

/** A cart as read, as the re-open rule weighs it: its store (null: the main one) and its rows. */
export interface CartHeld {
  store: { brand: string } | null
  /** `unknown` when the page wasn't read: such a cart re-opens nothing. */
  state: string
  lines: readonly { asin: string }[]
}

/**
 * The re-open rule (#1331): a sent line whose own cart was read and doesn't hold it goes back to
 * `linked`, so the next confirm takes it again. Never one an order placed on or after the day it
 * was sent holds (the owner may have bought it), and never while the orders weren't read since it
 * was sent: then it stays sent until they are. Answers how many were re-opened.
 */
export async function reopenSent(
  ctx: PluginContext,
  shop: Shop,
  carts: readonly CartHeld[],
): Promise<number> {
  const read = carts.filter((c) => c.state !== 'unknown')
  if (read.length === 0) return 0
  const sent = await ctx.db.select().from(basket).where(eq(basket.state, 'sent'))
  if (sent.length === 0) return 0
  const ordersAt = await ordersAtOf(ctx)
  const held = await ctx.db
    .select({ asin: lines.asin, day: orders.day })
    .from(lines)
    .innerJoin(orders, eq(orders.orderId, lines.orderId))
    .where(
      and(
        inArray(
          lines.asin,
          sent.map((s) => s.asin),
        ),
        notInArray(orders.status, ['cancelled']),
      ),
    )
  const reopen: string[] = []
  for (const row of sent) {
    const brand = shop.bought.get(row.asin)?.almBrand ?? null
    const cart = read.find((c) => (c.store?.brand ?? null) === brand)
    if (cart === undefined || cart.lines.some((l) => l.asin === row.asin)) continue
    const sentAt = row.sentAt
    if (sentAt === null || Number.isNaN(Date.parse(sentAt))) continue
    // The orders weren't read since: an order may hold it, so it stays sent until they are.
    if (ordersAt === null || ordersAt < sentAt) continue
    const sentDay = ctx.dayOf(new Date(sentAt))
    if (held.some((h) => h.asin === row.asin && h.day >= sentDay)) continue
    reopen.push(row.asin)
  }
  if (reopen.length === 0) return 0
  await ctx.db
    .update(basket)
    .set({ state: 'linked', updatedAt: ctx.now().toISOString() })
    .where(and(inArray(basket.asin, reopen), eq(basket.state, 'sent')))
  ctx.log.info({ reopened: reopen.length }, 'sent lines re-opened')
  return reopen.length
}
