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
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.asin] })],
)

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
