// Today's Amazon price of what the owner buys (#1020): once a day the owner's own Buy Again page
// is read through their browser (at most PRICE_PAGES pages), and each product they bought gets
// its price for the day in amazon_prices, kept KEEP_DAYS. A product ordered at least twice in a
// year whose price moved far enough from the last price paid sends amazon.priceMoved, once per
// move. No AI and no paid price service; no price is kept for a product the owner never bought.
// Logs hold counts only, never a product or a price.
import type { PluginContext } from '@silas/sdk'
import { eq, lt, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { z } from 'zod'
import { priceMoved } from '../contract.ts'
import { buyAgainUrl, currencyOf } from './cart.ts'
import { parseBuyAgain, type BuyAgainProduct } from './pages.ts'
import { keepPictures, type FetchPicture } from './pictures.ts'
import { linkState, pageChanged, pageGood, readPage, STOP_TEXT } from './reading.ts'
import { lines, prices } from './schema.ts'
import { isCancelled, type Shop } from './shop.ts'
import { getState, stateWrite } from './state.ts'

/** The most Buy Again pages one read takes. */
export const PRICE_PAGES = 2
/** How long a day's price is kept. */
export const KEEP_DAYS = 400
/** How far back "the last 12 months" reaches. */
const YEAR_DAYS = 365
/** A move worth an event: this much under the last price paid, or this much over it. */
export const DROP_PCT = 10
export const RISE_PCT = 15
/** After a move was told, how many more points it takes to tell it again. */
export const MORE_PCT = 5

const DAY_MS = 86_400_000
const PRICES_DAY = 'pricesDay'
const movedKey = (asin: string) => `moved:${asin}`

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]

/** The day `days` before now, in the owner's days. */
export const dayBefore = (ctx: PluginContext, days: number) =>
  ctx.dayOf(new Date(ctx.now().getTime() - days * DAY_MS))

const Told = z.object({ pct: z.number(), lastAt: z.string() })

/**
 * The moves worth telling, among the products with a price today: ordered in at least two
 * orders in the last year, and 10% under or 15% over the last price paid in the same currency.
 * Each is told once: again only after 5 more points, the other way, or a new order of it.
 */
async function priceMoves(
  ctx: PluginContext,
  shop: Shop,
  today: readonly BuyAgainProduct[],
  currency: string,
): Promise<number> {
  const since = new Date(ctx.now().getTime() - YEAR_DAYS * DAY_MS).toISOString()
  const ordersInYear = new Map<string, Set<string>>()
  for (const r of shop.rows) {
    if (r.orderedAt < since || isCancelled(r.status)) continue
    ordersInYear.set(r.asin, (ordersInYear.get(r.asin) ?? new Set()).add(r.orderId))
  }
  let moved = 0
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
  }
  return moved
}

/** What a price read did: how many pages, and why it read none when it didn't. */
export interface PricesRead {
  pages: number
  why: string | null
}

/**
 * Reads the Buy Again page once a day (the job, or the owner's Refresh when today's isn't read
 * yet): at most PRICE_PAGES pages, nothing at all with no browser linked or the browser closed.
 */
export async function readPrices(
  ctx: PluginContext,
  shop: Shop,
  fetchPicture: FetchPicture,
): Promise<PricesRead> {
  const store = shop.store
  if (store === null) return { pages: 0, why: 'No Amazon store is known yet.' }
  const today = ctx.dayOf()
  if ((await getState(ctx, PRICES_DAY)) === today) return { pages: 0, why: null }
  const link = await linkState(ctx)
  if (!link.linked) return { pages: 0, why: STOP_TEXT['not-linked'] }
  if (link.away) return { pages: 0, why: STOP_TEXT.away }
  const currency = currencyOf(store)
  const found: BuyAgainProduct[] = []
  let url = buyAgainUrl(store)
  let pages = 0
  let why: string | null = null
  for (let i = 0; i < PRICE_PAGES; i += 1) {
    const read = await readPage(ctx, url, 'buy-again')
    if (!read.ok) {
      why = STOP_TEXT[read.stop]
      break
    }
    const page = parseBuyAgain(read.html, currency)
    if (page === null) {
      await pageChanged(ctx)
      why = STOP_TEXT.changed
      break
    }
    pages += 1
    found.push(...page.products)
    if (page.next === null) break
    const nextUrl: URL = new URL(page.next, `https://${store}`)
    if (nextUrl.host !== store || nextUrl.protocol !== 'https:') break
    url = nextUrl.href
  }
  if (pages === 0) return { pages, why }
  await pageGood(ctx)
  // Only what the owner bought: Buy Again lists those, and nothing else is kept.
  const mine = found.filter((p) => shop.bought.has(p.asin))
  const at = ctx.now().toISOString()
  const writes: BatchItem<'sqlite'>[] = [
    ...(mine.length === 0
      ? []
      : [
          ctx.db
            .insert(prices)
            .values(
              mine.map((p) => ({
                asin: p.asin,
                day: today,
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
        ]),
    ctx.db.delete(prices).where(lt(prices.day, dayBefore(ctx, KEEP_DAYS))),
    stateWrite(ctx, PRICES_DAY, today),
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
  const moved = await priceMoves(ctx, shop, mine, currency)
  ctx.log.info({ pages, products: found.length, kept: mine.length, moved }, 'prices read')
  return { pages, why }
}
