// The local-market acts (#1134, ADR-0054): after the owner's confirm, where they let Silas click
// and type on their store, the confirmed lines of a local-market store (Amazon Fresh, Whole Foods)
// go into that store's own cart in their browser. Amazon's add page can't reach that cart (#1131):
// each unit is the product's page as the store sells it (localProductUrl), a wait for the store's
// own Add to cart in the buy box, and one click on it; a second add raises the line in the cart.
// Four units an act (12 steps), store by store, at most LOCAL_UNIT_LIMIT units a confirm. Nothing
// is typed and no act reaches a checkout: LOCAL_NEVER keeps every click off the buy box's main row
// and its Buy Now, the recommendations' adds, and the carts' checkout and delivery-time controls.
// A stop ends its act with how far it got; the units it didn't reach go first into the next act,
// and a product whose page never showed the store's button isn't tried again. A sign-in, a pause,
// a refused click or a refusal ends the filling. Then the store's cart is read once (#1136) and
// compared by ASIN: a line it holds in full is sent, the rest wait for the next confirm with why.
// Logs hold counts and codes, never a name, a price or a URL.
import { isBrowserError, type ActStep, type PluginContext } from '@silas/sdk'
import { LOCAL_UNIT_LIMIT, type AmazonCart, type InCart, type Missing } from '../contract.ts'
import { currencyOf, localCartUrl, localProductUrl } from './cart.ts'
import { cartOf, keepCartPrices, readCartPage } from './carts.ts'
import { NEVER } from './checkout.ts'
import { pageGood, type ReadStop } from './reading.ts'
import type { Shop } from './shop.ts'
import type { WriteSkeleton } from './skeleton.ts'

export { LOCAL_UNIT_LIMIT }

/**
 * The store's own control, as the portal expects it. Seen on a real product page with a
 * local-market offer (2026-11, #1134): a two-row buy box whose collapsed `#almAccordionRow` holds
 * `form#groceryAxAddToCart` (posting to /cart/add-to-cart/local-market/<brand>/…, its quantity a
 * hidden 1) and this button. No act was run on a real store, and no session may look at one
 * (ADR-0079), so the rest are candidates (#1336): the store's own form by where it posts, which
 * holds whatever the button is called, then the ids public projects that fill a Fresh cart press.
 * Each was weighed against LOCAL_NEVER: `#add-to-cart-button` and `input[name="submit.add-to-cart"]`
 * are the buy box's main row, which fills the main cart, and stay out, as do a search page's
 * quick-add and `#add-to-cart-button-ubb`, whose cart isn't known. A redesign shows as a stop
 * (`control-not-found`), with the page's skeleton written for the next fix.
 */
export const LOCAL_SELECTORS = Object.freeze({
  addButton: '#add-to-cart-button-grocery',
  /** Tried in this order after `addButton`: the first that can be seen and isn't refused. */
  addOr: Object.freeze([
    'form[action*="/cart/add-to-cart/local-market/"] input[type="submit"]',
    'form[action*="/cart/add-to-cart/local-market/"] button[type="submit"]',
    '#freshAddToCartButton',
    '#add-to-fresh-cart-button',
    '#add-to-fresh-cart',
  ]),
  /** Any of the store's own add controls, or its form: what the wait waits for. */
  addAny:
    '#add-to-cart-button-grocery, form[action*="/cart/add-to-cart/local-market/"], #freshAddToCartButton, #add-to-fresh-cart-button, #add-to-fresh-cart',
  /** What Amazon shows once an add went in (candidates, as above). */
  added:
    '#sw-atc-confirmation, #NATC_SMART_WAGON_CONF_MSG_SUCCESS, .a-alert-success, [data-testid="atc-confirmation"]',
})

/** The fixed wait between one unit's page and the next (#1336): steady, never random. */
export const LOCAL_PACE_MS = 2_500

/** Units an act holds: each is three steps, and an act is at most 12 (MAX_ACT_STEPS). */
export const UNITS_PER_ACT = 4
/** The most acts one confirm runs: the limit's, and two for the units a stop cut short. */
export const MAX_LOCAL_ACTS = LOCAL_UNIT_LIMIT / UNITS_PER_ACT + 2

