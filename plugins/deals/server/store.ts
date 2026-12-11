// Hunts and offers in the tables (server lane): queueing, reading and saving what a hunt found.
// An offer's landed price is kept as the hunt worked it out; its unit price and savings are
// worked out again on every read, against its hunt's baseline, with money.ts.
import { type PluginContext, uuidv7 } from '@silas/sdk'
import { and, asc, count, desc, eq, gte, inArray, isNotNull, lt, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  AnswerLine,
  updated,
  type AskedVia,
  type Baseline,
  Beaten,
  CartMath,
  Condition,
  HuntAct,
  type Depth,
  type Discount,
  type DiscountLayer,
  type Hunt,
  type HuntChecks,
  type HuntStatus,
  type Item,
  type Money,
  type Offer,
  type OfferKind,
  type Quality,
  Timing,
} from '../contract.ts'
import { hostOf, storeKey } from './links.ts'
import { bestOffer, landed, plainExtras, savings, unitPrice, yearlyOf } from './money.ts'
import { hunts, items, offerDiscounts, offers, purchases, stores } from './schema.ts'
import { cancelSweepHunts, itemCounts } from './staples.ts'

export type HuntRow = typeof hunts.$inferSelect

/** A stored answer as the contract has it; one that doesn't read is none. */
const ANSWER = z.array(AnswerLine).catch([])

/** What a hunt saved before ADR-0091 said in its checked line about the owner's Amazon page. */
const AMAZON_CLAUSES = [
  "your Amazon price wasn't read (the Amazon portal is off, signed out or has no browser linked)",
  'your Amazon price read',
]

/**
 * A stored answer without what it said about the owner's Amazon page (#1163), which went with
 * Amazon (ADR-0091). The clause was the checked line's last: it leaves the line, with the amber it
 * gave, and a checked line that said nothing else goes.
 */
export function withoutAmazonRead(lines: readonly AnswerLine[]): AnswerLine[] {
  return lines.flatMap((l) => {
    if (l.kind !== 'checked') return [l]
    const text = l.text.toLowerCase()
    for (const clause of AMAZON_CLAUSES.map((c) => c.toLowerCase())) {
      if (text === clause) return []
      if (text.endsWith(`, ${clause}`)) {
        return [{ ...l, text: l.text.slice(0, -(clause.length + 2)), tone: 'plain' as const }]
      }
    }
    return [l]
  })
}

type OfferRow = typeof offers.$inferSelect
type DiscountRow = typeof offerDiscounts.$inferSelect

const moneyOf = (minor: number | null, currency: string): Money | null =>
  minor === null ? null : { minor, currency }

/** A discount row as the offer carries it (#1187). */
const toDiscount = (r: DiscountRow): Discount => ({
  layer: r.layer as DiscountLayer,
  label: r.label,
  amount: moneyOf(r.amountMinor, r.currency),
  pct: r.pct,
  cap: moneyOf(r.capMinor, r.currency),
  minOrder: moneyOf(r.minOrderMinor, r.currency),
  firstOrder: r.firstOrder,
  newCustomer: r.newCustomer,
  channel: r.channel as Discount['channel'],
  when: r.when as Discount['when'],
  expiresOn: r.expiresOn,
  source: r.source,
  applies: r.applies,
  off: moneyOf(r.offMinor, r.currency),
  why: r.why,
  needs: moneyOf(r.needsMinor, r.currency),
})

/** The discounts of these offers, by offer id, in their saved order. */
async function discountsOf(
  offerIds: readonly string[],
  ctx: PluginContext,
): Promise<Map<string, Discount[]>> {
  const out = new Map<string, Discount[]>()
  if (offerIds.length === 0) return out
  const rows = await ctx.db
    .select()
    .from(offerDiscounts)
    .where(inArray(offerDiscounts.offerId, [...offerIds]))
    .orderBy(asc(offerDiscounts.offerId), asc(offerDiscounts.position))
  for (const r of rows) out.set(r.offerId, [...(out.get(r.offerId) ?? []), toDiscount(r)])
  return out
}

