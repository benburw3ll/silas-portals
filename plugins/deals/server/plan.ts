// How hard each depth of hunt looks. A hunt fans out into angles, each its own short AI call with
// web search, so no call's context grows long (a server-tool loop re-reads everything found so
// far on every search, so one long call costs far more than several short ones). Then one call
// with no web tools turns the findings into offers, and one more opens the top finds' own pages
// to confirm them (#1167). budget.ts prices these plans before a hunt.
import type { AiModel } from '@silas/sdk'
import type { Depth } from '../contract.ts'

/**
 * - stores: the same product at other stores, bulk and club stores and delivery services;
 * - coupons: manufacturer coupons and rebates, first-order and autoship discounts, Subscribe &
 *   Save, store circle offers, codes and cashback, with their terms;
 * - bulk: bigger packs and multi-packs with a lower unit price;
 * - generics: store brands and generics with the same ingredients or specs, and what reviews say.
 */
export const ANGLES = ['stores', 'coupons', 'bulk', 'generics'] as const
export type Angle = (typeof ANGLES)[number]

/** The call that opens the top finds' own pages to confirm price, size and stock. */
export interface PageCheck {
  model: AiModel
  /** The most finds' pages it opens: one fetch each, and no search. */
  pages: number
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

/**
 * Three lines of a few words each, after reading up to three pages. 1,500 keeps a quick hunt
 * with generics at about $0.125 at today's prices (2,000 came to $0.1253).
 */
const CHECK: PageCheck = { model: 'claude-haiku-5-5', pages: 3, maxTokens: 1_500 }

// Sized under the home's default caps at core's prices (budget.ts, ADR-0089): a quick hunt with
// generics about $0.125, a deep one about $0.28, so a quick and a deep one fit in the portal's
// $0.50 day, and the sweep's quick hunt fits in the half it may use. Every call stays under
// Haiku's long-context line (100k prompt tokens in core's worst case): a deep angle comes to
// about 97k, so neither more searches nor more tokens fit there.
export const PLANS: Readonly<Record<Depth, HuntPlan>> = {
  quick: {
    model: 'claude-haiku-5-5',
    angles: ['stores', 'coupons', 'generics'],
    searches: 3,
    fetches: 0,
    maxTokens: 4_000,
    structureModel: 'claude-haiku-5-5',
    structureMaxTokens: 4_000,
    check: CHECK,
  },
  deep: {
    model: 'claude-haiku-5-5',
    angles: ['stores', 'coupons', 'bulk', 'generics'],
    searches: 4,
    fetches: 0,
    maxTokens: 3_000,
    structureModel: 'claude-sonnet-5-5',
    structureMaxTokens: 4_000,
    check: CHECK,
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
}

const and = (xs: readonly string[]): string =>
  xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1) ?? ''}`

/**
 * What a plan runs, in one sentence, from its angles and pages and nothing else, so a reply never
 * promises a search the plan doesn't run: "It searches other stores and coupons, then opens the
 * top 3 finds' own pages to confirm price, size and stock."
 */
export const planWords = (angles: readonly Angle[], pages: number): string => {
  const runs = `It searches ${and(angles.map((a) => ANGLE_WORDS[a]))}`
  return pages > 0
    ? `${runs}, then opens the top ${String(pages)} finds' own pages to confirm price, size and stock.`
    : `${runs}.`
}