/**
 * What no click of a local-market act may touch, on top of the extension's own list: the main
 * checkout's never list (place-order, Buy Now, one-click, payment and address pages), the buy
 * box's main row (its add fills the main cart), the recommendations' adds, and the carts'
 * checkout and delivery-time controls. The extension refuses a click on any element inside one
 * of these or holding one, so none may match the store's own form: it posts to
 * /cart/add-to-cart/local-market/…, which `form[action*="/cart/add-to-cart/ref"]` never matches
 * while the recommendations' /cart/add-to-cart/ref=… do. At most MAX_ACT_NEVER (20).
 */
export const LOCAL_NEVER: readonly string[] = Object.freeze([
  ...NEVER,
  '#add-to-cart-button',
  'form#addToCart',
  'form[action*="/cart/add-to-cart/ref"]',
  '[name*=proceedToALMCheckout]',
  '[name*=proceedToRetailCheckout]',
  '[href*="/alm/checkout"]',
  '[value*="Checkout Fresh"]',
  '[aria-label*="Checkout Fresh"]',
  '[value*="Reserve a time"]',
  '[aria-label*="Reserve a time"]',
])

/**
 * One act's steps: each unit (an ASIN, once per item) opens its page there, waits for the store's
 * own add control and clicks it. The control may sit in a row of the buy box that is folded shut
 * (`unseen`): its form still takes the press. With `confirm` (the default) the click must be
 * followed by Amazon's own sign that the add went in, else it stops `not-confirmed`.
 */
export function localSteps(
  host: string,
  brand: string,
  units: readonly string[],
  opts: { confirm?: boolean } = {},
): ActStep[] {
  if (units.length === 0 || units.length > UNITS_PER_ACT) {
    throw new RangeError(`an act holds 1 to ${String(UNITS_PER_ACT)} units`)
  }
  return units.flatMap((asin): ActStep[] => [
    { kind: 'open', url: localProductUrl(host, asin, brand) },
    { kind: 'wait', selector: LOCAL_SELECTORS.addAny, unseen: true },
    {
      kind: 'click',
      selector: LOCAL_SELECTORS.addButton,
      or: LOCAL_SELECTORS.addOr,
      ...(opts.confirm === false ? {} : { expect: LOCAL_SELECTORS.added }),
      unseen: true,
    },
  ])
}

/** A confirm's units split into acts, in order. */
export function chunk<T>(units: readonly T[], size = UNITS_PER_ACT): T[][] {
  const out: T[][] = []
  for (let i = 0; i < units.length; i += size) out.push(units.slice(i, i + size))
  return out
}

/** A confirmed line of a local-market store. */
export interface LocalLine {
  asin: string
  name: string
  quantity: number
  store: { brand: string; name: string }
}

/** One store's lines and the units planned for them, within the confirm's limit. */
export interface StorePlan {
  store: { brand: string; name: string }
  lines: LocalLine[]
  units: string[]
}

/**
 * The confirm's units, store by store in the order first seen, each line's ASIN once per item:
 * the first LOCAL_UNIT_LIMIT of them, and how many of each product that holds.
 */
export function planUnits(
  lines: readonly LocalLine[],
  limit = LOCAL_UNIT_LIMIT,
): { stores: StorePlan[]; planned: Map<string, number> } {
  const by = new Map<string, StorePlan>()
  for (const l of lines) {
    let plan = by.get(l.store.brand)
    if (plan === undefined) {
      plan = { store: l.store, lines: [], units: [] }
      by.set(l.store.brand, plan)
    }
    plan.lines.push(l)
  }
  const planned = new Map<string, number>()
  let left = limit
  for (const plan of by.values()) {
    for (const l of plan.lines) {
      const n = Math.max(0, Math.min(l.quantity, left))
      left -= n
      planned.set(l.asin, (planned.get(l.asin) ?? 0) + n)
      for (let i = 0; i < n; i += 1) plan.units.push(l.asin)
    }
  }
  return { stores: [...by.values()], planned }
}

/** How far the local-market acts got. */
export interface Filled {
  /** The units whose click ran, by ASIN. */
  went: Map<string, number>
  /** The products whose page never showed the store's button. */
  notOnStore: Set<string>
  acts: number
  /** The acts a step stopped. */
  stopped: number
  /** What ended the filling (a sign-in, a pause, a refused click, a refusal), or null. */
  ended: ReadStop | null
}

