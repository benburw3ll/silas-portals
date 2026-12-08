// How hard each depth of hunt looks. A hunt fans out into angles, each its own short AI call with
// web search, so no call's context grows long (a server-tool loop re-reads everything found so
// far on every search, so one long call costs far more than several short ones). Then one call
// with no web tools turns the findings into offers, and one more per top find opens its own page
// to confirm it (#1167). budget.ts prices these plans before a hunt.
import type { AiModel } from '@silas/sdk'
import type { Depth } from '../contract.ts'

/**
 * - stores: the same product at other stores, bulk and club stores and delivery services;
 * - coupons: manufacturer coupons and rebates, first-order and autoship discounts, Subscribe &
 *   Save, store circle offers, codes and cashback, with their terms;
 * - bulk: bigger packs and multi-packs with a lower unit price;
 * - generics: store brands and generics with the same ingredients or specs, and what reviews say;
 * - used: second-hand listings of the exact product (marketplaces, classifieds, auctions, resale
 *   shops), none for something used up (#1431);
 * - refurb: refurbished, renewed and open-box stock, with its grade, who refurbished it and the
 *   warranty;
 * - odd: liquidation, overstock and closeout sellers, the maker's own clearance, small specialist
 *   shops, and deal forums as pointers to a store's own page.
 */
export const ANGLES = ['stores', 'coupons', 'bulk', 'generics', 'used', 'refurb', 'odd'] as const
export type Angle = (typeof ANGLES)[number]

/** The calls that open the top finds' own pages to confirm price, size and stock. */
export interface PageCheck {
  model: AiModel
  /** The most finds' pages it opens: one call each, with one fetch and no search, 3 at a time. */
  pages: number
  /** The most output tokens of each call. */
  maxTokens: number
}

export interface HuntPlan {
  /** The model that searches. */
  model: AiModel
  /** The angles it runs; generics drops out when the owner wants this exact brand. */
  angles: readonly Angle[]
  /** Web searches each angle may run. */
  searches: number
  /** Pages each angle may open; the page check opens the top finds' pages after. */
  fetches: number
  /** The most output tokens of each angle's reply. */
  maxTokens: number
  /** The model that turns the findings into offers (no web tools). */
  structureModel: AiModel
  structureMaxTokens: number
  check: PageCheck
}

// Sized under the home's default caps at core's prices (budget.ts, ADR-0089, ADR-0090): three
// quick hunts fit in the portal's $0.50 day, or one deep one, which looks everywhere and reserves
// most of it; the sweep's quick hunt fits in the half it may use. Every call stays under Haiku's
// long-context line (100k prompt tokens in core's worst case) with its prompt at its bound
// (prompts.ts PROMPT_TOKENS): a deep angle comes to 99,750, so neither more searches nor more
// tokens fit there; a deep hunt runs more angles instead.
export const PLANS: Readonly<Record<Depth, HuntPlan>> = {
  quick: {
    model: 'claude-haiku-5-5',
    angles: ['stores', 'coupons', 'generics'],
    searches: 3,
    fetches: 0,
    maxTokens: 4_000,
    structureModel: 'claude-haiku-5-5',
    structureMaxTokens: 4_000,
    // Up to three calls, each one line of a few words after reading one page.
    check: { model: 'claude-haiku-5-5', pages: 3, maxTokens: 1_500 },
  },
  deep: {
    model: 'claude-haiku-5-5',
    angles: ['stores', 'coupons', 'bulk', 'generics', 'used', 'refurb', 'odd'],
    searches: 4,
    fetches: 0,
    maxTokens: 2_500,
    structureModel: 'claude-sonnet-5-5',
    // Seven angles' notes, and the best new finds kept beside the second-hand ones.
    structureMaxTokens: 5_000,
    // Up to six: the wider hunt finds more shops the owner doesn't know (#1431).
    check: { model: 'claude-haiku-5-5', pages: 6, maxTokens: 1_500 },
  },
}

/** The angles a hunt runs. */
export const anglesFor = (depth: Depth, generics: boolean): readonly Angle[] =>
  PLANS[depth].angles.filter((a) => generics || a !== 'generics')

/** Each angle as the owner reads it. */
const ANGLE_WORDS: Readonly<Record<Angle, string>> = {
  stores: 'other stores',
  coupons: 'coupons',
  bulk: 'bigger packs',
  generics: 'generic versions',
  used: 'used listings',
  refurb: 'refurbished and open-box stock',
  odd: 'outlets, liquidation and small shops',
}

/** "a, b and c". */
export const andWords = (xs: readonly string[]): string =>
  xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1) ?? ''}`

/**
 * What a plan runs, in one sentence, from its angles and pages and nothing else, so a reply never
 * promises a search the plan doesn't run: "It searches other stores and coupons, then opens the
 * top 3 finds' own pages to confirm price, size and stock."
 */
export const planWords = (angles: readonly Angle[], pages: number): string => {
  const runs = `It searches ${andWords(angles.map((a) => ANGLE_WORDS[a]))}`
  return pages > 0
    ? `${runs}, then opens the top ${String(pages)} finds' own pages to confirm price, size and stock.`
    : `${runs}.`
}
