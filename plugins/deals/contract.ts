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

/**
 * How hard a hunt looks (#1167, #1431). quick, the default: other stores and coupons (and generics
 * unless the owner wants the exact brand), then the top three finds' own pages opened to confirm
 * them. deep ("Search hard") looks everywhere and takes a few minutes: bigger packs, used listings,
 * refurbished and open-box stock, outlets, liquidation and small shops too, more searches in every
 * angle, and the top six finds' pages opened. The names are public; server/plan.ts holds what each
 * runs.
 */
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

/**
 * The state an offer is sold in (#1431): new, open box (returned or ex-display, unused or barely
 * used), refurbished (restored and checked, by the maker, the store or a third party) or used.
 * A second-hand find leads only when it beats new by its margin (server/money.ts).
 */
export const CONDITIONS = ['new', 'open_box', 'refurbished', 'used'] as const
export const Condition = z.enum(CONDITIONS)
export type Condition = z.infer<typeof Condition>

/** The price of one standard unit, for comparing packs: per 100 g, per 100 ml or each. */
export const UnitPrice = z.object({
  minor: z.number().min(0).describe('The price of one unit in minor units; may have decimals.'),
  currency: z.string().length(3),
  per: z.enum(['100g', '100ml', 'each']).describe('The unit the price is for.'),
})
export type UnitPrice = z.infer<typeof UnitPrice>

/**
 * The layers of discount an offer can carry (#1187), in the order they come off its price:
 * - sale: the store's own sale price or instant saving;
 * - store_code: a promo code or a clip coupon of the store's;
 * - subscription_first: a first subscription or autoship order;
 * - subscription_repeat: every later subscription order (Subscribe & Save);
 * - manufacturer: the maker's coupon;
 * - rebate_app: a rebate app paid back after the purchase;
 * - cashback_portal: cashback for buying through a portal;
 * - card_or_membership: a store card or a membership price.
 */
export const DISCOUNT_LAYERS = [
  'sale',
  'store_code',
  'subscription_first',
  'subscription_repeat',
  'manufacturer',
  'rebate_app',
  'cashback_portal',
  'card_or_membership',
] as const
export const DiscountLayer = z.enum(DISCOUNT_LAYERS)
export type DiscountLayer = z.infer<typeof DiscountLayer>

export const DISCOUNT_CHANNELS = ['online', 'in_store', 'both'] as const
/** checkout: off what is paid today; mailed: a coupon that arrives later; after_purchase: paid back later. */
export const DISCOUNT_WHEN = ['checkout', 'mailed', 'after_purchase'] as const

/**
 * One discount on an offer: what the hunt read (page and search text, untrusted, only ever filling
 * these fields) and what the stacking rules made of it for the owner's order (server/stack.ts, no
 * AI): `applies`, `off`, `why` and `needs`.
 */