/** One discount as a row: its money in one currency, the first it names, else the offer's. */
function discountRow(
  d: Discount,
  offerId: string,
  position: number,
  offerCurrency: string,
  at: string,
): typeof offerDiscounts.$inferInsert {
  const currency =
    [d.amount, d.cap, d.minOrder, d.off, d.needs].find((m) => m !== null)?.currency ?? offerCurrency
  const minor = (m: Money | null): number | null => (m?.currency === currency ? m.minor : null)
  return {
    id: uuidv7(),
    offerId,
    position,
    layer: d.layer,
    label: d.label,
    amountMinor: minor(d.amount),
    pct: d.pct,
    capMinor: minor(d.cap),
    minOrderMinor: minor(d.minOrder),
    firstOrder: d.firstOrder,
    newCustomer: d.newCustomer,
    channel: d.channel,
    when: d.when,
    expiresOn: d.expiresOn,
    source: d.source,
    applies: d.applies,
    offMinor: minor(d.off),
    why: d.why,
    needsMinor: minor(d.needs),
    currency,
    createdAt: at,
    updatedAt: at,
  }
}

/** A hunt that fails this many times stays failed. */
export const MAX_TRIES = 2

/** Statuses of a hunt that has not ended. */
const OPEN: HuntStatus[] = ['queued', 'running', 'waiting']

/** What a new hunt needs. */
export interface QueueInput {
  query: string
  baseline: Baseline
  depth: Depth
  generics: boolean
  askedVia: AskedVia
  itemId?: string | null
}

const iso = (ctx: PluginContext) => ctx.now().toISOString()

/** The baseline a hunt row holds. */
export function baselineOf(row: HuntRow): Baseline {
  return {
    price:
      row.baselinePriceMinor === null || row.currency === null
        ? null
        : { minor: row.baselinePriceMinor, currency: row.currency },
    store: row.baselineStore,
    size: row.baselineSize,
  }
}

/** How often the owner buys each of these items, in days, where it is learned (#1162). */
async function cadences(
  itemIds: readonly (string | null)[],
  ctx: PluginContext,
): Promise<Map<string, number>> {
  const ids = [...new Set(itemIds.filter((id) => id !== null))]
  if (ids.length === 0) return new Map()
  const rows = await ctx.db
    .select({ id: items.id, everyDays: items.everyDays })
    .from(items)
    .where(inArray(items.id, ids))
  return new Map(rows.flatMap((r) => (r.everyDays === null ? [] : [[r.id, r.everyDays]])))
}

/** How often the owner buys this item, in days; null for no item or none learned (#1162). */
export async function cadenceOf(itemId: string | null, ctx: PluginContext): Promise<number | null> {
  return itemId === null ? null : ((await cadences([itemId], ctx)).get(itemId) ?? null)
}

/**
 * An offer row as the contract has it. One saved before #1187 has no discount rows: it reads
 * with its one coupon text, nothing stacked, and no later or next-order price.
 */
function toOffer(
  row: OfferRow,
  discounts: readonly Discount[],
  baseline: Baseline,
  everyDays: number | null,
): Offer {
  const price = { minor: row.priceMinor, currency: row.currency }
  const shipping =
    row.shippingMinor === null ? null : { minor: row.shippingMinor, currency: row.currency }
  const end =
    row.landedMinor === null
      ? landed({
          kind: row.kind as OfferKind,
          title: row.title,
          store: row.store,
          url: row.url,
          price,
          shipping,
          coupon: row.coupon,
          couponMinor: null,
          size: row.size,
          quality: row.quality as Quality,
          why: row.why,
          confidence: row.confidence,
        })
      : { minor: row.landedMinor, currency: row.currency }
  const saved = savings(baseline, end, row.size, row.kind as OfferKind)
  return {
    id: row.id,
    huntId: row.huntId,
    kind: row.kind as OfferKind,
    title: row.title,
    store: row.store,
    url: row.url,
    price,
    shipping,
    coupon: row.coupon,
    size: row.size,
    landed: end,
    unitPrice: unitPrice(end, row.size),
    savings: saved?.savings ?? null,
    savingsPct: saved?.pct ?? null,
    quality: row.quality as Quality,
    why: row.why,
    confidence: row.confidence,
    seenAt: row.seenAt,
    ...plainExtras(price, shipping),
    shortOfFree:
      row.shortOfFreeMinor === null
        ? null
        : { minor: row.shortOfFreeMinor, currency: row.currency },
    after: moneyOf(row.afterMinor, row.currency),
    repeat: moneyOf(row.repeatMinor, row.currency),
    discounts: [...discounts],
    yearly: yearlyOf(baseline, end, row.size, everyDays),
    checkedAt: row.checkedAt,
    condition: Condition.catch('new').parse(row.condition),
  }
}

