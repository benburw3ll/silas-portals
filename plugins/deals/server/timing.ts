// Buy now or wait (#1168): arithmetic on an item's stored prices, never AI and never a guess.
// The prices are what the owner paid (purchases), Amazon's price by day (amazon.priceMoved) and
// earlier hunts' best same-product finds, over the last 90 days. With under three prices, today's
// among them, a hunt says nothing. A sale the owner named counts; no calendar of sales is guessed.
import type { PluginContext } from '@silas/sdk'
import { and, eq, inArray, isNotNull, ne, or, isNull } from 'drizzle-orm'
import type { Money, Offer, OfferKind, SaleWeek, Timing } from '../contract.ts'
import { unitPrice } from './money.ts'
import { amazonPrices, hunts, items, offers, purchases } from './schema.ts'
import { readShopping } from './shopping.ts'

/** How far back a hunt looks, in days. */
export const WINDOW_DAYS = 90
/** The fewest prices, today's among them, that say anything. */
export const MIN_PRICES = 3
/** Within this share of its lowest is near its lowest: still buy now. */
const NEAR_LOW = 0.02
/** More than this share over its usual price is well above its range: wait. */
const WELL_ABOVE = 0.1
/** A sale the owner named that starts within this many days is worth waiting for. */
const SALE_SOON_DAYS = 14

const DAY_MS = 86_400_000

/** Kinds that are the very product, in any pack: their prices stand against each other. */
const SAME_KINDS: ReadonlySet<OfferKind> = new Set(['same', 'coupon', 'bulk'])

/** One price the item had on one day, and where it came from. */
export interface PricePoint {
  day: string
  price: Money
  size: string | null
  from: 'paid' | 'amazon' | 'hunt'
  /** Points of one group (one earlier hunt's finds) count once, at their lowest. */
  group: string | null
}

/** What two prices are compared on: the price per like unit, else the pack price of one size. */
const yardstick = (price: Money, size: string | null): { key: string; value: number } => {
  const unit = unitPrice(price, size)
  return unit === null
    ? { key: `${price.currency}/pack:${(size ?? '').trim().toLowerCase()}`, value: price.minor }
    : { key: `${unit.currency}/${unit.per}`, value: unit.minor }
}

/** Whole days from one YYYY-MM-DD to another. */
const daysFrom = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const hi = sorted[mid] ?? 0
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] ?? hi) + hi) / 2
}

/**
 * The verdict for today's price against the item's history, pure. Buy now at (or within 2% of)
 * its lowest in 90 days; wait when a sale the owner named starts within 14 days, or when it is
 * more than 10% over its usual (median) price; else fine. Null with under three prices.
 */
export function timingOf(
  history: readonly PricePoint[],
  today: { price: Money; size: string | null },
  todayDay: string,
  sales: readonly SaleWeek[],
): Timing | null {
  const mine = yardstick(today.price, today.size)
  const past: { day: string; value: number; from: PricePoint['from'] }[] = []
  const lowestOf = new Map<string, (typeof past)[number]>()
  for (const p of history) {
    const age = daysFrom(p.day, todayDay)
    if (!(age >= 0 && age <= WINDOW_DAYS)) continue
    const { key, value } = yardstick(p.price, p.size)
    if (key !== mine.key) continue
    const point = { day: p.day, value, from: p.from }
    if (p.group === null) past.push(point)
    else if ((lowestOf.get(p.group)?.value ?? Infinity) > value) lowestOf.set(p.group, point)
  }
  past.push(...lowestOf.values())
  if (past.length + 1 < MIN_PRICES) return null

  const low = Math.min(...past.map((p) => p.value))
  const span = Math.max(1, ...past.map((p) => daysFrom(p.day, todayDay)))
  if (mine.value <= low) return { verdict: 'buy_now', fact: `lowest in ${String(span)} days` }
  if (mine.value <= low * (1 + NEAR_LOW)) {
    return { verdict: 'buy_now', fact: `near its lowest in ${String(span)} days` }
  }
  const sale = sales
    .map((s) => ({ name: s.name, in: daysFrom(todayDay, s.from) }))
    .filter((s) => s.in > 0 && s.in <= SALE_SOON_DAYS)
    .sort((a, b) => a.in - b.in)[0]
  if (sale !== undefined) {
    const when = sale.in === 1 ? 'tomorrow' : `in ${String(sale.in)} days`
    return { verdict: 'wait', fact: `${sale.name} starts ${when}` }
  }
  const usual = median(past.map((p) => p.value))
  const over = (base: number): number => Math.round((mine.value / base - 1) * 100)
  if (mine.value > usual * (1 + WELL_ABOVE)) {
    const paid = past.filter((p) => p.from === 'paid').sort((a, b) => b.day.localeCompare(a.day))[0]
    return {
      verdict: 'wait',
      fact:
        paid !== undefined && over(paid.value) >= WELL_ABOVE * 100
          ? `${String(over(paid.value))}% over what you paid`
          : `${String(over(usual))}% over its usual price`,
    }
  }
  const pct = over(usual)
  return {
    verdict: 'fine',
    fact:
      pct === 0
        ? 'at its usual price'
        : `${String(Math.abs(pct))}% ${pct > 0 ? 'over' : 'under'} its usual price`,
  }
}