export const noneFilled = (): Filled => ({
  went: new Map(),
  notOnStore: new Set(),
  acts: 0,
  stopped: 0,
  ended: null,
})

/**
 * The stops after which no act goes on: Amazon wants the owner, the owner paused the extension or
 * switched acting off, or the extension refused a click as a buy control.
 */
const ENDS: ReadonlySet<string> = new Set([
  'needs-sign-in',
  'paused',
  'buy-control',
  'act-not-granted',
  'host-not-allowed',
])

/**
 * One store's units, in acts of four, into `filled`. Each act opens a tab of the extension's own
 * and closes it, as it ends or stops. A unit went in once its click ran (each unit is three steps:
 * open, wait, click). A stop ends that act; a unit that stopped at its wait (the store's button
 * never showed) marks its product not on the store, and its other units are dropped; the units
 * the act didn't reach go first into the next one. Never throws for what the browser said.
 */
export async function fillStore(
  ctx: PluginContext,
  host: string,
  plan: StorePlan,
  filled: Filled,
): Promise<void> {
  let queue = [...plan.units]
  while (queue.length > 0 && filled.ended === null && filled.acts < MAX_LOCAL_ACTS) {
    const [units = [], ...later] = chunk(queue)
    queue = later.flat()
    let result: Awaited<ReturnType<typeof ctx.browser.act>>
    try {
      result = await ctx.browser.act(localSteps(host, plan.store.brand, units), {
        never: LOCAL_NEVER,
        end: 'close',
        onStop: 'close',
        pace: LOCAL_PACE_MS,
      })
    } catch (err) {
      // The call's time ran out: what went in still settles, and nothing more goes to Amazon.
      if (ctx.signal.aborted) {
        filled.ended = 'timeout'
        break
      }
      // Refused before anything opened (paused, off, the pace, an old extension).
      if (!isBrowserError(err)) throw err
      filled.ended = err.code
      break
    }
    filled.acts += 1
    const done = Math.min(units.length, Math.floor(result.ran / 3))
    for (const asin of units.slice(0, done)) {
      filled.went.set(asin, (filled.went.get(asin) ?? 0) + 1)
    }
    if (result.stop === null) continue
    filled.stopped += 1
    if (ENDS.has(result.stop)) {
      filled.ended = result.stop
      break
    }
    const at = units[done]
    if (at !== undefined && result.stop === 'control-not-found' && result.ran % 3 === 1) {
      filled.notOnStore.add(at)
    }
    queue = [...units.slice(done + 1), ...queue].filter((a) => !filled.notOnStore.has(a))
  }
}

/** How one store's lines stand after its cart was read back (#1136). */
export interface Compared {
  missing: Missing[]
  /** The products its cart holds in full: sent. */
  sent: string[]
  /** The products its cart holds fewer of, with how many are still to go in. */
  fewer: Map<string, number>
}

/**
 * One store's confirmed lines against its cart as read after the acts (null when it wasn't read:
 * `failed` when a read was tried), by ASIN: in full is sent; fewer, out of stock, absent (not on
 * the store when its page had no button), past the confirm's limit, or not known when the cart
 * couldn't be read. Something in the cart before the confirm counts as the owner's: a line the
 * cart holds in full is sent, whoever put it there.
 */
export function compareCart(
  lines: readonly LocalLine[],
  planned: ReadonlyMap<string, number>,
  filled: Filled,
  cart: AmazonCart | null,
  failed: boolean,
): Compared {
  const rows = new Map((cart?.lines ?? []).map((l) => [l.asin, l]))
  const out: Compared = { missing: [], sent: [], fewer: new Map() }
  for (const l of lines) {
    const miss = (why: Missing['why'], inCart?: number) =>
      out.missing.push({
        asin: l.asin,
        name: l.name,
        why,
        ...(inCart === undefined ? {} : { inCart }),
      })
    const row = rows.get(l.asin)
    const off = filled.notOnStore.has(l.asin)
    if ((planned.get(l.asin) ?? 0) === 0) miss('over-limit')
    else if (cart === null) {
      miss(off ? 'not-on-store' : failed || filled.went.has(l.asin) ? 'not-read' : 'not-added')
      // Not read: what the acts pressed counts, so only the rest waits and nothing is doubled.
      const went = filled.went.get(l.asin) ?? 0
      if (went >= l.quantity) out.sent.push(l.asin)
      else if (went > 0) out.fewer.set(l.asin, l.quantity - went)
    } else if (row === undefined) miss(off ? 'not-on-store' : 'not-added')
    else if (!row.inStock) miss('out-of-stock', row.quantity)
    else if (row.quantity >= l.quantity) out.sent.push(l.asin)
    else {
      miss('fewer', row.quantity)
      out.fewer.set(l.asin, l.quantity - row.quantity)
    }
  }
  return out
}