function toHunt(
  row: HuntRow,
  offerRows: readonly OfferRow[],
  discounts: ReadonlyMap<string, Discount[]>,
  everyDays: number | null,
): Hunt {
  const baseline = baselineOf(row)
  const list = [...offerRows]
    .sort((a, b) => a.rank - b.rank)
    .map((o) => toOffer(o, discounts.get(o.id) ?? [], baseline, everyDays))
  return {
    id: row.id,
    query: row.query,
    itemId: row.itemId,
    depth: row.depth as Depth,
    generics: row.generics,
    status: row.status as HuntStatus,
    askedVia: row.askedVia as AskedVia,
    baseline,
    summary: row.summary,
    answer: withoutAmazonRead(ANSWER.parse(row.answer ?? [])),
    timing: Timing.nullable().catch(null).parse(row.timing),
    cart: CartMath.nullable().catch(null).parse(row.cart),
    act: HuntAct.nullable().catch(null).parse(row.act),
    // What it really ran, as saved with it (#1167): nothing yet before it is done.
    checks: {
      coupons: row.couponsSearched,
      pages: row.pagesChecked,
      leftOut: row.leftOut,
    },
    beatenBy: Beaten.nullable().catch(null).parse(row.beatenBy),
    offers: list,
    best: list.length === 0 ? null : bestOffer(list),
    searches: row.searches,
    costUsd: Math.max(0, row.costUsd),
    error: row.error,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
  }
}

/** The hunts of these rows with their offers, in the rows' order. */
async function withOffers(rows: readonly HuntRow[], ctx: PluginContext): Promise<Hunt[]> {
  if (rows.length === 0) return []
  const [found, every] = await Promise.all([
    ctx.db
      .select()
      .from(offers)
      .where(
        inArray(
          offers.huntId,
          rows.map((r) => r.id),
        ),
      ),
    cadences(
      rows.map((r) => r.itemId),
      ctx,
    ),
  ])
  const discounts = await discountsOf(
    found.map((o) => o.id),
    ctx,
  )
  return rows.map((r) =>
    toHunt(
      r,
      found.filter((o) => o.huntId === r.id),
      discounts,
      r.itemId === null ? null : (every.get(r.itemId) ?? null),
    ),
  )
}

/** Queues a hunt for the hunts job; answers it as stored. */
export async function queueHunt(input: QueueInput, ctx: PluginContext): Promise<Hunt> {
  const at = iso(ctx)
  const [row] = await ctx.db
    .insert(hunts)
    .values({
      id: uuidv7(),
      query: input.query.trim(),
      itemId: input.itemId ?? null,
      depth: input.depth,
      generics: input.generics,
      status: 'queued',
      askedVia: input.askedVia,
      baselinePriceMinor: input.baseline.price?.minor ?? null,
      currency: input.baseline.price?.currency ?? null,
      baselineStore: input.baseline.store,
      baselineSize: input.baseline.size,
      createdAt: at,
      updatedAt: at,
    })
    .returning()
  if (row === undefined) throw new Error('the hunt insert returned no row')
  return toHunt(row, [], new Map(), null)
}

/** One hunt row, or the latest when id is undefined. */
export async function huntRow(id: string | undefined, ctx: PluginContext): Promise<HuntRow | null> {
  const [row] =
    id === undefined
      ? await ctx.db.select().from(hunts).orderBy(desc(hunts.createdAt), desc(hunts.id)).limit(1)
      : await ctx.db.select().from(hunts).where(eq(hunts.id, id)).limit(1)
  return row ?? null
}

/** One hunt with its offers, or the latest when id is undefined; null when there is none. */
export async function getHunt(id: string | undefined, ctx: PluginContext): Promise<Hunt | null> {
  const row = await huntRow(id, ctx)
  return row === null ? null : ((await withOffers([row], ctx))[0] ?? null)
}

/** `like` with the pattern's own % and _ taken literally. */
const contains = (word: string) =>
  sql`${hunts.query} like ${`%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`} escape '\\'`

/** Hunts, newest first, filtered. */
export async function listHunts(
  q: { query?: string | undefined; status?: HuntStatus | undefined; limit: number },
  ctx: PluginContext,
): Promise<Hunt[]> {
  const words = (q.query ?? '').split(/\s+/).filter((w) => w !== '')
  const where = and(
    ...words.map(contains),
    q.status === undefined ? undefined : eq(hunts.status, q.status),
  )
  const rows = await ctx.db
    .select()
    .from(hunts)
    .where(where)
    .orderBy(desc(hunts.createdAt), desc(hunts.id))
    .limit(q.limit)
  return withOffers(rows, ctx)
}

