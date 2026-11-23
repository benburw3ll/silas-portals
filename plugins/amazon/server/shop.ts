// The owner's products, from their order lines: every read of the basket, the usual products and
// the overview starts from loadShop(). Reads through ctx.db only.
import type { PluginContext } from '@silas/sdk'
import { and, asc, desc, eq, gte, isNotNull, max, min, sql } from 'drizzle-orm'
import { Asin, type Usual } from '../contract.ts'
import { localMarketName, STORE_HOSTS } from '../stores.ts'
import { amazonHost, ordersHost, productUrl, STORES } from './cart.ts'
import type { Product } from './match.ts'
import { linkState } from './reading.ts'
import { lines, prices } from './schema.ts'
/** Amazon's status for an order that never went out, in either spelling. */
export const CANCELLED = new Set(['cancelled', 'canceled'])
export const isCancelled = (status: string | null): boolean =>
  status !== null && CANCELLED.has(status.trim().toLowerCase())
/** The same test in SQL. */
export const notCancelled = sql`lower(trim(coalesce(${lines.status}, ''))) not in ('cancelled', 'canceled')`

export const plural = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`

/** A price for the contract: null unless it has whole minor units and a three-letter currency. */
export const price = (minor: number | null, currency: string | null) =>
  minor !== null && Number.isInteger(minor) && currency?.length === 3 ? { minor, currency } : null

/** "$12.99": money for Telegram and the logs' own words, in the currency's own digits. */
export function moneyText(p: { minor: number; currency: string }): string {
  try {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: p.currency })
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2
    return format.format(p.minor / 10 ** digits)
  } catch {
    return `${(p.minor / 100).toFixed(2)} ${p.currency}`
  }
}

// --- Products: the order lines summed per ASIN ---------------------------------------------

export interface Row {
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
  almBrand: string | null
}

/**
 * Sums lines, newest first, per ASIN: the newest line gives the name, the newest priced one the
 * price, the newest that names a local-market store the store (#1131).
 */
export const aggregate = (rows: readonly Row[]): Map<string, Product> => {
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
        almBrand: null,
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
    p.almBrand ??= r.almBrand
  }
  return out
}

/** What every read starts from: all lines, newest first, and the products the owner bought. */
export interface Shop {
  rows: Row[]
  /** The store links go to: the one most orders came from, else the owner's pick, else amazon.com. */
  host: string
  /**
   * The store the browser reads: the one most orders came from, else the owner's pick, else the
   * one store they allowed in the browser, or null.
   */
  store: string | null
  /** Each product's picture (a blob id), by ASIN. */
  images: Map<string, string>
  /** Products from lines that weren't cancelled, by ASIN. */
  bought: Map<string, Product>
  products: Product[]
  /** A year before now, as a time: "the last 12 months" starts there. */
  yearAgo: string
  /** Today's prices from Buy Again and the lowest seen in a year (#1020). */
  facts: Awaited<ReturnType<typeof priceFacts>>
}

/** The store the owner picked (the master's `store` want), as a host, or null. */
export const pickedStore = async (ctx: PluginContext): Promise<string | null> => {
  const picked = (await ctx.wants()).store
  return typeof picked === 'string' && STORES.has(picked) ? `www.${picked}` : null
}

/**
 * The store the owner allowed in the browser's own prompt, when it is exactly one of Amazon's:
 * with no order and no pick, that click already says which store is theirs. Null with none
 * allowed, or with several (then the pick decides).
 */
export const allowedStore = async (ctx: PluginContext): Promise<string | null> => {
  const allowed = (await linkState(ctx)).allowed.filter((h) => STORE_HOSTS.includes(h))
  return allowed.length === 1 ? (allowed[0] ?? null) : null
}

export const loadShop = async (ctx: PluginContext): Promise<Shop> => {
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
      almBrand: lines.almBrand,
    })
    .from(lines)
    .orderBy(desc(lines.orderedAt), asc(lines.orderId), asc(lines.asin))
  const bought = aggregate(rows.filter((r) => !isCancelled(r.status)))
  const store =
    ordersHost(rows.map((r) => r.website)) ?? (await pickedStore(ctx)) ?? (await allowedStore(ctx))
  const images = new Map<string, string>()
  for (const r of rows) if (r.image !== null && !images.has(r.asin)) images.set(r.asin, r.image)
  return {
    rows,
    host: store ?? amazonHost([]),
    store,
    images,
    bought,
    products: [...bought.values()],
    yearAgo: new Date(ctx.now().getTime() - 365 * 86_400_000).toISOString(),
    facts: await priceFacts(ctx),
  }
}

/**
 * A product's page on a store (#1036), or null while no store is known or for an id that isn't an
 * ASIN: always productUrl()'s link from the id, never an address a page gave.
 */
export const productLink = (store: string | null, asin: string): string | null =>
  store === null || !Asin.safeParse(asin).success ? null : productUrl(store, asin)

/** The local-market store whose cart a product goes in, named (#1131), or null for the main one. */
export const storeOf = (shop: Shop, p: Product): Usual['store'] =>
  p.almBrand === null ? null : { brand: p.almBrand, name: localMarketName(shop.host, p.almBrand) }

export const toUsual = (shop: Shop, p: Product): Usual => ({
  asin: p.asin,
  name: p.name,
  times: p.times,
  units: p.units,
  lastAt: p.lastAt,
  lastPrice: price(p.lastPriceMinor, p.currency),
  url: productUrl(shop.host, p.asin),
  image: shop.images.get(p.asin) ?? null,
  priceNow: shop.facts.now.get(p.asin) ?? null,
  lowest: lowestOf(shop, p),
  store: storeOf(shop, p),
})

/**
 * The lowest of what was paid and seen for a product in the last 12 months, in the currency of
 * its last price (else of today's). Null until a Buy Again read saw a price for it: with nothing
 * read, amazon.usual answers as before (#1020).
 */
export function lowestOf(shop: Shop, p: Product): { minor: number; currency: string } | null {
  if (!shop.facts.lowSeen.has(p.asin)) return null
  const currency = p.currency ?? shop.facts.now.get(p.asin)?.currency ?? null
  if (currency === null) return null
  const since = shop.yearAgo
  const paid = shop.rows
    .filter(
      (r) =>
        r.asin === p.asin &&
        r.orderedAt >= since &&
        !isCancelled(r.status) &&
        r.currency === currency &&
        r.unitPriceMinor !== null,
    )
    .map((r) => r.unitPriceMinor ?? 0)
  const seen = (shop.facts.lowSeen.get(p.asin) ?? [])
    .filter((l) => l.currency === currency)
    .map((l) => l.minor)
  const all = [...paid, ...seen]
  return all.length === 0 ? null : { minor: Math.min(...all), currency }
}

/** Most orders first, then most units, then the newest. */
export const mostBought = (products: readonly Product[]): Product[] =>
  [...products].sort(
    (a, b) => b.times - a.times || b.units - a.units || b.lastAt.localeCompare(a.lastAt),
  )

const DAY_MS = 86_400_000
/** How far back "the last 12 months" reaches. */
const YEAR_DAYS = 365
const dayBefore = (ctx: PluginContext, days: number) =>
  ctx.dayOf(new Date(ctx.now().getTime() - days * DAY_MS))

/** Each product's latest price with one shown, and the lowest seen in a year, for amazon.usual. */
export async function priceFacts(ctx: PluginContext): Promise<{
  now: Map<string, { minor: number; currency: string; seenAt: string }>
  lowSeen: Map<string, { minor: number; currency: string }[]>
}> {
  const latest = ctx.db
    .select({ asin: prices.asin, day: max(prices.day).as('latest_day') })
    .from(prices)
    .where(isNotNull(prices.priceMinor))
    .groupBy(prices.asin)
    .as('latest')
  const rows = await ctx.db
    .select({
      asin: prices.asin,
      minor: prices.priceMinor,
      currency: prices.currency,
      seenAt: prices.seenAt,
    })
    .from(prices)
    .innerJoin(latest, and(eq(prices.asin, latest.asin), eq(prices.day, latest.day)))
  const now = new Map<string, { minor: number; currency: string; seenAt: string }>()
  for (const r of rows) {
    if (r.minor !== null && r.currency?.length === 3) {
      now.set(r.asin, { minor: r.minor, currency: r.currency, seenAt: r.seenAt })
    }
  }
  const low = await ctx.db
    .select({ asin: prices.asin, currency: prices.currency, minor: min(prices.priceMinor) })
    .from(prices)
    .where(and(gte(prices.day, dayBefore(ctx, YEAR_DAYS)), isNotNull(prices.priceMinor)))
    .groupBy(prices.asin, prices.currency)
  const lowSeen = new Map<string, { minor: number; currency: string }[]>()
  for (const r of low) {
    if (r.minor === null || r.currency?.length !== 3) continue
    lowSeen.set(r.asin, [...(lowSeen.get(r.asin) ?? []), { minor: r.minor, currency: r.currency }])
  }
  return { now, lowSeen }
}
