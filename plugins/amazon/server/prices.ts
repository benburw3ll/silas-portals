// Today's Amazon price of what the owner buys (#1020, #1039): the owner's own Buy Again page is
// read through their browser, at most PRICE_PAGES pages a day, starting where the last day
// stopped, so a long Buy Again list is read in turn and every product gets a price within the
// week. Each product they bought gets its price for the day in amazon_prices, kept KEEP_DAYS. A
// read with no bought product known reads nothing and leaves the day open; once a read or an
// import adds products, today's prices are read once more, within the day's pages. A product
// ordered at least twice in a year whose price moved far enough from the last price paid sends
// amazon.priceMoved, once per move, and a rise starts the amazon.priceRose nudge (shipped off).
// amazon.prices lists the moves; the daily line counts the day's rises. No AI and no paid price
// service; no price is kept for a product the owner never bought. Logs hold counts only.
import type { PluginContext } from '@silas/sdk'
import { and, asc, desc, eq, inArray, isNotNull, lt, lte, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { z } from 'zod'
import { priceMoved, type PriceMove } from '../contract.ts'
import { buyAgainUrl, currencyOf } from './cart.ts'
import { parseBuyAgain, type BuyAgainProduct } from './pages.ts'
import { keepPictures, type FetchPicture } from './pictures.ts'
import { linkState, pageChanged, pageGood, readPage, STOP_TEXT } from './reading.ts'
import { lines, prices } from './schema.ts'
import { isCancelled, notCancelled, price, productLink, type Shop } from './shop.ts'
import { getState, stateWrite } from './state.ts'

/** The most Buy Again pages read in one day; the pages after them wait for the next days. */
export const PRICE_PAGES = 6
/** The highest Buy Again page number a read goes to. */
export const MAX_PAGE = 99
/** How long a day's price is kept. */
export const KEEP_DAYS = 400
/** How far back "the last 12 months" reaches. */
const YEAR_DAYS = 365
/** How old a price may be and still stand for today's: the rotation reads every page in a week. */
export const FRESH_DAYS = 7
/** A move worth an event: this much under the last price paid, or this much over it. */
export const DROP_PCT = 10
export const RISE_PCT = 15
/** After a move was told, how many more points it takes to tell it again. */
export const MORE_PCT = 5
/** The nudge a rise starts (manifest.ts): off until the owner turns it on. One run a day. */
export const PRICE_ROSE = 'amazon.priceRose'
const ROSE_KEY = 'rise'

const DAY_MS = 86_400_000
/** The day read last: how many pages it took and how many bought products were known then. */
const PRICES_DAY = 'pricesDay'
/** The Buy Again page the next read starts at. */
const PRICES_FROM = 'pricesFrom'
const movedKey = (asin: string) => `moved:${asin}`

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]

/** The day `days` before now, in the owner's days. */
export const dayBefore = (ctx: PluginContext, days: number) =>
  ctx.dayOf(new Date(ctx.now().getTime() - days * DAY_MS))

const Told = z.object({ pct: z.number(), lastAt: z.string() })
const DayRead = z.object({ day: z.string(), pages: z.int().min(0), known: z.int().min(0) })
const PageNumber = z.int().min(1).max(MAX_PAGE)

/**
 * Buy Again's page `n` on the store, or null for a number out of range: always built from the
 * store's host and a checked number, never an address a page gave.
 */
export const buyAgainPage = (store: string, n: number): string | null => {
  if (!PageNumber.safeParse(n).success) return null
  return n === 1 ? buyAgainUrl(store) : `${buyAgainUrl(store)}?page=${String(n)}`
}

/** The page number a Buy Again page's next link names (`page=<n>` on the same store), or null. */
export const nextPageNumber = (next: string | null, store: string): number | null => {
  if (next === null) return null
  let url: URL
  try {
    url = new URL(next, `https://${store}`)
  } catch {
    return null
  }
  if (url.host !== store || url.protocol !== 'https:') return null
  const raw = url.searchParams.get('page') ?? ''
  return /^[1-9]\d?$/.test(raw) ? Number(raw) : null
}