/** One offer by id, or null. */
export async function getOffer(id: string, ctx: PluginContext): Promise<Offer | null> {
  const [row] = await ctx.db.select().from(offers).where(eq(offers.id, id)).limit(1)
  if (row === undefined) return null
  const hunt = await huntRow(row.huntId, ctx)
  if (hunt === null) return null
  const [every, discounts] = await Promise.all([
    cadences([hunt.itemId], ctx),
    discountsOf([row.id], ctx),
  ])
  return toOffer(
    row,
    discounts.get(row.id) ?? [],
    baselineOf(hunt),
    hunt.itemId === null ? null : (every.get(hunt.itemId) ?? null),
  )
}

/** What the hunts job may run next: the oldest queued hunt, else the oldest waiting ones. */
export async function runnable(ctx: PluginContext, waitingLimit = 5): Promise<HuntRow[]> {
  const queued = await ctx.db
    .select()
    .from(hunts)
    .where(eq(hunts.status, 'queued'))
    .orderBy(asc(hunts.createdAt), asc(hunts.id))
    .limit(1)
  if (queued.length > 0) return queued
  return ctx.db
    .select()
    .from(hunts)
    .where(eq(hunts.status, 'waiting'))
    .orderBy(asc(hunts.createdAt), asc(hunts.id))
    .limit(waitingLimit)
}

/** Hunts left 'running' longer than `ms`: the job that ran them died. */
export function stuckHunts(ms: number, ctx: PluginContext): Promise<HuntRow[]> {
  const cutoff = new Date(ctx.now().getTime() - ms).toISOString()
  return ctx.db
    .select()
    .from(hunts)
    .where(
      and(
        eq(hunts.status, 'running'),
        or(lt(hunts.startedAt, cutoff), sql`${hunts.startedAt} is null`),
      ),
    )
}

/** Marks a queued or waiting hunt running; false when another run took it first. */
export async function startHunt(id: string, ctx: PluginContext): Promise<boolean> {
  const at = iso(ctx)
  const rows = await ctx.db
    .update(hunts)
    .set({ status: 'running', startedAt: at, updatedAt: at })
    .where(and(eq(hunts.id, id), inArray(hunts.status, ['queued', 'waiting'])))
    .returning({ id: hunts.id })
  return rows.length > 0
}

/** Saves what a hunt found, ranked, and what it checked, and marks it done. */
export async function saveHunt(
  id: string,
  found: {
    summary: string
    searches: number
    costUsd: number
    offers: readonly Offer[]
    checks: HuntChecks
    /** Buy now or wait (#1168); out or null when the item has too few prices. */
    timing?: Timing | null
    /** The cart math and the one button (#1170); out or null when there is none. */
    cart?: CartMath | null
    act?: HuntAct | null
    /** The answer's lines (#1171); out for none. */
    answer?: readonly AnswerLine[]
  },
  ctx: PluginContext,
): Promise<void> {
  const at = iso(ctx)
  const inserts = found.offers.map((o, rank) =>
    ctx.db.insert(offers).values({
      id: o.id,
      huntId: id,
      kind: o.kind,
      title: o.title,
      store: o.store,
      url: o.url,
      priceMinor: o.price.minor,
      currency: o.price.currency,
      shippingMinor: o.shipping?.minor ?? null,
      shortOfFreeMinor: o.shortOfFree?.minor ?? null,
      afterMinor: o.after?.currency === o.price.currency ? o.after.minor : null,
      repeatMinor: o.repeat?.currency === o.price.currency ? o.repeat.minor : null,
      coupon: o.coupon,
      landedMinor: o.landed.minor,
      size: o.size,
      quality: o.quality,
      condition: o.condition,
      why: o.why,
      confidence: o.confidence,
      rank,
      checkedAt: o.checkedAt,
      seenAt: o.seenAt,
      createdAt: at,
      updatedAt: at,
    }),
  )
  const discountRows = found.offers.flatMap((o) =>
    o.discounts.map((d, position) => discountRow(d, o.id, position, o.price.currency, at)),
  )
  await ctx.db.batch([
    // A hunt saved again replaces its offers, and their discounts with them.
    ctx.db
      .delete(offerDiscounts)
      .where(
        inArray(
          offerDiscounts.offerId,
          ctx.db.select({ id: offers.id }).from(offers).where(eq(offers.huntId, id)),
        ),
      ),
    ctx.db.delete(offers).where(eq(offers.huntId, id)),
    ...inserts,
    ...(discountRows.length === 0 ? [] : [ctx.db.insert(offerDiscounts).values(discountRows)]),
    ctx.db
      .update(hunts)
      .set({
        status: 'done',
        summary: found.summary,
        searches: Math.max(0, Math.round(found.searches)),
        costUsd: Math.max(0, found.costUsd),
        couponsSearched: found.checks.coupons,
        pagesChecked: Math.max(0, Math.round(found.checks.pages)),
        leftOut: Math.max(0, Math.round(found.checks.leftOut)),
        timing: found.timing ?? null,
        cart: found.cart ?? null,
        act: found.act ?? null,
        answer: found.answer === undefined ? null : [...found.answer],
        error: null,
        finishedAt: at,
        updatedAt: at,
      })
      .where(eq(hunts.id, id)),
  ])
}

