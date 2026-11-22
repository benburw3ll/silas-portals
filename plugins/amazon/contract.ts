// Amazon's public contract: what its widget, the assistant and HTTP callers see. No server
// code here, so the widget imports it too. Names are public: once released, renaming an action
// or event needs an alias. Silas picks its tools by their descriptions, and fills their inputs
// from each field's .describe(): say what an action returns or changes, and when to use it.
//
// Where the data comes from: Amazon has no API for a shopper's own orders, so the owner imports
// the "Your Orders" CSV from Amazon's "Request your data" export (amazon.import) and, once they
// connect Gmail, new orders come from Amazon's order emails (amazon.mail*, ADR-0047). The cart is
// never filled by the app: the basket becomes an Amazon add-to-cart link, and the owner confirms
// on Amazon's own page. Nothing is ever bought here.
import { defineAction, defineEvent } from '@silas/sdk'
import { z } from 'zod'

/** An Amazon product id: ten letters and digits (a book's ISBN-10 counts). */
export const Asin = z
  .string()
  .regex(/^[A-Z0-9]{10}$/)
  .describe('An Amazon product id (ASIN): ten capital letters and digits, such as B0EXAMPLE1.')

/** Money as whole minor units (cents) plus its currency code, or null when the export had none. */
export const Price = z
  .object({
    minor: z.int().describe('The amount in minor units, such as cents.'),
    currency: z.string().length(3).describe('The ISO currency code, such as USD.'),
  })
  .nullable()

/** One line of one order, as imported. */
export const OrderLine = z.object({
  orderId: z.string().describe("Amazon's order id."),
  orderedAt: z.iso.datetime().describe('When the order was placed, in UTC.'),
  day: z.iso.date().describe("The owner's day the order was placed on."),
  asin: Asin,
  name: z.string().describe('The product name as Amazon gave it.'),
  quantity: z.int().min(1),
  unitPrice: Price.describe('The price of one, when the export had it.'),
  status: z.string().nullable().describe('The order status, such as Closed or Cancelled.'),
})
export type OrderLine = z.infer<typeof OrderLine>

/** One product the owner has bought, with how often: what "usual" ranks. */
export const Usual = z.object({
  asin: Asin,
  name: z.string(),
  times: z.int().min(1).describe('How many separate orders it was in.'),
  units: z.int().min(1).describe('How many were bought in all.'),
  lastAt: z.iso.datetime().describe('When it was last ordered.'),
  lastPrice: Price.describe('The price of one in the last order that had a price.'),
  url: z.url().describe("The product's page on Amazon."),
})
export type Usual = z.infer<typeof Usual>

/** One line of the basket: a product and how many. */
export const BasketLine = Usual.extend({
  quantity: z.int().min(1).max(99).describe('How many go in the cart.'),
  query: z.string().nullable().describe('What the owner asked for, when the line came from words.'),
})
export type BasketLine = z.infer<typeof BasketLine>

/** The basket: what will go into Amazon's cart once the owner confirms there. */
export const Basket = z.object({
  lines: z.array(BasketLine),
  units: z.int().min(0).describe('How many items in all.'),
  cartUrl: z
    .url()
    .nullable()
    .describe(
      "Amazon's add-to-cart link for every line, or null when the basket is empty. Opening it shows Amazon's own page where the owner confirms; nothing is bought by Silas.",
    ),
})
export type Basket = z.infer<typeof Basket>

/** A wish to buy something, in the owner's words or as an ASIN. */
export const Want = z.object({
  query: z
    .string()
    .min(1)
    .max(200)
    .describe(
      'What the owner wants, in a few words ("broccoli", "oat milk", "paper towels"), or an ASIN. Fix obvious misspellings.',
    ),
  quantity: z.int().min(1).max(99).default(1).describe('How many of it.'),
})

/** The result of matching wishes to the owner's usual products. */
export const Matched = z.object({
  lines: z.array(BasketLine).describe('Each wish matched to the product the owner buys most.'),
  unmatched: z
    .array(z.string())
    .describe('The wishes that matched nothing the owner has bought before.'),
})