/** A read cart as the confirm quotes it: what it holds now, at Amazon's price. */
const inCartOf = (c: AmazonCart & { store: LocalLine['store'] }): InCart => ({
  store: c.store,
  lines: c.lines.map((l) => ({ asin: l.asin, name: l.name, quantity: l.quantity, price: l.price })),
  subtotal: c.subtotal,
  link: c.link,
})

/** Read stops after which nothing more goes to Amazon in this confirm. */
const READ_ENDS: ReadonlySet<ReadStop> = new Set(['sign-in', 'paused', 'away', 'not-linked'])

/**
 * Ends of the filling after which its store's cart isn't read either: Amazon wants the owner, the
 * extension is paused, or the owner switched acting or the site off. After any other end (a
 * refused click, the browser's own timeout, the pace) the cart is still read once.
 */
const NO_READ: ReadonlySet<ReadStop> = new Set([
  'needs-sign-in',
  'paused',
  'act-not-granted',
  'host-not-allowed',
])

/** What the confirm's local-market part did: the acts, the carts read and what isn't in them. */
export interface LocalOutcome {
  filled: Filled
  inCart: InCart[]
  missing: Missing[]
}

/**
 * The confirm's local-market lines into their stores' carts, one store after another: its acts,
 * then one read of its cart (readCartPage, drawn when the fetch doesn't read and the owner turned
 * that on), compared by ASIN; `settle` then writes that store's lines at once, so a confirm cut
 * short keeps what the stores before it settled. A store whose filling ended on a sign-in, a pause
 * or the owner's switch, or with the call's time run out, isn't read, nor one never reached: its
 * lines count the units the acts pressed. Today's prices of things bought that a cart showed are
 * kept. Logs counts and the code that ended it.
 */
export async function fillLocal(
  ctx: PluginContext,
  shop: Shop,
  lines: readonly LocalLine[],
  opts: {
    drawn: boolean
    writeSkeleton: WriteSkeleton
    settle: (done: Compared) => Promise<void>
  },
): Promise<LocalOutcome> {
  const { stores, planned } = planUnits(lines)
  const currency = currencyOf(shop.host)
  const filled = noneFilled()
  const out: LocalOutcome = { filled, inCart: [], missing: [] }
  let read = 0
  for (const plan of stores) {
    const before = filled.acts
    if (filled.ended === null) await fillStore(ctx, shop.host, plan, filled)
    let cart: AmazonCart | null = null
    let failed = false
    const readable = filled.ended === null || !NO_READ.has(filled.ended)
    if (filled.acts > before && readable && !ctx.signal.aborted) {
      const target = { store: plan.store, url: localCartUrl(shop.host, plan.store.brand) }
      const got = await readCartPage(ctx, target.url, {
        currency,
        drawn: opts.drawn,
        writeSkeleton: opts.writeSkeleton,
      })
      if ('stop' in got) {
        failed = true
        if (READ_ENDS.has(got.stop)) filled.ended = got.stop
      } else if (got.read.kind === 'unknown') {
        failed = true
      } else {
        cart = cartOf(target, got.read, currency)
        out.inCart.push(inCartOf({ ...cart, store: plan.store }))
        read += 1
        await pageGood(ctx)
        await keepCartPrices(ctx, shop, [cart], currency)
      }
    }
    const done = compareCart(plan.lines, planned, filled, cart, failed)
    out.missing.push(...done.missing)
    await opts.settle(done)
  }
  ctx.log.info(
    {
      acts: filled.acts,
      units: [...filled.went.values()].reduce((n, u) => n + u, 0),
      stopped: filled.stopped,
      ended: filled.ended,
      read,
      missing: out.missing.length,
    },
    'local carts filled',
  )
  return out
}
