// Deals's public contract: what its widget, the assistant and HTTP callers see. No server
// code here, so the widget imports it too. Names are public: once released, renaming an action
// or event needs an alias. Silas picks its tools by their descriptions, and fills their inputs
// from each field's .describe(): say what an action returns or changes, and when to use it.
//
// What the portal does: the owner names a product (words, a photo, a receipt line) and the
// portal hunts the web for it for less: the same product at another store, a coupon or cashback,
// a bigger pack with a lower unit price, or a generic version that holds up. It learns what the
// owner buys again and again and, for what they watch, hunts again by itself and says when it
// finds it cheaper. Hunting calls Claude with web search, so it runs in a job, never inside a
// Silas tool (#138): deals.find only queues a hunt, and the result arrives by message.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

/** Money as whole minor units (cents) plus its currency code (data rule 6). */
export const Money = z.object({
  minor: z.int().describe('The amount in minor units, such as cents.'),
  currency: z.string().length(3).describe('The ISO currency code, such as USD.'),
})
export type Money = z.infer<typeof Money>

/** How hard a hunt looks: quick is a few searches; deep runs every angle and opens pages. */
export const DEPTHS = ['quick', 'deep'] as const
export const Depth = z.enum(DEPTHS)
export type Depth = z.infer<typeof Depth>

/**
 * What an offer is next to what the owner buys now:
 * - same: the same product at another store;
 * - coupon: the same product with a code, a clip coupon, a subscribe discount or cashback;
 * - bulk: the same product in a bigger pack with a lower unit price;
 * - generic: a store brand or generic version;
 * - similar: a slightly different version (another size, flavour or model).
 */
export const OFFER_KINDS = ['same', 'coupon', 'bulk', 'generic', 'similar'] as const
export const OfferKind = z.enum(OFFER_KINDS)
export type OfferKind = z.infer<typeof OfferKind>

/**
 * How sure the hunt is that the offer is as good as what the owner buys:
 * - same: it is the same product;
 * - equal: the same ingredients or specs, shown by the listing or a source;
 * - comparable: reviews or tests rate it as good;
 * - unsure: the hunt could not tell.
 */
export const QUALITIES = ['same', 'equal', 'comparable', 'unsure'] as const
export const Quality = z.enum(QUALITIES)
export type Quality = z.infer<typeof Quality>

/** The price of one standard unit, for comparing packs: per 100 g, per 100 ml or each. */
export const UnitPrice = z.object({
  minor: z.number().min(0).describe('The price of one unit in minor units; may have decimals.'),
  currency: z.string().length(3),
  per: z.enum(['100g', '100ml', 'each']).describe('The unit the price is for.'),
})
export type UnitPrice = z.infer<typeof UnitPrice>

/** One cheaper option a hunt found. */
export const Offer = z.object({
  id: z.string(),
  huntId: z.string(),
  kind: OfferKind,
  title: z.string().describe('The product as the store lists it.'),
  store: z.string().describe('The store or site, such as Walmart or costco.com.'),
  url: z.url().nullable().describe("The product's page, or null when the hunt had none."),
  price: Money.describe('The listed price of the pack.'),
  shipping: Money.nullable().describe('Delivery, fees and a tip where one is usual, when known.'),
  coupon: z
    .string()
    .nullable()
    .describe('A code, or what to clip or join for the price, when it needs one.'),
  size: z.string().nullable().describe('The pack size as listed, such as "24 oz" or "2 x 100".'),
  landed: Money.describe('What it costs in the end: price plus shipping, less any coupon.'),
  unitPrice: UnitPrice.nullable().describe('The landed price per unit, when the size is known.'),
  savings: Money.nullable().describe('How much less than what the owner pays now, per like unit.'),
  savingsPct: z.number().nullable().describe('The savings as a percent, 0 to 100.'),
  quality: Quality,
  why: z.string().describe('Why it is as good, and what to check before buying.'),
  confidence: z.int().min(0).max(100).describe('How sure the hunt is of the price and match.'),
  seenAt: z.iso.datetime().describe('When the hunt saw the price.'),
})
export type Offer = z.infer<typeof Offer>

export const HUNT_STATUSES = [
  'queued',
  'running',
  'done',
  'failed',
  'waiting',
  'cancelled',
] as const
/** waiting: held for the AI budget, and tried again when there is room. */
export const HuntStatus = z.enum(HUNT_STATUSES)
export type HuntStatus = z.infer<typeof HuntStatus>