export const Discount = z.object({
  layer: DiscountLayer,
  label: z.string().describe('What it is, in a few words, such as "35% off a first autoship".'),
  amount: Money.nullable().describe('What it takes off, when it is a fixed amount.'),
  pct: z.number().min(0).max(100).nullable().describe('What it takes off, when it is a percent.'),
  cap: Money.nullable().describe('The most it takes off.'),
  minOrder: Money.nullable().describe('The smallest order it works on.'),
  firstOrder: z.boolean().describe('Only on a first order, or a first subscription order, there.'),
  newCustomer: z.boolean().describe('Only for a new customer of the store.'),
  channel: z.enum(DISCOUNT_CHANNELS).describe('Where it works.'),
  when: z
    .enum(DISCOUNT_WHEN)
    .describe(
      'checkout: off the price paid today; mailed: a coupon that arrives later; after_purchase: a rebate or cashback paid back later.',
    ),
  expiresOn: z.iso.date().nullable().describe('The last day it works, when the hunt read one.'),
  source: z.url().nullable().describe('Where the hunt read it: a checked link, or null.'),
  applies: z
    .boolean()
    .describe("Whether it counts for the owner's order, by the store's rules and their profile."),
  off: Money.nullable().describe('What it takes off this offer when it applies; else null.'),
  why: z
    .string()
    .nullable()
    .describe(
      'Why it does not apply, such as "needs $17.00 more" or "you have ordered there before"; null when it applies.',
    ),
  needs: Money.nullable().describe(
    'How much more the order needs to reach its minimum, when that is all it misses; else null.',
  ),
})
export type Discount = z.infer<typeof Discount>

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
    .describe(
      'Its discounts in a few words (a code, what to clip or join), when it has any. `discounts` has each one.',
    ),
  size: z.string().nullable().describe('The pack size as listed, such as "24 oz" or "2 x 100".'),
  landed: Money.describe(
    'What checkout charges today: the price plus the delivery and fees that are known, less the discounts that apply at checkout.',
  ),
  landedKnown: z
    .boolean()
    .describe(
      'false when delivery or fees are unknown: `landed` then leaves them out and is no total. Say "fees unknown", never a total.',
    ),
  shortOfFree: Money.nullable().describe(
    "How far the order is under the store's free-delivery minimum; null when it clears it or none is known.",
  ),
  after: Money.nullable().describe(
    'What it costs once mailed coupons, rebates and cashback have come back; null when nothing comes back later.',
  ),
  repeat: Money.nullable().describe(
    "What the next order costs when a first-order price differs from it; null when the price doesn't change.",
  ),
  discounts: z
    .array(Discount)
    .describe('Its discounts, layer by layer: the ones that apply, and the others with why not.'),
  unitPrice: UnitPrice.nullable().describe('The landed price per unit, when the size is known.'),
  savings: Money.nullable().describe('How much less than what the owner pays now, per like unit.'),
  savingsPct: z.number().nullable().describe('The savings as a percent, 0 to 100.'),
  yearly: Money.nullable().describe(
    'What switching to it saves in a year at how often the owner buys; null without a cadence or a per-unit comparison.',
  ),
  quality: Quality,
  condition: Condition.describe(
    'new, open_box, refurbished or used: say a second-hand condition whenever you name the find.',
  ),
  why: z.string().describe('Why it is as good, and what to check before buying.'),
  confidence: z.int().min(0).max(100).describe('How sure the hunt is of the price and match.'),
  checkedAt: z.iso
    .datetime()
    .nullable()
    .describe(
      "When the store's own page confirmed the price, size and stock; null for a price from a search result.",
    ),
  signedIn: z
    .boolean()
    .describe("true for the owner's own signed-in Amazon price, read through their browser."),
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

/**
 * Buy now or wait (#1168): arithmetic on the item's stored prices (what the owner paid, Amazon's
 * daily price, earlier hunts' best finds), never a guess and never AI. With under three prices a
 * hunt has no timing.
 */
export const TIMING_VERDICTS = ['buy_now', 'fine', 'wait'] as const
export const Timing = z.object({
  verdict: z
    .enum(TIMING_VERDICTS)
    .describe(
      'buy_now: at or near its lowest in 90 days; fine: within its usual range; wait: well above it, or a sale the owner named is close.',
    ),
  fact: z
    .string()
    .describe(
      'The one fact that decides it, such as "lowest in 60 days" or "12% over what you paid".',
    ),
})
export type Timing = z.infer<typeof Timing>

/**
 * The lines of a hunt's answer (#1171), each built by code from the stored offers; only `why` is
 * the model's one sentence. The message and the body's hunt card show the same lines, in order:
 * - winner: the best find, its store, price and price per unit, and its condition when second-hand;
 * - total: its real total, or that delivery and fees are unknown;
 * - stack: its discounts in one line, with what comes back later (#1187);
 * - compare: against what the owner pays, per unit and per year;
 * - bestNew: the best new price, when the winner is second-hand (#1431);
 * - timing: buy now, fine or wait, with its fact (#1168);
 * - cart: what else the owner buys there that would clear a free-delivery minimum (#1170);
 * - checked: what the hunt checked ("prices checked 10:07 pm, coupons searched, your Amazon price read");
 * - why: the winner's own why, to the owner as "you" (the summary's first sentence when nothing won);
 * - beaten: the owner's own later find that beat it (#1169).
 * A line with nothing to say is left out, never written as "unknown".
 */
export const ANSWER_LINES = [
  'winner',
  'total',
  'stack',
  'compare',
  'bestNew',
  'timing',
  'cart',
  'checked',
  'why',
  'beaten',
] as const
export const AnswerLine = z.object({
  kind: z.enum(ANSWER_LINES),
  text: z.string().describe('The line in plain words: no link and no markdown.'),
  tone: z
    .enum(['plain', 'good', 'warn'])
    .describe('warn: an unknown fee or a reason to wait (amber); good: a saving; else plain.'),
})
export type AnswerLine = z.infer<typeof AnswerLine>