/** A failed try: back in the queue, or failed for good after MAX_TRIES. */
export async function retryOrFail(
  row: HuntRow,
  error: string,
  ctx: PluginContext,
): Promise<'queued' | 'failed'> {
  const at = iso(ctx)
  const tries = row.tries + 1
  const status = tries >= MAX_TRIES ? 'failed' : 'queued'
  await ctx.db
    .update(hunts)
    .set({ status, tries, error, finishedAt: status === 'failed' ? at : null, updatedAt: at })
    .where(eq(hunts.id, row.id))
  return status
}

/**
 * Fails a hunt for good, with the reason, when its status is one of `from` (one that can never
 * run: queued or waiting). False when it is not (a cancel or another run got there first).
 */
export async function failHunt(
  id: string,
  error: string,
  ctx: PluginContext,
  from: readonly string[] = ['queued', 'waiting'],
): Promise<boolean> {
  const at = iso(ctx)
  const rows = await ctx.db
    .update(hunts)
    .set({ status: 'failed', error, finishedAt: at, updatedAt: at })
    .where(and(eq(hunts.id, id), inArray(hunts.status, [...from])))
    .returning({ id: hunts.id })
  return rows.length > 0
}

/** Holds a hunt for the AI budget, with the reason. */
export async function holdHunt(id: string, reason: string, ctx: PluginContext): Promise<void> {
  await ctx.db
    .update(hunts)
    .set({ status: 'waiting', error: reason, updatedAt: iso(ctx) })
    .where(eq(hunts.id, id))
}

/** Cancels a hunt that is queued or waiting; false when it is not. */
export async function cancelHunt(id: string, ctx: PluginContext): Promise<boolean> {
  const at = iso(ctx)
  const rows = await ctx.db
    .update(hunts)
    .set({ status: 'cancelled', finishedAt: at, updatedAt: at })
    .where(and(eq(hunts.id, id), inArray(hunts.status, ['queued', 'waiting'])))
    .returning({ id: hunts.id })
  return rows.length > 0
}

/** Ties a hunt to the item it was for. */
export async function linkItem(huntId: string, itemId: string, ctx: PluginContext): Promise<void> {
  await ctx.db
    .update(hunts)
    .set({ itemId, updatedAt: iso(ctx) })
    .where(eq(hunts.id, huntId))
}

/** A hunt for the same words that has not ended, or null: asking twice queues one. */
export async function openHuntFor(query: string, ctx: PluginContext): Promise<Hunt | null> {
  const [row] = await ctx.db
    .select()
    .from(hunts)
    .where(
      and(sql`lower(${hunts.query}) = ${query.trim().toLowerCase()}`, inArray(hunts.status, OPEN)),
    )
    .orderBy(desc(hunts.createdAt))
    .limit(1)
  return row === undefined ? null : ((await withOffers([row], ctx))[0] ?? null)
}

/** Unties a forgotten item from its hunts, and cancels the sweep's hunts for it not yet run. */
export async function unlinkItem(itemId: string, ctx: PluginContext): Promise<void> {
  const at = iso(ctx)
  await ctx.db.batch([
    cancelSweepHunts(itemId, ctx),
    ctx.db.update(hunts).set({ itemId: null, updatedAt: at }).where(eq(hunts.itemId, itemId)),
  ])
}

