// The fields of an Offer, a Hunt and the Budget that a test about something else leaves at
// nothing worked out yet (O36): spread one into a fixture before its overrides. An offer here
// reads as an old row with no delivery known, so its landed price is no total.
import type { Budget, Hunt, Offer } from '../contract.ts'
import type { ShoppingFacts } from '../server/types.ts'

export const OFFER_EXTRAS = {
  landedKnown: false,
  shortOfFree: null,
  after: null,
  repeat: null,
  discounts: [],
  yearly: null,
  checkedAt: null,
  condition: 'new',
} satisfies Partial<Offer>

export const HUNT_EXTRAS = {
  answer: [],
  timing: null,
  cart: null,
  act: null,
  checks: { coupons: false, pages: 0, leftOut: 0 },
  beatenBy: null,
} satisfies Partial<Hunt>

/** What the plans cost at most, near the numbers core's prices give them. */
export const BUDGET_PLANS = { quickUsd: 0.05, deepUsd: 0.23 } satisfies Partial<Budget>

/** A shopping profile that says nothing, for a hunt test about something else. */
export const NO_SHOPPING: ShoppingFacts = {
  stores: [],
  orderedAt: [],
  memberships: [],
  pickup: null,
  area: null,
  wishes: [],
  cashback: [],
  cards: [],
}
