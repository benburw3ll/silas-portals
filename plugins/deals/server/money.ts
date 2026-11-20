// Money for hunts (finance lane): minor units, pack sizes, landed cost, unit prices, savings and
// the ranking of offers. Pure functions, no ctx, no AI.
import type { Baseline, Money, Offer, UnitPrice } from '../contract.ts'
import type { OfferDraft } from './types.ts'

const todo = (what: string): never => {
  throw new Error(`deals: ${what} is not built yet`)
}

/** A pack size in a standard unit: grams, millilitres or a count. */
export interface Size {
  amount: number
  unit: 'g' | 'ml' | 'each'
}

/** 23.99 USD to 2399; JPY has no minor unit. */
export const toMinor = (_amount: number, _currency: string): number => todo('toMinor')

/** "$23.99", in the currency's own way. */
export const formatMoney = (_m: Money): string => todo('formatMoney')

/** "24 oz", "2 lb", "6 x 500 ml", "100 count", "2-pack" to a standard size, or null. */
export const parseSize = (_text: string | null): Size | null => todo('parseSize')

/** What an offer costs in the end: price plus shipping, less the coupon. */
export const landed = (_d: OfferDraft): Money => todo('landed')

/** The price per 100 g, 100 ml or each, for a total and a pack size. */
export const unitPrice = (_total: Money, _size: string | null): UnitPrice | null =>
  todo('unitPrice')

/** How much less than the baseline, per like unit when both sizes are known. */
export const savings = (
  _baseline: Baseline,
  _landed: Money,
  _size: string | null,
): { savings: Money; pct: number } | null => todo('savings')

/** The drafts as offers, best first: real savings, then quality, then confidence. */
export const rankOffers = (
  _huntId: string,
  _baseline: Baseline,
  _drafts: readonly OfferDraft[],
  _seenAt: string,
  _newId: () => string,
): Offer[] => todo('rankOffers')

/** The best offer that saves at least minPct, or null. */
export const bestOffer = (_offers: readonly Offer[], _minPct = 0): Offer | null => todo('bestOffer')
