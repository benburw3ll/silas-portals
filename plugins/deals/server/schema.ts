// Deals's tables, each named "deals_..." (ADR-0012), following the data rules (ADR-0020). Class:
// finance (what the owner buys and pays). Ids are UUIDv7 text; times are UTC ISO text; money is
// whole minor units with a currency column beside it.
// After a change, run `pnpm --filter @silas/plugin-deals db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { OfferDraft } from './types.ts'

/** Something the owner buys: learned or added. */
export const items = sqliteTable(
  'deals_items',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** The name lowercased and trimmed of sizes and punctuation, for matching. */
    key: text('key').notNull(),
    brand: text('brand'),
    size: text('size'),
    store: text('store'),
    url: text('url'),
    asin: text('asin'),
    lastPriceMinor: integer('last_price_minor'),
    currency: text('currency'),
    bought: integer('bought').notNull().default(0),
    lastBoughtAt: text('last_bought_at'),
    /** Learned from the purchases: the typical days between two. */
    everyDays: real('every_days'),
    watch: integer('watch', { mode: 'boolean' }).notNull().default(false),
    source: text('source').notNull(),
    lastHuntAt: text('last_hunt_at'),
    /**
     * Amazon's price now (#1020), from the Amazon portal's amazon.priceMoved: the price in minor
     * units with its currency, when it was seen, and how far it was from the last price paid there
     * (percent, negative when lower). Null until a move was heard.
     */
    amazonNowMinor: integer('amazon_now_minor'),
    amazonNowCurrency: text('amazon_now_currency'),
    amazonNowAt: text('amazon_now_at'),
    amazonNowPct: integer('amazon_now_pct'),
    /** When the day's Amazon drops message told this item's drop, at most one message a day. */
    amazonToldAt: text('amazon_told_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('deals_items_key').on(t.key)],
)

/** One purchase of one item: from a receipt, Amazon, the owner's words. */
export const purchases = sqliteTable(
  'deals_purchases',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id').notNull(),
    store: text('store'),
    priceMinor: integer('price_minor'),
    currency: text('currency'),
    quantity: integer('quantity').notNull().default(1),
    size: text('size'),
    boughtAt: text('bought_at').notNull(),
    day: text('day').notNull(),
    source: text('source').notNull(),
    /** An outside id that makes a re-import idempotent, such as an Amazon order id and ASIN. */
    ref: text('ref'),
    receiptId: text('receipt_id'),
    /**
     * The owner's own find (#1169): the coupon or code they used, in their words, and the hunt
     * they bought after, when they said so. The next hunt for the item starts from it.
     */
    coupon: text('coupon'),
    huntId: text('hunt_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('deals_purchases_item').on(t.itemId), index('deals_purchases_ref').on(t.ref)],
)

/**
 * Amazon's price for an item, one row a day (#1168): the last amazon.priceMoved of that day (the
 * owner's day), so a hunt can say whether today's price is good. Kept from when this table came;
 * nothing earlier is guessed.
 */
export const amazonPrices = sqliteTable(
  'deals_amazon_prices',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id').notNull(),
    day: text('day').notNull(),
    priceMinor: integer('price_minor').notNull(),
    currency: text('currency').notNull(),
    seenAt: text('seen_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('deals_amazon_prices_item_day').on(t.itemId, t.day)],
)

/** A receipt the portal read. The image or PDF itself is never kept. */
export const receipts = sqliteTable('deals_receipts', {
  id: text('id').primaryKey(),
  store: text('store'),
  totalMinor: integer('total_minor'),
  currency: text('currency'),
  boughtAt: text('bought_at'),
  day: text('day'),
  lines: integer('lines').notNull().default(0),
  costUsd: real('cost_usd').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** One hunt for a product for less. */
export const hunts = sqliteTable(
  'deals_hunts',
  {
    id: text('id').primaryKey(),
    query: text('query').notNull(),
    itemId: text('item_id'),
    depth: text('depth').notNull(),
    generics: integer('generics', { mode: 'boolean' }).notNull().default(true),
    status: text('status').notNull(),
    askedVia: text('asked_via').notNull(),
    baselinePriceMinor: integer('baseline_price_minor'),
    currency: text('currency'),
    baselineStore: text('baseline_store'),
    baselineSize: text('baseline_size'),
    summary: text('summary'),
    searches: integer('searches').notNull().default(0),
    costUsd: real('cost_usd').notNull().default(0),
    error: text('error'),
    /** How many times it was tried; a hunt that fails twice stays failed. */
    tries: integer('tries').notNull().default(0),
    /**
     * What it checked, as it ran (#1167): whether its coupons search ran, and how many of its
     * finds' own pages it opened. Kept with the hunt, so an old hunt says what it ran.
     */
    couponsSearched: integer('coupons_searched', { mode: 'boolean' }).notNull().default(false),
    pagesChecked: integer('pages_checked').notNull().default(0),
    /**
     * How many finds it left out as too good to be true (#1431): priced far below the rest and
     * not confirmed on their own page. 0 for a hunt saved before it.
     */
    leftOut: integer('left_out').notNull().default(0),
    /**
     * The owner's own Amazon page (#1163): read, unread (Amazon refused: off, signed out, no
     * browser) or none (nothing to read, or a hunt they did not ask for).
     */
    amazonRead: text('amazon_read').notNull().default('none'),
    /**
     * The offers the owner's own Amazon page gave (#1163), kept as the first try read them, so a
     * retried hunt reads Amazon once: OfferDraft[] as server/types.ts has it; null before a read.
     */
    amazonOffers: text('amazon_offers', { mode: 'json' }).$type<OfferDraft[]>(),
    /**
     * Buy now or wait (#1168), worked out from the item's stored prices when the hunt was saved,
     * since it depends on the day: `{ verdict, fact }`, or null with under three prices.
     */
    timing: text('timing', { mode: 'json' }).$type<{ verdict: string; fact: string }>(),
    /**
     * The owner's own later find that beat this hunt (#1169): `{ store, price, coupon, at }`, the
     * price as `{ minor, currency }`; null until one did.
     */
    beatenBy: text('beaten_by', { mode: 'json' }).$type<{
      store: string | null
      price: { minor: number; currency: string } | null
      coupon: string | null
      at: string
    }>(),
    /**
     * The cart math and the one button (#1170), worked out when the hunt was saved, since what is
     * due depends on the day: CartMath and HuntAct as the contract has them, money as
     * `{ minor, currency }`; null when there is none.
     */
    cart: text('cart', { mode: 'json' }).$type<Record<string, unknown>>(),
    /**
     * The hunt's answer (#1171), one `{ kind, text, tone }` a line, built by code when the hunt was
     * saved; null for a hunt saved before it.
     */
    answer: text('answer', { mode: 'json' }).$type<Record<string, unknown>[]>(),
    act: text('act', { mode: 'json' }).$type<Record<string, unknown>>(),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('deals_hunts_status').on(t.status), index('deals_hunts_item').on(t.itemId)],
)

/**
 * A store in the owner's shopping profile (#1161): only a store the owner named. `key` matches a
 * find's store to it ("Walmart", "walmart.com" and "www.walmart.com" are one key). Its delivery
 * rules are in the currency beside them. The counts are how its finds held up for the owner.
 */
export const stores = sqliteTable(
  'deals_stores',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    key: text('key').notNull(),
    shops: integer('shops', { mode: 'boolean' }).notNull().default(true),
    /**
     * Whether the owner has ordered there, as they said it: null until they say, and a
     * first-order discount comes off only where they said they never have (false).
     */
    ordered: integer('ordered', { mode: 'boolean' }),
    freeDeliveryMinMinor: integer('free_delivery_min_minor'),
    deliveryMinor: integer('delivery_minor'),
    currency: text('currency'),
    pickup: integer('pickup', { mode: 'boolean' }).notNull().default(false),
    rightCount: integer('right_count').notNull().default(0),
    wrongCount: integer('wrong_count').notNull().default(0),
    beatenCount: integer('beaten_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('deals_stores_key').on(t.key)],
)

/**
 * The rest of the shopping profile, one row (id 'profile'). The lists are small and always read
 * whole, so each is a JSON column (ADR-0020 rule 7). `pickup` is null until the owner says.
 */
export const shopping = sqliteTable('deals_shopping', {
  id: text('id').primaryKey(),
  pickup: integer('pickup', { mode: 'boolean' }),
  area: text('area'),
  memberships: text('memberships', { mode: 'json' }).$type<string[]>().notNull(),
  wishes: text('wishes', { mode: 'json' }).$type<string[]>().notNull(),
  cashback: text('cashback', { mode: 'json' }).$type<string[]>().notNull(),
  cards: text('cards', { mode: 'json' }).$type<string[]>().notNull(),
  saleWeeks: text('sale_weeks', { mode: 'json' })
    .$type<{ name: string; from: string; to: string }[]>()
    .notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** One offer a hunt found. */
export const offers = sqliteTable(
  'deals_offers',
  {
    id: text('id').primaryKey(),
    huntId: text('hunt_id').notNull(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    store: text('store').notNull(),
    url: text('url'),
    priceMinor: integer('price_minor').notNull(),
    currency: text('currency').notNull(),
    shippingMinor: integer('shipping_minor'),
    /**
     * How far the order was under the store's free-delivery minimum when the hunt saved it
     * (#1165), in the offer's currency; null when it cleared it or none was known.
     */
    shortOfFreeMinor: integer('short_of_free_minor'),
    /**
     * What it costs once mailed coupons, rebates and cashback come back, and what the next order
     * costs when a first-order discount makes it differ (#1187), as the stack worked them out;
     * null when nothing comes back, or the next order costs the same.
     */
    afterMinor: integer('after_minor'),
    repeatMinor: integer('repeat_minor'),
    coupon: text('coupon'),
    /** What it costs in the end, as money.ts worked it out when the hunt saved it (the coupon's
     * amount is not kept, so it can't be worked out again from the columns above). */
    landedMinor: integer('landed_minor'),
    size: text('size'),
    quality: text('quality').notNull(),
    /** new, open_box, refurbished or used (#1431); an offer saved before it reads as new. */
    condition: text('condition').notNull().default('new'),
    why: text('why').notNull(),
    confidence: integer('confidence').notNull(),
    /** Its place in the hunt's ranking, 0 best. */
    rank: integer('rank').notNull(),
    /** When the store's own page confirmed its price, size and stock (#1167); null when not. */
    checkedAt: text('checked_at'),
    /** The owner's own signed-in Amazon price, read from its page (#1163). */
    signedIn: integer('signed_in', { mode: 'boolean' }).notNull().default(false),
    /** The owner's verdict: good, wrong or null. */
    verdict: text('verdict'),
    verdictWhy: text('verdict_why'),
    seenAt: text('seen_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('deals_offers_hunt').on(t.huntId)],
)

/**
 * One discount on an offer (#1187): what the hunt read (page and search text, untrusted, only
 * ever filling these fields) and what the stacking rules made of it when the hunt saved it
 * (`applies`, `off`, `why`, `needs`), so an old hunt reads the same later. Money in minor units
 * of `currency`, the offer's; `position` keeps the layer order. An offer saved before #1187 has
 * none and reads with its one coupon text.
 */
export const offerDiscounts = sqliteTable(
  'deals_offer_discounts',
  {
    id: text('id').primaryKey(),
    offerId: text('offer_id').notNull(),
    position: integer('position').notNull(),
    layer: text('layer').notNull(),
    label: text('label').notNull(),
    amountMinor: integer('amount_minor'),
    pct: real('pct'),
    capMinor: integer('cap_minor'),
    minOrderMinor: integer('min_order_minor'),
    firstOrder: integer('first_order', { mode: 'boolean' }).notNull().default(false),
    newCustomer: integer('new_customer', { mode: 'boolean' }).notNull().default(false),
    /** online, in_store or both. */
    channel: text('channel').notNull(),
    /** checkout, mailed or after_purchase. */
    when: text('when').notNull(),
    expiresOn: text('expires_on'),
    source: text('source'),
    applies: integer('applies', { mode: 'boolean' }).notNull(),
    offMinor: integer('off_minor'),
    why: text('why'),
    needsMinor: integer('needs_minor'),
    currency: text('currency').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('deals_offer_discounts_offer').on(t.offerId)],
)