/** Today's price of the item in a hunt: its best find of the same product with a known total. */
export const todayOf = (ranked: readonly Offer[]): Offer | null =>
  ranked.find((o) => SAME_KINDS.has(o.kind) && o.quality !== 'unsure' && o.landedKnown) ?? null

/** Every price the item had: what the owner paid, Amazon's by day, earlier hunts' finds. */
export async function priceHistory(
  itemId: string,
  huntId: string,
  ctx: PluginContext,
): Promise<PricePoint[]> {
  const [item] = await ctx.db.select().from(items).where(eq(items.id, itemId)).limit(1)
  if (item === undefined) return []
  const [paid, amazon, found] = await Promise.all([
    ctx.db
      .select()
      .from(purchases)
      .where(
        and(
          eq(purchases.itemId, itemId),
          isNotNull(purchases.priceMinor),
          isNotNull(purchases.currency),
        ),
      ),
    ctx.db.select().from(amazonPrices).where(eq(amazonPrices.itemId, itemId)),
    ctx.db
      .select({
        huntId: offers.huntId,
        seenAt: offers.seenAt,
        landedMinor: offers.landedMinor,
        priceMinor: offers.priceMinor,
        currency: offers.currency,
        size: offers.size,
      })
      .from(offers)
      .innerJoin(hunts, eq(offers.huntId, hunts.id))
      .where(
        and(
          eq(hunts.itemId, itemId),
          eq(hunts.status, 'done'),
          ne(hunts.id, huntId),
          inArray(offers.kind, [...SAME_KINDS]),
          ne(offers.quality, 'unsure'),
          or(isNull(offers.verdict), ne(offers.verdict, 'wrong')),
        ),
      ),
  ])
  const points: PricePoint[] = []
  for (const p of paid) {
    if (p.priceMinor === null || p.currency === null) continue
    const price = { minor: p.priceMinor, currency: p.currency }
    points.push({ day: p.day, price, size: p.size ?? item.size, from: 'paid', group: null })
  }
  for (const a of amazon) {
    const price = { minor: a.priceMinor, currency: a.currency }
    points.push({ day: a.day, price, size: item.size, from: 'amazon', group: null })
  }
  // Amazon's price now from before the table by day came, when no day row holds it.
  if (
    item.amazonNowMinor !== null &&
    item.amazonNowCurrency !== null &&
    item.amazonNowAt !== null &&
    !amazon.some((a) => a.seenAt === item.amazonNowAt)
  ) {
    points.push({
      day: ctx.dayOf(new Date(item.amazonNowAt)),
      price: { minor: item.amazonNowMinor, currency: item.amazonNowCurrency },
      size: item.size,
      from: 'amazon',
      group: null,
    })
  }
  for (const o of found) {
    points.push({
      day: ctx.dayOf(new Date(o.seenAt)),
      price: { minor: o.landedMinor ?? o.priceMinor, currency: o.currency },
      size: o.size,
      from: 'hunt',
      group: o.huntId,
    })
  }
  return points
}

/** Buy now or wait for a hunt's ranked offers, for its item; null without enough to say. */
export async function timingFor(
  hunt: { id: string; itemId: string | null },
  ranked: readonly Offer[],
  ctx: PluginContext,
): Promise<Timing | null> {
  const today = todayOf(ranked)
  if (hunt.itemId === null || today === null) return null
  const [history, profile] = await Promise.all([
    priceHistory(hunt.itemId, hunt.id, ctx),
    readShopping(ctx),
  ])
  return timingOf(
    history,
    { price: today.landed, size: today.size },
    ctx.dayOf(),
    profile.saleWeeks,
  )
}

/** The verdict in words, for the hunt's answer: "Buy now: lowest in 60 days." */
export function timingText(t: Timing): string {
  const head = t.verdict === 'buy_now' ? 'Buy now' : t.verdict === 'wait' ? 'Wait' : 'A fair price'
  return `${head}: ${t.fact}.`
}