/** Whether an item has a hunt that has not ended. */
export async function hasOpenHunt(itemId: string, ctx: PluginContext): Promise<boolean> {
  const [row] = await ctx.db
    .select({ id: hunts.id })
    .from(hunts)
    .where(and(eq(hunts.itemId, itemId), inArray(hunts.status, OPEN)))
    .limit(1)
  return row !== undefined
}

/** How many hunts wait to run: queued or held for the budget. */
export async function queuedCount(ctx: PluginContext): Promise<number> {
  const [row] = await ctx.db
    .select({ n: count() })
    .from(hunts)
    .where(inArray(hunts.status, ['queued', 'waiting']))
  return row?.n ?? 0
}

/** The counts the widget shows. */
export async function counts(
  ctx: PluginContext,
): Promise<{ items: number; watching: number; queued: number }> {
  const [known, queued] = await Promise.all([itemCounts(ctx), queuedCount(ctx)])
  return { ...known, queued }
}

/** Tells the widget that hunts, items or offers changed. */
export async function emitUpdated(ctx: PluginContext): Promise<void> {
  ctx.emit(updated, { ...(await counts(ctx)), at: iso(ctx) })
}

/** Each item's best offer from its latest finished hunt. */
export async function withBest(list: readonly Item[], ctx: PluginContext): Promise<Item[]> {
  if (list.length === 0) return []
  const rows = await ctx.db
    .select()
    .from(hunts)
    .where(
      and(
        inArray(
          hunts.itemId,
          list.map((i) => i.id),
        ),
        eq(hunts.status, 'done'),
      ),
    )
    .orderBy(desc(hunts.finishedAt), desc(hunts.id))
  const latest = new Map<string, HuntRow>()
  for (const r of rows) if (r.itemId !== null && !latest.has(r.itemId)) latest.set(r.itemId, r)
  const found = await withOffers([...latest.values()], ctx)
  const best = new Map(found.map((h) => [h.itemId, h.best]))
  return list.map((i) => ({ ...i, best: best.get(i.id) ?? i.best }))
}

/** What the owner marked wrong: hosts and stores never to offer again, and "store: title". */
export async function avoidLists(
  ctx: PluginContext,
): Promise<{ avoid: string[]; wrong: string[] }> {
  const rows = await ctx.db
    .select({ store: offers.store, title: offers.title, url: offers.url })
    .from(offers)
    .where(eq(offers.verdict, 'wrong'))
    .orderBy(desc(offers.updatedAt))
    .limit(50)
  // One wrong find skips that find; a store is avoided only once two of its finds were wrong,
  // so a wrong product on a big store doesn't ban the store.
  const misses = new Map<string, number>()
  const wrong = new Set<string>()
  for (const r of rows) {
    const site = (r.url === null ? null : hostOf(r.url)) ?? r.store
    misses.set(site, (misses.get(site) ?? 0) + 1)
    wrong.add(`${r.store}: ${r.title}`)
  }
  const avoid = [...misses].filter(([, n]) => n >= 2).map(([site]) => site)
  return { avoid, wrong: [...wrong] }
}

/**
 * Keeps the owner's verdict on an offer, and its store's record when the store is in the profile
 * (#1169): one more right or wrong, the old verdict's taken back. Answers the offer, or null when
 * there is no such offer.
 */
export async function rateOffer(
  id: string,
  verdict: 'good' | 'wrong',
  why: string | null,
  ctx: PluginContext,
): Promise<Offer | null> {
  const [was] = await ctx.db
    .select({ store: offers.store, verdict: offers.verdict })
    .from(offers)
    .where(eq(offers.id, id))
    .limit(1)
  if (was === undefined) return null
  const at = iso(ctx)
  const rate = ctx.db
    .update(offers)
    .set({ verdict, verdictWhy: why, updatedAt: at })
    .where(eq(offers.id, id))
  if (was.verdict === verdict) {
    await rate
  } else {
    const less = (c: typeof stores.rightCount) => sql`max(0, ${c} - 1)`
    const more = (c: typeof stores.rightCount) => sql`${c} + 1`
    await ctx.db.batch([
      rate,
      ctx.db
        .update(stores)
        .set({
          ...(was.verdict === 'good' ? { rightCount: less(stores.rightCount) } : {}),
          ...(was.verdict === 'wrong' ? { wrongCount: less(stores.wrongCount) } : {}),
          ...(verdict === 'good'
            ? { rightCount: more(stores.rightCount) }
            : { wrongCount: more(stores.wrongCount) }),
          updatedAt: at,
        })
        .where(eq(stores.key, storeKey(was.store))),
    ])
  }
  return getOffer(id, ctx)
}