/**
 * The moves worth telling, among the products with a price today: ordered in at least two
 * orders in the last year, and 10% under or 15% over the last price paid in the same currency.
 * Each is told once: again only after 5 more points, the other way, or a new order of it. A
 * rise also starts the amazon.priceRose nudge, which core holds while the owner has it off.
 */
async function priceMoves(
  ctx: PluginContext,
  shop: Shop,
  today: readonly BuyAgainProduct[],
  currency: string,
): Promise<{ moved: number; rose: number }> {
  const since = new Date(ctx.now().getTime() - YEAR_DAYS * DAY_MS).toISOString()
  const ordersInYear = new Map<string, Set<string>>()
  for (const r of shop.rows) {
    if (r.orderedAt < since || isCancelled(r.status)) continue
    ordersInYear.set(r.asin, (ordersInYear.get(r.asin) ?? new Set()).add(r.orderId))
  }
  let moved = 0
  let rose = 0
  for (const p of today) {
    const bought = shop.bought.get(p.asin)
    if (p.priceMinor === null || bought === undefined) continue
    if ((ordersInYear.get(p.asin)?.size ?? 0) < 2) continue
    const was = bought.lastPriceMinor
    if (was === null || was <= 0 || bought.currency !== currency) continue
    const pct = Math.round(((p.priceMinor - was) / was) * 100)
    const direction = pct <= -DROP_PCT ? 'down' : pct >= RISE_PCT ? 'up' : null
    if (direction === null) continue
    const told = Told.safeParse(await getState(ctx, movedKey(p.asin)))
    const again =
      !told.success ||
      told.data.lastAt !== bought.lastAt ||
      Math.sign(told.data.pct) !== Math.sign(pct) ||
      Math.abs(pct - told.data.pct) >= MORE_PCT
    if (!again) continue
    await stateWrite(ctx, movedKey(p.asin), { pct, lastAt: bought.lastAt })
    ctx.emit(priceMoved, {
      asin: p.asin,
      wasMinor: was,
      nowMinor: p.priceMinor,
      currency,
      pct,
      direction,
      at: ctx.now().toISOString(),
    })
    moved += 1
    if (direction === 'up') rose += 1
  }
  return { moved, rose }
}

/** Starts the day's rise nudge; its answer for the log ("off" until the owner turns it on). */
async function startRoseNudge(ctx: PluginContext): Promise<string> {
  try {
    const answer = await ctx.nudges.start(PRICE_ROSE, ROSE_KEY)
    return answer.started ? 'started' : answer.reason
  } catch (err) {
    ctx.log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'rise nudge failed')
    return 'failed'
  }
}

/**
 * The write that keeps today's price of products the owner bought (Buy Again's, or a cart's,
 * #1133), one row each per day, a later read of the day replacing an earlier one; none for none.
 */
export const priceWrites = (
  ctx: PluginContext,
  seen: readonly { asin: string; priceMinor: number | null; inStock: boolean }[],
  currency: string,
): BatchItem<'sqlite'>[] => {
  if (seen.length === 0) return []
  const day = ctx.dayOf()
  const at = ctx.now().toISOString()
  return [
    ctx.db
      .insert(prices)
      .values(
        seen.map((p) => ({
          asin: p.asin,
          day,
          priceMinor: p.priceMinor,
          currency: p.priceMinor === null ? null : currency,
          inStock: p.inStock,
          seenAt: at,
        })),
      )
      .onConflictDoUpdate({
        target: [prices.asin, prices.day],
        set: {
          priceMinor: sql`excluded.price_minor`,
          currency: sql`excluded.currency`,
          inStock: sql`excluded.in_stock`,
          seenAt: sql`excluded.seen_at`,
        },
      }),
  ]
}