export const overview = defineAction({
  name: 'amazon.overview',
  label: 'Show the overview',
  description:
    "The Amazon portal at a glance: how many orders and items are imported, the date range, when they were last imported, the owner's most bought products and the basket waiting for Amazon's cart. Call it when the owner asks about their Amazon orders in general.",
  input: z.object({}),
  output: z.object({
    orders: z.int().min(0).describe('How many orders are imported.'),
    lines: z.int().min(0).describe('How many order lines are imported.'),
    firstAt: z.iso.datetime().nullable().describe('The first imported order.'),
    lastAt: z.iso.datetime().nullable().describe('The newest imported order.'),
    importedAt: z.iso
      .datetime()
      .nullable()
      .describe(
        'When the order lines last changed: an import, or a Gmail check that added or moved one.',
      ),
    top: z.array(Usual).describe('The most bought products, most first, at most 10.'),
    basket: Basket,
  }),
})

export const orders = defineAction({
  name: 'amazon.orders',
  label: 'List orders',
  description:
    "Lists the owner's imported Amazon order lines, newest first: product, ASIN, quantity, price, date and status. Use it to answer what they ordered, when, or how much it cost; filter by words in the product name and by date.",
  input: z.object({
    query: z
      .string()
      .max(200)
      .optional()
      .describe('Words that must appear in the product name, such as "coffee". Leave out for all.'),
    since: z.iso.date().optional().describe('Only orders on or after this day.'),
    before: z.iso.date().optional().describe('Only orders before this day.'),
    limit: z.int().min(1).max(200).default(30).describe('The most lines to return.'),
  }),
  output: z.object({
    lines: z.array(OrderLine),
    total: z.int().min(0).describe('How many lines match, before the limit.'),
  }),
})

export const usual = defineAction({
  name: 'amazon.usual',
  label: 'Find what I usually buy',
  description:
    'Finds the products the owner usually buys on Amazon that match a few words ("broccoli"), most bought first, with how often and the last price. Call it to see the choices before adding to the basket, or when the owner asks what they normally get.',
  input: z.object({
    query: z
      .string()
      .min(1)
      .max(200)
      .describe('A few words for the product, such as "broccoli" or "dish soap".'),
    limit: z.int().min(1).max(20).default(5).describe('The most products to return.'),
  }),
  output: z.object({ products: z.array(Usual) }),
})

export const basket = defineAction({
  name: 'amazon.basket',
  label: 'Show the basket',
  description:
    "The basket waiting for Amazon's cart: each product and how many, and the add-to-cart link the owner opens to confirm on Amazon. Call it when the owner asks what is in their Amazon cart or basket.",
  input: z.object({}),
  output: Basket,
})

export const basketAdd = defineAction({
  name: 'amazon.basketAdd',
  label: 'Add to the basket',
  description:
    'Adds what the owner needs to their Amazon basket, each matched to the product they buy most for those words ("5 broccoli" goes to their usual broccoli). Returns what was matched, what matched nothing, and the add-to-cart link: give the owner that link, which opens Amazon\'s own page where they confirm. Nothing is bought.',
  input: z.object({
    items: z.array(Want).min(1).max(30).describe('What the owner needs, one entry per product.'),
  }),
  output: Matched.extend({ basket: Basket }),
  mutates: true,
})

export const basketSet = defineAction({
  name: 'amazon.basketSet',
  label: 'Change a basket line',
  description:
    'Sets how many of one product are in the Amazon basket; 0 takes it out. Call it when the owner changes an amount or removes something from the basket.',
  input: z.object({
    asin: Asin,
    quantity: z.int().min(0).max(99).describe('How many to keep; 0 removes the line.'),
  }),
  output: Basket,
  mutates: true,
})

export const basketClear = defineAction({
  name: 'amazon.basketClear',
  label: 'Empty the basket',
  description:
    'Empties the Amazon basket, after the owner has confirmed the cart on Amazon or changed their mind. Returns the empty basket.',
  input: z.object({}),
  output: Basket,
  mutates: true,
  risk: 'delete',
})