/** list: looked up for a shopping list (deals.findMany); the list shows it, so no message per hunt. */
export const ASKED_VIA = ['widget', 'silas', 'telegram', 'photo', 'sweep', 'list'] as const
export const AskedVia = z.enum(ASKED_VIA)
export type AskedVia = z.infer<typeof AskedVia>

/** What the owner pays now: the hunt's yardstick. */
export const Baseline = z.object({
  price: Money.nullable().describe('What the owner pays for one pack, when known.'),
  store: z.string().nullable().describe('Where they buy it now.'),
  size: z.string().nullable().describe('The pack size they buy.'),
})
export type Baseline = z.infer<typeof Baseline>

/** One hunt: what was asked, how it went and what it found, best first. */
export const Hunt = z.object({
  id: z.string(),
  query: z.string().describe('What was hunted, as the owner put it or as a photo was read.'),
  itemId: z.string().nullable().describe('The watched item it was for, when there is one.'),
  depth: Depth,
  generics: z.boolean().describe('Whether generic and store-brand versions count.'),
  status: HuntStatus,
  askedVia: AskedVia,
  baseline: Baseline,
  summary: z.string().nullable().describe("The hunt's verdict in a few lines, once done."),
  offers: z.array(Offer).describe('What it found, best first.'),
  best: Offer.nullable().describe('The best offer that beats the baseline, if any.'),
  searches: z.int().min(0).describe('How many web searches it ran.'),
  costUsd: z.number().min(0).describe('What its AI calls cost, in US dollars.'),
  error: z.string().nullable().describe('Why it failed or waits, in plain words.'),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
})
export type Hunt = z.infer<typeof Hunt>

/** list: ticked bought on the To-do portal's shopping list (todo.itemBought). */
export const ITEM_SOURCES = [
  'manual',
  'chat',
  'receipt',
  'photo',
  'amazon',
  'hunt',
  'list',
] as const
export const ItemSource = z.enum(ITEM_SOURCES)
export type ItemSource = z.infer<typeof ItemSource>

/** Something the owner buys: learned from receipts, Amazon and what they say, or added. */
export const Item = z.object({
  id: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  size: z.string().nullable(),
  store: z.string().nullable().describe('Where the owner buys it most.'),
  url: z.url().nullable(),
  lastPrice: Money.nullable().describe('What they paid for one last time.'),
  bought: z.int().min(0).describe('How many purchases the portal has seen.'),
  lastBoughtAt: z.iso.datetime().nullable(),
  everyDays: z.number().nullable().describe('How often they buy it, in days, once learned.'),
  nextAt: z.iso.datetime().nullable().describe('When they will likely buy it next.'),
  watch: z.boolean().describe('Whether the portal hunts for it again by itself.'),
  source: ItemSource,
  lastHuntAt: z.iso.datetime().nullable(),
  best: Offer.nullable().describe('The best offer its last hunt found, if any.'),
  amazonNow: z
    .object({
      price: Money.describe("Amazon's price for one now, from the owner's Buy Again page."),
      seenAt: z.iso.datetime(),
      pct: z
        .int()
        .describe(
          'How far it is from what the owner last paid on Amazon, in percent: negative is less.',
        ),
    })
    .nullable()
    .describe("Amazon's price now, once the Amazon portal said it moved; else null."),
})
export type Item = z.infer<typeof Item>

/** The AI budget the hunts run within: the home's caps, read only. */
export const Budget = z.object({
  todayUsd: z.number().min(0).describe("What Deals's AI calls cost today."),
  leftUsd: z.number().min(0).describe('What Deals may still spend today under the caps.'),
  quickHuntsLeft: z.int().min(0).describe('About how many quick hunts fit in what is left.'),
})
export type Budget = z.infer<typeof Budget>

const paidFields = {
  paid: z
    .number()
    .min(0)
    .max(1_000_000)
    .optional()
    .describe(
      "What the owner pays now for one pack, in the currency's main unit, such as 23.99. Leave out when unknown.",
    ),
  currency: z
    .string()
    .length(3)
    .optional()
    .describe('The ISO currency code of paid, such as USD. Leave out for the one used last.'),
  store: z
    .string()
    .max(80)
    .optional()
    .describe('Where the owner buys it now, such as Amazon or Costco.'),
  size: z
    .string()
    .max(60)
    .optional()
    .describe('The pack size, such as "24 oz", "2 lb", "100 count" or "6 x 500 ml".'),
}

