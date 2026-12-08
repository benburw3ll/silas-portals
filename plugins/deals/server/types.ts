// The shapes the server's modules hand each other. The public shapes are in ../contract.ts.
import type {
  Condition,
  Depth,
  Discount,
  Money,
  OfferKind,
  Quality,
  ShopStore,
} from '../contract.ts'

/** What hunt.ts is asked to find. */
export interface HuntRequest {
  id: string
  query: string
  depth: Depth
  generics: boolean
  /** What the owner pays now, when known: the yardstick. */
  baseline: { price: Money | null; store: string | null; size: string | null }
  /** Stores and hosts the owner marked wrong before: never offer them again. */
  avoid: readonly string[]
  /** Offers the owner marked wrong before, as "store: title", so the hunt skips the same mistake. */
  wrong: readonly string[]
  /** Where the owner shops, as their shopping profile says (#1161). */
  shopping: ShoppingFacts
  /** The owner's own finds for this item, newest first (#1169); out for none. */
  found?: readonly OwnFind[]
}

/**
 * What a hunt reads of the shopping profile: the stores the owner named, the ones they use first
 * (`ordered` as they said it: true, false, or null until said), and `pickup` null until said.
 */
export interface ShoppingFacts {
  stores: readonly ShopStore[]
  /** The stores the owner said they have ordered from (a store's `ordered` is true). */
  orderedAt: readonly string[]
  memberships: readonly string[]
  pickup: boolean | null
  area: string | null
  wishes: readonly string[]
  cashback: readonly string[]
  cards: readonly string[]
}

/** A profile that says nothing: an empty home, and tests about something else. */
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

/** One offer as the hunt found it, before money.ts ranks it. */
export interface OfferDraft {
  kind: OfferKind
  title: string
  store: string
  url: string | null
  price: Money
  shipping: Money | null
  coupon: string | null
  /** Minor units off the price with the coupon, when the coupon is an amount or a percent. */
  couponMinor: number | null
  size: string | null
  quality: Quality
  why: string
  confidence: number
  /**
   * New, open box, refurbished or used (#1431), as the structuring call or the find's own page
   * said; out for new, as the owner's signed-in Amazon drafts and old stored drafts are.
   */
  condition?: Condition
  /** When the store's own page confirmed the price, size and stock (#1167); else null or out. */
  checkedAt?: string | null
  /** How far the order is under the store's free-delivery minimum (#1165); else null or out. */
  shortOfFree?: Money | null
  /** Its discounts as the stack decided them (#1187); out for none. */
  discounts?: Discount[]
  /** What it costs once money comes back later, and on the next order (#1187); null or out. */
  after?: Money | null
  repeat?: Money | null
  /** The owner's own signed-in Amazon price, read from its page (#1163); out for false. */
  signedIn?: boolean
}

/** What hunt.ts answers. */
export interface HuntOutcome {
  /** The verdict in a few plain lines, for the message and the widget. */
  summary: string
  offers: OfferDraft[]
  /** What the hunt took the product to be, when it worked it out (brand, size). */
  product: { name: string; brand: string | null; size: string | null } | null
  searches: number
  costUsd: number
  /**
   * What really ran: whether the coupons angle searched, how many pages the check opened, and how
   * many finds it left out as priced far below the rest and not confirmed (#1431; out for none).
   */
  checks: { coupons: boolean; pages: number; leftOut?: number }
}

/** One line read off a receipt. */
export interface ReceiptLine {
  name: string
  brand: string | null
  size: string | null
  quantity: number
  /** The price of one, when the receipt shows it. */
  price: Money | null
}

/** What receipts.ts reads off a receipt. */
export interface ReceiptRead {
  store: string | null
  /** The day on the receipt, YYYY-MM-DD, when it shows one. */
  day: string | null
  total: Money | null
  lines: ReceiptLine[]
  costUsd: number
}

/** A product identified from a photo. */
export interface Identified {
  /** A search-ready description: brand, product, size. */
  query: string
  brand: string | null
  size: string | null
  /** A price on a shelf tag or sticker in the photo, when one shows. */
  price: Money | null
  costUsd: number
}

/** A purchase to note, from any source. */
export interface PurchaseInput {
  name: string
  brand?: string | null
  size?: string | null
  store?: string | null
  url?: string | null
  asin?: string | null
  price?: Money | null
  quantity?: number
  boughtAt?: string
  source: 'manual' | 'chat' | 'receipt' | 'photo' | 'amazon' | 'list'
  ref?: string | null
  receiptId?: string | null
  /** The coupon or code the owner used, in their words (#1169). */
  coupon?: string | null
  /** The hunt the owner bought after, when they said so (#1169). */
  huntId?: string | null
}

/** A price the owner found themselves (#1169): what the next hunt for the item starts from. */
export interface OwnFind {
  store: string | null
  price: Money | null
  coupon: string | null
  /** The day they bought it, YYYY-MM-DD. */
  day: string
}