/** The cart math under a free-delivery minimum (#1170): a suggestion in words, never added by itself. */
export const CartMath = z.object({
  store: z.string(),
  short: Money.describe("How far the best find is under the store's free-delivery minimum."),
  add: z
    .array(
      z.object({
        name: z.string(),
        price: Money.describe('What the owner last paid for one.'),
        dueInDays: z.int().describe('In how many days they will likely buy it next.'),
      }),
    )
    .describe('Things the owner buys at that store, due within 14 days, that would clear it.'),
  total: Money.describe("The whole order's total with them, delivery free."),
  saves: Money.nullable().describe('The delivery the one order spares, when it is known.'),
})
export type CartMath = z.infer<typeof CartMath>

/**
 * The one thing to do about a hunt's best find (#1170), only ever on the owner's press: put an
 * Amazon find in their Amazon basket, or open the store's checked page.
 */
export const HuntAct = z.object({
  kind: z.enum(['amazon_basket', 'open']),
  label: z.string().describe('The button\'s words, such as "Add to Amazon basket".'),
  offerId: z.string().describe('The offer it acts on.'),
  url: z.url().nullable().describe("The store's checked page for `open`; null for the basket."),
})
export type HuntAct = z.infer<typeof HuntAct>

/** The owner's own find or purchase that beat a hunt (#1169). */
export const Beaten = z.object({
  store: z.string().nullable(),
  price: Money.nullable(),
  coupon: z.string().nullable().describe('The coupon or code the owner used, as they said it.'),
  at: z.iso.datetime(),
})
export type Beaten = z.infer<typeof Beaten>

/** What a hunt checked beyond its searches (#1163, #1167). */
export const HuntChecks = z.object({
  coupons: z.boolean().describe('Whether it searched for coupons, codes, rebates and cashback.'),
  pages: z.int().min(0).describe("How many finds' own pages it opened to confirm them."),
  leftOut: z
    .int()
    .min(0)
    .describe(
      'How many finds it left out as too good to be true: priced far below the rest and not confirmed on their own page.',
    ),
  amazon: z
    .enum(['read', 'unread', 'none'])
    .describe(
      "read: the owner's own signed-in Amazon page was read; unread: it could not be (Amazon is off, signed out or no browser is linked), so say Amazon wasn't read; none: nothing to read (not something they buy on Amazon, or a hunt they did not ask for).",
    ),
})
export type HuntChecks = z.infer<typeof HuntChecks>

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
  answer: z
    .array(AnswerLine)
    .describe(
      "The hunt's answer, one fact a line, worked out by code: pass these on as they are. Empty until it is done.",
    ),
  timing: Timing.nullable().describe('Buy now or wait, when the item has enough price history.'),
  cart: CartMath.nullable().describe(
    'What would clear a free-delivery minimum the best find misses.',
  ),
  act: HuntAct.nullable().describe("The one button under the hunt's answer, when there is one."),
  checks: HuntChecks,
  beatenBy: Beaten.nullable().describe("The owner's own later find that beat this hunt, if any."),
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
  quickUsd: z.number().min(0).describe("The most one quick hunt can cost, at core's price."),
  deepUsd: z.number().min(0).describe("The most one deep hunt can cost, at core's price."),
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
    "Starts a hunt for a product for less. quick, the default, searches other stores and coupons (codes, clip coupons, rebates, cashback, subscribe discounts) and, unless told not to, generic versions that hold up, then opens the top three finds' own pages to confirm price, size and stock. deep searches everywhere, takes a few minutes and costs more: bigger packs, used listings on marketplaces, refurbished and open-box stock, outlets, liquidation and small shops, four searches in every angle, and the top six finds' own pages opened; a second-hand find leads only when it clearly beats new. Use deep when the owner asks to search hard, deeper or everywhere, or for used, refurbished, open-box or outlet finds. For something the owner buys on Amazon, a hunt they ask for also reads their own signed-in Amazon price, coupon and Subscribe & Save first. It already knows what the owner pays and how often for what they buy, the stores and memberships in their shopping profile, and their earlier finds: pass what they pay now only when they say it. It only queues the hunt; the answer comes by message within a few minutes and in deals.results. Use it whenever the owner asks where something is cheapest, to find it cheaper, for a better deal, a coupon or a generic version. Say only what the chosen depth runs.",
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
      'quick for every ordinary ask: stores, coupons and the top prices confirmed. deep only when the owner asks to search hard, deeper or everywhere, or for used, refurbished, open-box or outlet finds: it searches everywhere (bigger packs, used listings, refurbished and open-box stock, outlets, liquidation and small shops), takes a few minutes and costs more.',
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
    huntId: z
      .string()
      .optional()
      .describe(
        'The hunt this watch comes from, so the hunt is linked to the item. Leave out otherwise.',
      ),
  }),
  output: z.object({ item: Item }),
  mutates: true,
})

