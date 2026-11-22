// Deals's tables, each named "deals_..." (ADR-0012), following the data rules (ADR-0020). Class:
// finance (what the owner buys and pays). Ids are UUIDv7 text; times are UTC ISO text; money is
// whole minor units with a currency column beside it.
// After a change, run `pnpm --filter @silas/plugin-deals db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('deals_purchases_item').on(t.itemId), index('deals_purchases_ref').on(t.ref)],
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
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('deals_hunts_status').on(t.status), index('deals_hunts_item').on(t.itemId)],
)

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
    coupon: text('coupon'),
    /** What it costs in the end, as money.ts worked it out when the hunt saved it (the coupon's
     * amount is not kept, so it can't be worked out again from the columns above). */
    landedMinor: integer('landed_minor'),
    size: text('size'),
    quality: text('quality').notNull(),
    why: text('why').notNull(),
    confidence: integer('confidence').notNull(),
    /** Its place in the hunt's ranking, 0 best. */
    rank: integer('rank').notNull(),
    /** The owner's verdict: good, wrong or null. */
    verdict: text('verdict'),
    verdictWhy: text('verdict_why'),
    seenAt: text('seen_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('deals_offers_hunt').on(t.huntId)],
)