/** How far back a purchase with no hunt named looks for the hunt it followed (#1169). */
export const OWN_FIND_DAYS = 30

/**
 * The hunt a purchase followed when Silas named none (#1169): the newest one for this item that
 * finished in the 30 days up to the purchase, and before it; null when there is none.
 */
export async function huntBefore(
  itemId: string,
  boughtAt: string,
  ctx: PluginContext,
): Promise<Hunt | null> {
  const from = new Date(Date.parse(boughtAt) - OWN_FIND_DAYS * 86_400_000).toISOString()
  const [row] = await ctx.db
    .select({ id: hunts.id })
    .from(hunts)
    .where(
      and(
        eq(hunts.itemId, itemId),
        eq(hunts.status, 'done'),
        gte(hunts.finishedAt, from),
        lte(hunts.finishedAt, boughtAt),
      ),
    )
    .orderBy(desc(hunts.finishedAt))
    .limit(1)
  return row === undefined ? null : getHunt(row.id, ctx)
}

/**
 * The owner's own find after a hunt (#1169). The hunt is tied to the item when it was not, and
 * is marked beaten when their price is under its best find (per like unit when both sizes read,
 * in one currency), or it found nothing; the store of that find, when in the profile, counts one
 * more hunt beaten there, once a hunt. Answers whether it was beaten, or null with no such hunt.
 */
export async function noteOwnFind(
  huntId: string,
  find: Beaten & { size: string | null },
  itemId: string,
  ctx: PluginContext,
): Promise<boolean | null> {
  const hunt = await getHunt(huntId, ctx)
  if (hunt === null) return null
  const top = hunt.best ?? hunt.offers[0] ?? null
  const under =
    top === null || find.price === null
      ? null
      : savings({ price: top.landed, store: top.store, size: top.size }, find.price, find.size)
  const beaten = top === null || (under !== null && under.pct > 0)
  const beatenBy = { store: find.store, price: find.price, coupon: find.coupon, at: find.at }
  const at = iso(ctx)
  await ctx.db.batch([
    ctx.db
      .update(hunts)
      .set({
        ...(hunt.itemId === null ? { itemId } : {}),
        ...(beaten ? { beatenBy } : {}),
        updatedAt: at,
      })
      .where(eq(hunts.id, huntId)),
    ...(beaten && top !== null && hunt.beatenBy === null
      ? [
          ctx.db
            .update(stores)
            .set({ beatenCount: sql`${stores.beatenCount} + 1`, updatedAt: at })
            .where(eq(stores.key, storeKey(top.store))),
        ]
      : []),
  ])
  return beaten
}

/** The currency the owner used last, in a purchase or a hunt, or null. */
export async function lastCurrency(ctx: PluginContext): Promise<string | null> {
  const [bought] = await ctx.db
    .select({ currency: purchases.currency, at: purchases.createdAt })
    .from(purchases)
    .where(isNotNull(purchases.currency))
    .orderBy(desc(purchases.createdAt))
    .limit(1)
  const [hunted] = await ctx.db
    .select({ currency: hunts.currency, at: hunts.createdAt })
    .from(hunts)
    .where(isNotNull(hunts.currency))
    .orderBy(desc(hunts.createdAt))
    .limit(1)
  const last = [bought, hunted]
    .filter((r) => r !== undefined)
    .sort((a, b) => b.at.localeCompare(a.at))[0]
  return last?.currency ?? null
}

/** The hunts that finished on `day` (the owner's day), with their offers. */
export async function huntsDoneOn(day: string, ctx: PluginContext): Promise<Hunt[]> {
  // A day in any time zone lies within a day either side of the same UTC date.
  const start = new Date(`${day}T00:00:00.000Z`)
  const from = new Date(start.getTime() - 86_400_000).toISOString()
  const to = new Date(start.getTime() + 2 * 86_400_000).toISOString()
  const rows = await ctx.db
    .select()
    .from(hunts)
    .where(and(eq(hunts.status, 'done'), gte(hunts.finishedAt, from), lte(hunts.finishedAt, to)))
  const onDay = rows.filter(
    (r) => r.finishedAt !== null && ctx.dayOf(new Date(r.finishedAt)) === day,
  )
  return withOffers(onDay, ctx)
}