export const overview = defineAction({
  name: 'deals.overview',
  label: 'Show the overview',
  description:
    'Deals at a glance: the latest hunts and what they found, how many items the owner buys are watched, hunts waiting, and the AI budget left today. Call it when the owner asks about deals, savings or hunts in general.',
  outside: true,
  input: z.object({}),
  output: z.object({
    items: z.int().min(0).describe('How many things the owner buys the portal knows.'),
    watching: z.int().min(0).describe('How many of them it hunts again by itself.'),
    queued: z.int().min(0).describe('Hunts waiting to run.'),
    recent: z.array(Hunt).describe('The latest hunts, newest first, at most 5.'),
    budget: Budget,
  }),
})

export const find = defineAction({
  name: 'deals.find',
  label: 'Find it cheaper',
  description:
    'Starts a hunt for a product for less: other stores, coupons, bigger packs and, unless told not to, generic versions that hold up. It only queues the hunt; the results come by message within a few minutes and in deals.results. Use it whenever the owner asks to find something cheaper, a better deal, a coupon or a generic version. Give what they pay now when they say it.',
  outside: true,
  input: z.object({
    query: z
      .string()
      .min(2)
      .max(300)
      .describe(
        'The product, as exactly as known: brand, name, size, or a product link. Fix obvious misspellings.',
      ),
    ...paidFields,
    depth: Depth.default('quick').describe(
      'quick for a fast look; deep when the owner asks to search hard, which costs more.',
    ),
    generics: z
      .boolean()
      .default(true)
      .describe('Whether generic and store-brand versions count; false for this exact brand.'),
    watch: z
      .boolean()
      .default(false)
      .describe('Also keep watching it and hunt again by itself, when the owner asks for that.'),
  }),
  output: z.object({
    hunt: Hunt,
    note: z.string().describe('What happens next, to tell the owner.'),
  }),
  mutates: true,
})

export const results = defineAction({
  name: 'deals.results',
  label: 'Show a hunt',
  description:
    'One hunt with everything it found, best first: price, store, link, coupon, unit price, savings and why it holds up. Leave huntId out for the latest. Call it when the owner asks what a hunt found or follows up on a deal Silas sent.',
  outside: true,
  input: z.object({
    huntId: z
      .string()
      .optional()
      .describe('The hunt, from deals.hunts or a message; out for the latest.'),
  }),
  output: z.object({ hunt: Hunt.nullable() }),
})

export const hunts = defineAction({
  name: 'deals.hunts',
  label: 'List hunts',
  description:
    'Lists hunts, newest first, with their status and best find; filter by words in what was hunted. Call it when the owner asks what deals Silas has looked for or found.',
  outside: true,
  input: z.object({
    query: z.string().max(200).optional().describe('Words in what was hunted. Leave out for all.'),
    status: HuntStatus.optional().describe('Only hunts with this status.'),
    limit: z.int().min(1).max(50).default(10).describe('The most hunts to return.'),
  }),
  output: z.object({ hunts: z.array(Hunt) }),
})

export const cancel = defineAction({
  name: 'deals.cancel',
  label: 'Cancel a hunt',
  description:
    'Stops a hunt that is queued or waiting for budget, before it runs. Call it when the owner no longer wants a hunt they asked for.',
  outside: true,
  input: z.object({ huntId: z.string().describe('The hunt to stop.') }),
  output: z.object({ hunt: Hunt }),
  mutates: true,
})

export const items = defineAction({
  name: 'deals.items',
  label: 'List what I buy',
  description:
    'Lists the things the owner buys again and again, as the portal learned them from receipts, Amazon and what they said: last price, how often, when next, whether watched, and the best deal found. Call it when the owner asks what they buy regularly or what is watched.',
  outside: true,
  input: z.object({
    query: z.string().max(200).optional().describe('Words in the item name. Leave out for all.'),
    watching: z.boolean().optional().describe('true for only watched items.'),
    limit: z.int().min(1).max(100).default(30).describe('The most items to return.'),
  }),
  output: z.object({ items: z.array(Item) }),
})