export const bought = defineAction({
  name: 'deals.bought',
  label: 'Note a purchase',
  description:
    'Notes that the owner bought something, what it cost and where, so the portal learns what they buy, how often and what they pay, and so the next hunt for it starts from their own find. Use it when the owner says they bought or ordered something, and when they say they found it cheaper themselves ("found a coupon on Amazon and got it for $27", "got it at another store for less"). Call it straight away from their own words, with the store, the price and the coupon or code they used: never read the hunt or their orders first, and never ask for a size or anything else they did not say. Deals knows the item\'s size and finds the hunt their find beat.',
  outside: true,
  input: z.object({
    name: z.string().min(2).max(200).describe('What they bought, with brand and size when said.'),
    ...paidFields,
    quantity: z.int().min(1).max(999).default(1).describe('How many packs.'),
    day: z.iso.date().optional().describe('The day they bought it; out for today.'),
    coupon: z
      .string()
      .max(120)
      .optional()
      .describe(
        'The coupon, code or discount they used, in their words, such as "a clip coupon on Amazon". Leave out when none.',
      ),
    huntId: z
      .string()
      .optional()
      .describe(
        "The hunt their own find beat, only when its id is already in this conversation (a hunt's message or an earlier answer); never look it up. Leave out otherwise: Deals finds the hunt itself.",
      ),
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

// The owner's shopping profile (#1161, #1165, #1168, #1187): what every hunt knows about where
// they shop. Only what the owner gives, kept in the home's database; the area leaves the home only
// inside a hunt's search prompt, and logs keep counts only.

/** One store in the profile, with its delivery rules and how its finds held up. */
export const ShopStore = z.object({
  name: z.string().describe('The store or site, such as Costco or chewy.com.'),
  shops: z.boolean().describe('Whether the owner shops there. A store they do not is still kept.'),
  ordered: z
    .boolean()
    .nullable()
    .describe(
      'true: they said they have ordered there before; false: they said they never have, so a first-order or new-customer discount counts there; null: not said, and such a discount does not count.',
    ),
  freeDeliveryMin: Money.nullable().describe(
    'The order total from which delivery is free, as the owner or a store page gave it.',
  ),
  delivery: Money.nullable().describe('What delivery costs under that minimum, when known.'),
  pickup: z.boolean().describe('Whether the store has free pickup the owner can use.'),
  right: z.int().min(0).describe('Finds there the owner marked good.'),
  wrong: z.int().min(0).describe('Finds there the owner marked wrong.'),
  beaten: z.int().min(0).describe("Hunts whose best find there the owner's own find beat."),
})
export type ShopStore = z.infer<typeof ShopStore>

/** A sale the owner named (#1168): a hunt may say to wait for it. No calendar of sales is guessed. */
export const SaleWeek = z.object({
  name: z.string().describe('The sale, as the owner calls it.'),
  from: z.iso.date().describe('Its first day.'),
  to: z.iso.date().describe('Its last day.'),
})
export type SaleWeek = z.infer<typeof SaleWeek>

export const Shopping = z.object({
  stores: z.array(ShopStore).describe('The stores the owner named, the ones they use first.'),
  memberships: z
    .array(z.string())
    .describe('Memberships they hold, such as Prime, a club store card or a delivery pass.'),
  pickup: z.boolean().describe('Whether picking an order up at a store is fine.'),
  area: z
    .string()
    .nullable()
    .describe('Their city or postal area for local stores, as they gave it; null when not given.'),
  wishes: z
    .array(z.string())
    .describe('Standing wishes every hunt follows, such as "always check Amazon coupons".'),
  cashback: z.array(z.string()).describe('Cashback portals and rebate apps they use.'),
  cards: z.array(z.string()).describe('Store cards they hold.'),
  saleWeeks: z.array(SaleWeek).describe('Sales they named, with their days.'),
})
export type Shopping = z.infer<typeof Shopping>

/** The most entries a profile list takes, and the most wishes. */
export const MAX_SHOP_LIST = 20
export const MAX_WISHES = 12

const shopNames = (what: string) =>
  z.array(z.string().trim().min(1).max(80)).max(MAX_SHOP_LIST).optional().describe(what)

/** The profile's lists, for adding to and taking from: a patch, so nothing here has a default. */
const ShoppingLists = z.object({
  stores: shopNames('Stores the owner shops at, such as "Costco" or "chewy.com".'),
  ordered: shopNames(
    'Stores the owner has ordered from before, so a first-order discount no longer counts there.',
  ),
  memberships: shopNames('Memberships, such as "Prime", "a club store card", "a delivery pass".'),
  wishes: z
    .array(z.string().trim().min(3).max(160))
    .max(MAX_WISHES)
    .optional()
    .describe(
      'Standing wishes for every hunt, each one short sentence, such as "always check Amazon coupons" or "never a marketplace seller".',
    ),
  cashback: shopNames('Cashback portals and rebate apps the owner uses.'),
  cards: shopNames('Store cards the owner holds.'),
})

const mainUnit = (what: string) => z.number().min(0).max(100_000).optional().describe(what)

export const shopping = defineAction({
  name: 'deals.shopping',
  label: 'Shopping profile',
  description:
    'Reads and changes the owner\'s shopping profile, which every hunt uses: the stores they shop at and the ones they have ordered from, their memberships, whether pickup is fine, their area for local stores, their cashback portals and store cards, a store\'s free-delivery minimum, sales they name, and their standing wishes for hunts. With no input it only reads. A standing wish about deals, prices, coupons or stores ("from now on check Amazon coupons for deals", "never show me marketplace sellers", "I have a club store card") goes here, never to Silas\'s own rules: only this profile reaches a hunt. Keep only what the owner said, in their words; never ask for what they did not give.',
  input: z.object({
    add: ShoppingLists.optional().describe('What to add to the profile.'),
    remove: ShoppingLists.optional().describe(
      'What to take out of it, by the same words as it shows.',
    ),
    pickup: z.boolean().optional().describe('Whether picking an order up at a store is fine.'),
    area: z
      .string()
      .trim()
      .max(80)
      .optional()
      .describe(
        "The owner's city or postal area for local stores, as they give it. An empty string clears it.",
      ),
    store: z
      .object({
        name: z.string().trim().min(1).max(80).describe('The store, as in the profile.'),
        shops: z.boolean().optional().describe('false when the owner does not shop there.'),
        freeDeliveryMin: mainUnit(
          "The order total from which delivery is free, in the currency's main unit, such as 35. 0 clears it.",
        ),
        delivery: mainUnit(
          "What delivery costs under that minimum, in the currency's main unit. 0 clears it.",
        ),
        currency: z
          .string()
          .length(3)
          .optional()
          .describe('The ISO currency code of the amounts. Leave out for the one used last.'),
        pickup: z.boolean().optional().describe('Whether the store has free pickup they can use.'),
      })
      .optional()
      .describe("One store's delivery rules, as the owner gives them. Adds the store when new."),
    saleWeek: z
      .object({
        name: z.string().trim().min(2).max(80).describe('The sale, as the owner calls it.'),
        from: z.iso.date().describe('Its first day, YYYY-MM-DD.'),
        to: z.iso.date().describe('Its last day, YYYY-MM-DD.'),
      })
      .optional()
      .describe('A sale the owner names with its days; one of the same name is replaced.'),
    endSaleWeek: z
      .string()
      .trim()
      .max(80)
      .optional()
      .describe('The name of a sale to take out of the profile.'),
  }),
  output: z.object({
    shopping: Shopping,
    note: z.string().describe('What changed, to tell the owner; empty for a read.'),
  }),
  mutates: true,
  // With no input it only reads, so a turn that holds every change still runs it.
  reads: (input) => Object.values(input).every((v) => v === undefined),
})

export const basket = defineAction({
  name: 'deals.basket',
  label: 'Add a find to the Amazon basket',
  description:
    "Puts a hunt's Amazon find in the owner's Amazon basket, through the Amazon portal, on their own press of the hunt's button. Nothing is bought, and the basket still waits for their confirm. Only the widget calls it.",
  outside: true,
  input: z.object({ huntId: z.string().describe('The hunt whose best find is on Amazon.') }),
  output: z.object({
    added: z.boolean().describe('Whether the find went into the basket.'),
    note: z.string().describe('What happened, in plain words.'),
  }),
  mutates: true,
  tool: false,
  automatable: false,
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
