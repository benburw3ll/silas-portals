// How hard each depth of hunt looks. A hunt fans out into angles, each its own short AI call with
// web search, so no call's context grows long (a server-tool loop re-reads everything found so
// far on every search, so one long call costs far more than several short ones). Then one call
// with no web tools turns the findings into offers. budget.ts prices these plans before a hunt.
import type { AiModel } from '@silas/sdk'
import type { Depth } from '../contract.ts'

/**
 * - stores: the same product at other stores, bulk and club stores and delivery services;
 * - coupons: codes, clip coupons, subscribe discounts, cashback and store sales for it;
 * - bulk: bigger packs and multi-packs with a lower unit price;
 * - generics: store brands and generics with the same ingredients or specs, and what reviews say.
 */
export const ANGLES = ['stores', 'coupons', 'bulk', 'generics'] as const
export type Angle = (typeof ANGLES)[number]

export interface HuntPlan {
  /** The model that searches. */
  model: AiModel
  /** The angles it runs; generics drops out when the owner wants this exact brand. */
  angles: readonly Angle[]
  /** Web searches each angle may run. */
  searches: number
  /** Pages each angle may open to check a price. */
  fetches: number
  /** The most output tokens of each angle's reply. */
  maxTokens: number
  /** The model that turns the findings into offers (no web tools). */
  structureModel: AiModel
  structureMaxTokens: number
}

export const PLANS: Readonly<Record<Depth, HuntPlan>> = {
  quick: {
    model: 'claude-haiku-5-5',
    angles: ['stores', 'generics'],
    searches: 3,
    fetches: 0,
    // As high as it goes with six quick hunts still in the per-portal daily cap (#1391).
    maxTokens: 6_000,
    structureModel: 'claude-haiku-5-5',
    structureMaxTokens: 4_000,
  },
  deep: {
    model: 'claude-haiku-5-5',
    angles: ['stores', 'coupons', 'bulk', 'generics'],
    // 3 searches and 1 fetch per angle keep a deep hunt (about $0.25 worst case) under the per-portal daily cap,
    // and each angle's call under Haiku's long-context line; four angles still give it depth.
    // More tokens would cross that line, and a deep hunt would no longer fit the day after a quick
    // one ("Search harder").
    searches: 3,
    fetches: 1,
    maxTokens: 3_000,
    structureModel: 'claude-sonnet-5-5',
    structureMaxTokens: 4_000,
  },
}

/** The angles a hunt runs. */
export const anglesFor = (depth: Depth, generics: boolean): readonly Angle[] =>
  PLANS[depth].angles.filter((a) => generics || a !== 'generics')