export const watch = defineAction({
  name: 'deals.watch',
  label: 'Watch an item',
  description:
    'Starts or stops watching something the owner buys: a watched item is hunted again by itself, and the owner gets a message when it is found cheaper. Adds the item when it is new. Use it when the owner says to keep an eye on a price or stop watching.',
  outside: true,
  input: z.object({
    name: z
      .string()
      .min(2)
      .max(200)
      .describe("The item, as in deals.items or in the owner's words."),
    ...paidFields,
    watch: z.boolean().default(true).describe('false to stop watching.'),
  }),
  output: z.object({ item: Item }),
  mutates: true,
})

export const bought = defineAction({
  name: 'deals.bought',
  label: 'Note a purchase',
  description:
    'Notes that the owner bought something, what it cost and where, so the portal learns what they buy, how often and what they pay. Use it when the owner says they bought or ordered something.',
  outside: true,
  input: z.object({
    name: z.string().min(2).max(200).describe('What they bought, with brand and size when said.'),
    ...paidFields,
    quantity: z.int().min(1).max(999).default(1).describe('How many packs.'),
    day: z.iso.date().optional().describe('The day they bought it; out for today.'),
  }),
  output: z.object({ item: Item }),
  mutates: true,
})

export const forget = defineAction({
  name: 'deals.forget',
  label: 'Forget an item',
  description:
    'Forgets one item the owner buys, with its purchases, so it is no longer learned from or watched. Call it only when the owner asks to forget or remove an item.',
  input: z.object({ itemId: z.string().describe('The item, from deals.items.') }),
  output: z.object({ forgotten: z.boolean() }),
  mutates: true,
  risk: 'delete',
})

export const rate = defineAction({
  name: 'deals.rate',
  label: 'Rate a find',
  description:
    'Tells the portal whether a find was good or wrong (the wrong product, a bad store, a price that was not there), so later hunts learn from it. Use it when the owner says a deal was good or wrong.',
  outside: true,
  input: z.object({
    offerId: z.string().describe('The offer, from deals.results.'),
    verdict: z.enum(['good', 'wrong']).describe('good, or wrong when it misled.'),
    why: z.string().max(200).optional().describe('What was wrong, in a few words.'),
  }),
  output: z.object({ offer: Offer }),
  mutates: true,
})

export const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const

export const readReceipt = defineAction({
  name: 'deals.readReceipt',
  label: 'Read a receipt',
  description:
    'Reads a receipt (a photo or a PDF) and notes every line as a purchase, so the portal learns what the owner buys and pays. Only the widget calls it.',
  outside: true,
  input: z.object({
    data: z.base64().max(14_000_000).describe('The file, base64 without a data: prefix.'),
    mediaType: z.enum(RECEIPT_TYPES).describe('The file type.'),
  }),
  output: z.object({
    store: z.string().nullable().describe('The store the receipt is from.'),
    day: z.iso.date().nullable().describe('The day on the receipt.'),
    lines: z.int().min(0).describe('Lines read.'),
    items: z.array(Item).describe('The items those lines were noted on.'),
  }),
  mutates: true,
  tool: false,
  automatable: false,
  timeoutMs: 120_000,
})

// A list of things (the To-do portal's shopping list, #982): what each costs where, from what the
// portal knows, and a capped look-up for the rest.

/** Where a list price comes from: a hunt's find, what the owner last paid, or the last Amazon price. */
export const PRICE_SOURCES = ['hunt', 'purchase', 'amazon', 'amazon-now'] as const
/** A list price counts as fresh when it was seen within this many days. */
export const FRESH_DAYS = 7
/** The most quantity a list line takes. */
export const MAX_LIST_QUANTITY = 99

/** One thing's price at one store. */
export const ListPrice = z.object({
  store: z.string().describe('The store or site, such as Amazon or costco.com.'),
  landed: Money.describe('What one pack costs in the end.'),
  unitPrice: UnitPrice.nullable().describe('The price per unit, when the size is known.'),
  url: z.url().nullable().describe("The product's page, when known: a link the owner opens."),
  source: z
    .enum(PRICE_SOURCES)
    .describe(
      "hunt: a hunt found it; purchase: what the owner last paid there; amazon: the last price paid on Amazon; amazon-now: Amazon's price today, from the owner's Buy Again page in the last 7 days.",
    ),
  seenAt: z.iso.datetime().describe('When the price was seen or paid.'),
})
export type ListPrice = z.infer<typeof ListPrice>