export const importOrders = defineAction({
  name: 'amazon.import',
  label: 'Import orders',
  description:
    'Imports Amazon order lines from the "Your Orders" CSV of Amazon\'s Request-your-data export; a line already imported is updated, not doubled. Only the widget calls it.',
  input: z.object({
    csv: z
      .string()
      .min(1)
      .max(50_000_000)
      .describe('The text of one Retail.OrderHistory CSV file, header row included.'),
  }),
  output: z.object({
    added: z.int().min(0).describe('Order lines new to the portal.'),
    updated: z.int().min(0).describe('Order lines it already had, refreshed.'),
    skipped: z.int().min(0).describe('Rows it could not read (no ASIN, no date).'),
    orders: z.int().min(0).describe('How many orders the portal holds now.'),
  }),
  mutates: true,
  tool: false,
  automatable: false,
  timeoutMs: 120_000,
})

// Gmail (ADR-0047): new orders from Amazon's order emails, read-only, so the history stays fresh
// between exports. All four are the widget's: a sign-in and a secret are the owner's alone.

/** The Gmail connection, as the widget shows it. */
export const MailState = z.object({
  connected: z.boolean().describe('Whether Gmail is signed in.'),
  client: z.boolean().describe("Whether the owner's Google OAuth client is stored."),
  step: z
    .string()
    .nullable()
    .describe('The one step before Gmail can be read, or null when it is connected.'),
  checkedAt: z.iso.datetime().nullable().describe('When Gmail was last checked.'),
  added: z.int().min(0).describe('Order lines the last check added.'),
  error: z.string().nullable().describe('What went wrong in the last check, or null.'),
  emails: z
    .int()
    .min(0)
    .describe('Amazon emails that gave order lines, within the 90 days Gmail is searched.'),
})
export type MailState = z.infer<typeof MailState>

export const mail = defineAction({
  name: 'amazon.mail',
  label: 'Show the Gmail connection',
  description:
    "The Gmail connection that reads Amazon's order emails: whether it is signed in, when it last checked and what it added.",
  input: z.object({}),
  output: MailState,
  tool: false,
})

export const mailConnect = defineAction({
  name: 'amazon.mailConnect',
  label: 'Connect Gmail',
  description:
    "Signs in to Gmail, read-only, in the browser and stores the tokens, then reads Amazon's order emails. Waits up to 10 minutes for the sign-in.",
  input: z.object({}),
  output: z.object({ connected: z.boolean(), message: z.string() }),
  mutates: true,
  // A browser sign-in, for the owner alone (#109).
  automatable: false,
  tool: false,
  timeoutMs: 11 * 60_000,
})

export const mailCheck = defineAction({
  name: 'amazon.mailCheck',
  label: 'Check Gmail now',
  description:
    'Reads new Amazon order emails in Gmail now instead of waiting for the hourly check, and adds their order lines.',
  input: z.object({}),
  output: MailState,
  mutates: true,
  automatable: false,
  tool: false,
  timeoutMs: 5 * 60_000,
})

export const mailDisconnect = defineAction({
  name: 'amazon.mailDisconnect',
  label: 'Disconnect Gmail',
  description:
    'Forgets the Gmail sign-in, so no more emails are read. The orders already added stay. Revoke the grant in the Google account too.',
  input: z.object({}),
  output: MailState,
  mutates: true,
  automatable: false,
  tool: false,
  risk: 'delete',
})

/** For the portal's own widget. */
export const updated = defineEvent({
  topic: 'amazon.updated',
  description: 'Sent when the imported orders or the basket change, with the new counts.',
  payload: z.object({
    orders: z.int().min(0),
    lines: z.int().min(0),
    basketUnits: z.int().min(0),
    at: z.iso.datetime(),
  }),
})

// Named events (ADR-0026): what happened, for other portals, automations and nudges. Counts and
// times only, never a product name.
export const imported = defineEvent({
  topic: 'amazon.imported',
  description:
    'Sent after an import, or a Gmail check that added lines or moved one to Shipped or Cancelled, with how many lines it added (0 when it only moved some) and how many orders there are.',
  payload: z.object({
    added: z.int().min(0),
    orders: z.int().min(0),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const basketChanged = defineEvent({
  topic: 'amazon.basketChanged',
  description: 'Sent when the basket changes, with how many lines and items it holds.',
  payload: z.object({
    lines: z.int().min(0),
    units: z.int().min(0),
    at: z.iso.datetime(),
  }),
})
