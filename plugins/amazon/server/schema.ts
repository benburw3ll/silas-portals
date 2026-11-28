// Amazon's tables, each named "amazon_..." (ADR-0012), following the data rules (ADR-0020).
// After a change, run `pnpm --filter @silas/plugin-amazon db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
// Class: finance (what the owner bought and paid). No addresses, payment or tracking columns are
// kept from the export.
import { sql } from 'drizzle-orm'
import { integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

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
    /**
     * The owner's words for it when the cart sent it to Amazon and this order then held it
     * (#1019): what amazon.order answers, so the shopping list can tick it. Else null.
     */
    asked: text('asked'),
    /**
     * The local-market store whose own cart the product went in (Amazon Fresh, Whole Foods),
     * as the order page's product link names it (`almBrandId`, #1131), checked against its
     * shape; null for the main store, the export, or a link that names none.
     */
    almBrand: text('alm_brand'),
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
 * Orders Amazon's orders list showed that the reader could not read (#1034): the id, the day and
 * the store, so Orders shows a row the owner opens on Amazon, and the reason word (UnreadReason in
 * pages.ts). Never a product, a price or any page text. A later read or import of the order
 * makes it an order like the others: an id in amazon_orders is never shown from here.
 */
export const unread = sqliteTable('amazon_unread', {
  orderId: text('order_id').primaryKey(),
  /** A time inside the owner's day it was placed (the list gives the day, not the hour). */
  orderedAt: text('ordered_at').notNull(),
  day: text('day').notNull(),
  store: text('store'),
  reason: text('reason').notNull(),
  /** When a read last left it out. */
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
  /**
   * `added` (the owner's), `proposed` (Silas's, waiting for the confirm), `linked` (a confirm
   * handed its links over and no cart is known to hold it: the next confirm takes it again) or
   * `sent` (a cart on Amazon holds it, #1331).
   */
  state: text('state').notNull().default('added'),
  /** Why it is there: `owner`, `usual` (bought before) or `picked` (from a wish's candidates). */
  why: text('why').notNull().default('owner'),
  /** The price of one when it went in, in minor units, with its currency; null when not known. */
  priceMinor: integer('price_minor'),
  currency: text('currency'),
  /** When a confirm handed its links over (`linked`), or a cart was found to hold it (`sent`). */
  sentAt: text('sent_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * Things the owner asked to shop for that they never bought before (#1019): the words, and up
 * to five candidates from one search of their store. Candidate names are page text: untrusted,
 * cut to 120 characters. Class: finance.
 */
export const wishes = sqliteTable('amazon_wishes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  words: text('words').notNull(),
  quantity: integer('quantity').notNull(),
  /** The most the owner wants to pay for one, in minor units, with its currency; null for any. */
  maxMinor: integer('max_minor'),
  currency: text('currency'),
  note: text('note'),
  /** `looking`, `pick`, `none`, `carted`, `dropped` or `ordered` (a later order held it). */
  state: text('state').notNull(),
  /** JSON: at most 5 of { asin, name, priceMinor, currency, rating, ratings, image }. */
  candidates: text('candidates').notNull().default('[]'),
  /** `widget`, `silas` or `telegram`. */
  askedVia: text('asked_via').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * Today's price of what the owner buys (#1020), from their own Buy Again page, read once a day:
 * one row per product per day, kept 400 days. A price the owner paid is not copied in: it is on
 * the order line. Only products the owner bought. Class: finance.
 */
export const prices = sqliteTable(
  'amazon_prices',
  {
    asin: text('asin').notNull(),
    day: text('day').notNull(),
    /** The price now in minor units, with its currency; null when the page showed none. */
    priceMinor: integer('price_minor'),
    currency: text('currency'),
    inStock: integer('in_stock', { mode: 'boolean' }).notNull(),
    seenAt: text('seen_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.asin, t.day] })],
)

/**
 * The checkouts Silas reached for the owner's confirm (ADR-0054, #1048, #1049): how far the cart
 * act got, the checkout check's marks and the total, and how it settled. Never an address, a card
 * digit, a page or a selector: the check's address fingerprint and last four live in ctx.secrets.
 * The ticket is the extension's hold, good for 15 minutes. Class: finance.
 */
export const checkouts = sqliteTable('amazon_checkouts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** The store's host the act ran on. */
  host: text('host').notNull(),
  /** ready, stopped, placed, edited, cancelled or expired. */
  state: text('state').notNull(),
  /** The extension's hold for Buy now, Edit and Cancel, while ready. */
  ticket: text('ticket'),
  /** How many of the act's steps ran, and the code that stopped it. */
  ran: integer('ran').notNull(),
  stop: text('stop'),
  /** What the owner confirmed: items, and about what they cost. */
  units: integer('units').notNull(),
  estimateMinor: integer('estimate_minor'),
  currency: text('currency'),
  /** What the checkout showed: its total and its count of items. */
  totalMinor: integer('total_minor'),
  count: integer('count'),
  /** The check's marks: usual, differs, unknown or unlearned; matches, differs or unknown. */
  cardCheck: text('card_check'),
  addressCheck: text('address_check'),
  countCheck: text('count_check'),
  /** Amazon's order id, when the page after Buy now showed one. */
  orderId: text('order_id'),
  createdAt: text('created_at').notNull(),
  settledAt: text('settled_at'),
})

/**
 * The cart fills that run after the owner's confirm has answered (ADR-0079, #1332): one at a
 * time for the home: at most one row is `running`, which the handed-over work makes as its first
 * step (an insert that does nothing while another runs). What it was asked to put in (ASINs, how
 * many, the store's id; never a name or a link), what it put in so far, which core start ran it,
 * and how it ended. A fill still `running` from another core start was cut by the stop: it is
 * marked `stopped` and reports what went in. Class: finance.
 */
export const fills = sqliteTable(
  'amazon_fills',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** `running`, `done` or `stopped` (core stopped while it ran). */
    state: text('state').notNull(),
    /** Who asked: `widget`, `silas` or `telegram`. */
    via: text('via').notNull(),
    /** JSON: [{ asin, quantity, brand }], brand null for the main store. */
    lines: text('lines').notNull(),
    /** JSON: the ASINs a cart was found to hold in full, as each store's read-back settled them. */
    settled: text('settled').notNull().default('[]'),
    /** The code it ended on (`browser_away`, `acting_off`, a stop's), or null. */
    ended: text('ended'),
    /** The core start that ran it: a token the portal makes once per start, nothing else. */
    start: text('start').notNull(),
    startedAt: text('started_at').notNull(),
    /** The owner's day it started. */
    day: text('day').notNull(),
    endedAt: text('ended_at'),
  },
  // One fill at a time for the home, kept by the database itself.
  (t) => [
    uniqueIndex('amazon_fills_one_running')
      .on(t.state)
      .where(sql`${t.state} = 'running'`),
  ],
)