/** One thing on a list, priced. */
export const PricedItem = z.object({
  name: z.string(),
  quantity: z.int().min(1).max(MAX_LIST_QUANTITY),
  itemId: z.string().nullable().describe('The item the portal knows it as, or null.'),
  cheapest: ListPrice.nullable().describe("The lowest price in the list's currency, or null."),
  others: z.array(ListPrice).describe('The other prices known, lowest first.'),
  fresh: z.boolean().describe('Whether the cheapest was seen in the last 7 days.'),
  hunt: z
    .object({ id: z.string(), status: HuntStatus })
    .nullable()
    .describe('A look-up for it that is queued, running or waiting for budget, or null.'),
})
export type PricedItem = z.infer<typeof PricedItem>

/** A store that is cheapest for at least one thing on the list. */
export const StoreTotal = z.object({
  store: z.string(),
  names: z.array(z.string()).describe('The things it is cheapest for.'),
  totals: z
    .array(Money)
    .describe("What they cost there, each pack's price times how many, per currency."),
})
export type StoreTotal = z.infer<typeof StoreTotal>

export const compare = defineAction({
  name: 'deals.compare',
  label: 'Price a list',
  description:
    "Prices a list of things, such as a shopping list, from what the portal already knows, with no web search and no AI: for each, its cheapest store and price among the last hunt's find, what the owner last paid and where, and the last Amazon price; whether that price is fresh (seen in the last 7 days); and a look-up under way. Also the stores that are cheapest for something, with their totals, cheapest first, and the AI budget left. Call it when the owner asks where their list is cheapest or what the things on it cost.",
  outside: true,
  input: z.object({
    items: z
      .array(
        z.object({
          name: z
            .string()
            .min(1)
            .max(200)
            .describe('The thing, as on the list, such as "oat milk".'),
          quantity: z.int().min(1).max(MAX_LIST_QUANTITY).default(1).describe('How many.'),
        }),
      )
      .min(1)
      .max(50)
      .describe('The list, one entry per thing.'),
  }),
  output: z.object({
    items: z.array(PricedItem).describe("The list's things, in its order."),
    stores: z
      .array(StoreTotal)
      .describe('The stores cheapest for something, cheapest total first.'),
    budget: Budget,
  }),
})

export const LIST_SKIPS = ['fresh', 'running', 'budget'] as const

export const findMany = defineAction({
  name: 'deals.findMany',
  label: 'Look up a list',
  description:
    "Queues a quick look-up (a hunt, generics on) for each thing on a list that has no fresh price and none under way, in the list's order, and only as many as today's AI budget holds. It only queues: the prices show in deals.compare within minutes, with no message per thing. Returns what was queued, what was skipped and why, and a note to pass on.",
  input: z.object({
    items: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(30)
      .describe('The things to look up, as on the list.'),
  }),
  output: z.object({
    queued: z.array(z.object({ name: z.string(), huntId: z.string() })),
    skipped: z.array(
      z.object({
        name: z.string(),
        why: z
          .enum(LIST_SKIPS)
          .describe(
            'fresh: priced lately; running: a look-up is under way; budget: no room today.',
          ),
      }),
    ),
    note: z.string().describe('What happens next, to tell the owner.'),
  }),
  mutates: true,
})

/** For the portal's own widget. */
export const updated = defineEvent({
  topic: 'deals.updated',
  description: 'Sent when hunts, items or offers change, with the counts.',
  payload: z.object({
    items: z.int().min(0),
    watching: z.int().min(0),
    queued: z.int().min(0),
    at: z.iso.datetime(),
  }),
})

// Named events (ADR-0026): what happened, for other portals, automations and nudges. Ids, counts
// and percents only, never a product name or a price.
export const huntDone = defineEvent({
  topic: 'deals.huntDone',
  description: 'Sent when a hunt ends, with how many offers it found and the best savings percent.',
  payload: z.object({
    huntId: EventId,
    offers: z.int().min(0),
    found: z.boolean().describe('Whether an offer beats what the owner pays.'),
    savingsPct: z.number().min(0).max(100).describe('The best savings percent, 0 when none.'),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const cheaperFound = defineEvent({
  topic: 'deals.cheaperFound',
  description: 'Sent when a hunt the portal ran by itself finds a watched item cheaper.',
  payload: z.object({
    itemId: EventId,
    huntId: EventId,
    savingsPct: z.number().min(0).max(100),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const purchaseNoted = defineEvent({
  topic: 'deals.purchaseNoted',
  description: 'Sent when a purchase is noted, from a receipt, the owner or another portal.',
  payload: z.object({
    itemId: EventId,
    at: z.iso.datetime(),
  }),
  retain: false,
})