/** What a price read did: how many pages, and why it read none when it didn't. */
export interface PricesRead {
  pages: number
  why: string | null
}

/**
 * Reads today's prices from the Buy Again page (the hourly job, or the owner's Refresh): at
 * most PRICE_PAGES pages a day, from the page the last read stopped at, round to the first page
 * after the last. Nothing at all with no bought product known (the day stays open for the read
 * after the first orders), with no browser linked or the browser closed. Once today is read, it
 * reads again only when more bought products are known than at the last read, from the first
 * page and with the day's pages left, leaving the turn where it was.
 */
export async function readPrices(
  ctx: PluginContext,
  shop: Shop,
  fetchPicture: FetchPicture,
): Promise<PricesRead> {
  const store = shop.store
  if (store === null) return { pages: 0, why: 'No Amazon store is known yet.' }
  // Nothing bought known: nothing could be kept, so nothing is read and the day isn't marked.
  const known = shop.bought.size
  if (known === 0) return { pages: 0, why: null }
  const today = ctx.dayOf()
  const mark = DayRead.safeParse(await getState(ctx, PRICES_DAY))
  const done = mark.success && mark.data.day === today ? mark.data : null
  if (done !== null && known <= done.known) return { pages: 0, why: null }
  const budget = PRICE_PAGES - (done?.pages ?? 0)
  if (budget <= 0) return { pages: 0, why: null }
  const link = await linkState(ctx)
  if (!link.linked) return { pages: 0, why: STOP_TEXT['not-linked'] }
  if (link.away) return { pages: 0, why: STOP_TEXT.away }
  const currency = currencyOf(store)
  const from = PageNumber.safeParse(await getState(ctx, PRICES_FROM))
  const found: BuyAgainProduct[] = []
  const read = new Set<number>()
  // The day's first read goes on with the turn; a second one, for products orders just added,
  // starts at the first page, where Buy Again lists the newest buys.
  let n = done !== null ? 1 : from.success ? from.data : 1
  let pages = 0
  let why: string | null = null
  // Each page once a read, until the day's pages are spent or the turn comes back round.
  while (pages < budget && !read.has(n)) {
    const url = buyAgainPage(store, n)
    if (url === null) break
    const got = await readPage(ctx, url, 'buy-again')
    if (!got.ok) {
      why = STOP_TEXT[got.stop]
      break
    }
    const page = parseBuyAgain(got.html, currency)
    if (page === null) {
      await pageChanged(ctx)
      why = STOP_TEXT.changed
      break
    }
    read.add(n)
    pages += 1
    found.push(...page.products)
    // After the last page (or a link that doesn't go on), the first page is next.
    const next = nextPageNumber(page.next, store)
    n = next !== null && next > n ? next : 1
  }
  if (pages === 0) return { pages, why }
  await pageGood(ctx)
  // Only what the owner bought: Buy Again lists those, and nothing else is kept.
  const mine = found.filter((p) => shop.bought.has(p.asin))
  const writes: BatchItem<'sqlite'>[] = [
    ...priceWrites(ctx, mine, currency),
    ctx.db.delete(prices).where(lt(prices.day, dayBefore(ctx, KEEP_DAYS))),
    stateWrite(ctx, PRICES_DAY, { day: today, pages: (done?.pages ?? 0) + pages, known }),
    // Only the day's first read moves the turn on: a second one leaves it where it was.
    ...(done === null ? [stateWrite(ctx, PRICES_FROM, n)] : []),
  ]
  await ctx.db.batch(writes as Batch)
  // A picture for each product that has none yet, kept on its order lines.
  const kept = await keepPictures(
    ctx,
    fetchPicture,
    mine.map((p) => ({ asin: p.asin, src: p.imageSrc })),
    new Set(shop.images.keys()),
  )
  for (const [asin, id] of kept) {
    await ctx.db.update(lines).set({ image: id }).where(eq(lines.asin, asin))
  }
  const { moved, rose } = await priceMoves(ctx, shop, mine, currency)
  const nudge = rose === 0 ? null : await startRoseNudge(ctx)
  ctx.log.info(
    { pages, products: found.length, kept: mine.length, moved, rose, nudge, next: n },
    'prices read',
  )
  return { pages, why }
}

