// Amazon's tables, each named "amazon_..." (ADR-0012), following the data rules (ADR-0020).
// After a change, run `pnpm --filter @silas/plugin-amazon db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
// Class: finance (what the owner bought and paid). No addresses, payment or tracking columns are
// kept from the export.
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** One row per product per order, from Amazon's export: the natural key is the pair. */
export const lines = sqliteTable(
  'amazon_lines',
  {
    orderId: text('order_id').notNull(),
    asin: text('asin').notNull(),
    name: text('name').notNull(),
    quantity: integer('quantity').notNull(),
    /** The price of one, in minor units (cents), with its currency; null when the export had none. */
    unitPriceMinor: integer('unit_price_minor'),
    currency: text('currency'),
    status: text('status'),
    /** The export's Website column ("Amazon.com"), which says which Amazon store it was. */
    website: text('website'),
    orderedAt: text('ordered_at').notNull(),
    day: text('day').notNull(),
    /** Where the line came from: `export` or `browser` (ADR-0051). The export corrects all. */
    source: text('source').notNull().default('export'),
    /** The product's picture, a blob id (ctx.blobs), or null. The same on every line of an ASIN. */
    image: text('image'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.asin] })],
)

/**
 * One row per order (ADR-0051): its total, its status in the portal's words (ORDER_STATUSES),
 * when it is expected and when it came. Never an address, a recipient, a payment method, a
 * tracking number or a gift note.
 */
export const orders = sqliteTable('amazon_orders', {
  orderId: text('order_id').primaryKey(),
  orderedAt: text('ordered_at').notNull(),
  day: text('day').notNull(),
  /** The order's total in minor units, with its currency; null when the source had none. */
  totalMinor: integer('total_minor'),
  currency: text('currency'),
  status: text('status').notNull(),
  /** The owner's day it is expected, and the day it came; null when not known. */
  expectedDay: text('expected_day'),
  deliveredDay: text('delivered_day'),
  /** The store's host ("www.amazon.co.uk"), or null when the source didn't say. */
  store: text('store'),
  /** Who first saw it: `export` or `browser`. */
  source: text('source').notNull(),
  /** When a source last said anything about it. */
  seenAt: text('seen_at').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * The portal's own small state, by key: when the browser was last read, what Amazon wants from
 * the owner (the attention text), and the day's counters. Never a page, a URL or the owner's words.
 */
export const state = sqliteTable('amazon_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** The basket: one row per product waiting for Amazon's cart. */
export const basket = sqliteTable('amazon_basket', {
  asin: text('asin').primaryKey(),
  name: text('name').notNull(),
  quantity: integer('quantity').notNull(),
  /** What the owner asked for, when the line came from words. */
  query: text('query'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})
