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

/**
 * The Gmail messages already read (ADR-0045), so none is fetched twice: its id, when Gmail got
 * it and how many order lines it named. Rows older than the search window are pruned. No
 * subject, sender or words of the email are kept.
 */
export const mailSeen = sqliteTable('amazon_mail_seen', {
  messageId: text('message_id').primaryKey(),
  receivedAt: text('received_at').notNull(),
  lines: integer('lines').notNull(),
  seenAt: text('seen_at').notNull(),
})

/** The last Gmail check, one row (id 1): when, what it added, and what went wrong. */
export const mailCheck = sqliteTable('amazon_mail_check', {
  id: integer('id').primaryKey(),
  checkedAt: text('checked_at').notNull(),
  added: integer('added').notNull(),
  error: text('error'),
  /** Google refused the stored sign-in: only a new one fixes it. */
  reauth: integer('reauth', { mode: 'boolean' }).notNull(),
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