/** The day of each product's newest priced order line that wasn't cancelled, by ASIN. */
const paidDays = (ctx: PluginContext, shop: Shop): Map<string, string> => {
  const out = new Map<string, string>()
  // shop.rows are newest first: the first priced line is the one the last price came from.
  for (const r of shop.rows) {
    if (out.has(r.asin) || isCancelled(r.status) || price(r.unitPriceMinor, r.currency) === null) {
      continue
    }
    out.set(r.asin, ctx.dayOf(new Date(r.orderedAt)))
  }
  return out
}

/**
 * amazon.prices: each product bought whose price on Buy Again in the last week differs from the
 * last price paid in the same currency. Rises first, the biggest first; then drops, the biggest
 * first; at most `limit`.
 */
export function priceChanges(
  ctx: PluginContext,
  shop: Shop,
  limit: number,
): { today: string; moves: PriceMove[] } {
  const today = ctx.dayOf()
  const since = dayBefore(ctx, FRESH_DAYS - 1)
  const days = paidDays(ctx, shop)
  const moves: PriceMove[] = []
  for (const p of shop.products) {
    const now = shop.facts.now.get(p.asin)
    const was = p.lastPriceMinor
    const paidDay = days.get(p.asin)
    if (now === undefined || was === null || was <= 0 || paidDay === undefined) continue
    if (p.currency !== now.currency || now.minor === was) continue
    const nowDay = ctx.dayOf(new Date(now.seenAt))
    if (nowDay < since) continue
    const pct = Math.round(((now.minor - was) / was) * 100)
    moves.push({
      asin: p.asin,
      name: p.name,
      paid: { minor: was, currency: now.currency },
      paidDay,
      now: { minor: now.minor, currency: now.currency },
      nowDay,
      pct,
      direction: now.minor > was ? 'up' : 'down',
      times: p.times,
      url: productLink(shop.store, p.asin),
      image: shop.images.get(p.asin) ?? null,
    })
  }
  moves.sort(
    (a, b) =>
      (a.direction === b.direction ? 0 : a.direction === 'up' ? -1 : 1) ||
      Math.abs(b.pct) - Math.abs(a.pct) ||
      a.name.localeCompare(b.name),
  )
  return { today, moves: moves.slice(0, limit) }
}

/**
 * How many products the Buy Again page showed on `day` at more than the last price paid for them
 * by then, in the same currency: the daily line's "cost more today".
 */
export async function risesOn(ctx: PluginContext, day: string): Promise<number> {
  const seen = await ctx.db
    .select({ asin: prices.asin, minor: prices.priceMinor, currency: prices.currency })
    .from(prices)
    .where(and(eq(prices.day, day), isNotNull(prices.priceMinor)))
  if (seen.length === 0) return 0
  const paid = await ctx.db
    .select({ asin: lines.asin, minor: lines.unitPriceMinor, currency: lines.currency })
    .from(lines)
    .where(
      and(
        inArray(
          lines.asin,
          seen.map((s) => s.asin),
        ),
        lte(lines.day, day),
        notCancelled,
        isNotNull(lines.unitPriceMinor),
      ),
    )
    .orderBy(desc(lines.orderedAt), asc(lines.orderId))
  const last = new Map<string, { minor: number; currency: string }>()
  for (const r of paid) {
    const p = price(r.minor, r.currency)
    if (p !== null && !last.has(r.asin)) last.set(r.asin, p)
  }
  return seen.filter((s) => {
    const was = last.get(s.asin)
    return s.currency === was?.currency && (s.minor ?? 0) > was.minor
  }).length
}
