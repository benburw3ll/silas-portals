// The cart acts (#1134, ADR-0054, ADR-0079): after the owner's confirm, where they let Silas click
// and type on their store, the confirmed lines go into their carts in the owner's browser: a
// local-market store's (Amazon Fresh, Whole Foods) into that store's own cart, which Amazon's add
// page can't reach (#1131), and with nobody at the PC the main store's into the main cart (#1332).
// Each unit is the product's page as its store sells it, a wait for that store's own Add to cart
// in the buy box, and one click on it; a second add raises the line in the cart. Four units an act
// (12 steps), store by store (the local-market stores first, so Amazon Fresh comes first under the
// shared limit), at most LOCAL_UNIT_LIMIT units a fill, at a steady pace. Nothing is typed and no
// act reaches a checkout: LOCAL_NEVER and MAIN_NEVER keep every click off Buy Now, one-click, the
// other row of the buy box, the recommendations' adds and the carts' checkout and delivery-time
// controls. A stop ends its act with how far it got; the units it didn't reach go first into the
// next act, and a product whose page never showed its store's button isn't tried again. A sign-in,
// a pause, a refused click or a refusal ends the filling. Then each store's cart is read once
// (#1136) and compared by ASIN: a line it holds in full is sent, the rest wait with why.
// Logs hold counts and codes, never a name, a price or a URL.
import { isBrowserError, type ActStep, type PluginContext } from '@silas/sdk'
import { LOCAL_UNIT_LIMIT, type AmazonCart, type InCart, type Missing } from '../contract.ts'
import { currencyOf, localCartUrl, localProductUrl, mainCartUrl, productUrl } from './cart.ts'
import { cartOf, keepCartPrices, readCartPage } from './carts.ts'
import { NEVER } from './checkout.ts'
import { pageKind, wantsOwner } from './pages.ts'
import { pageGood, type ReadStop } from './reading.ts'
import type { Shop } from './shop.ts'
import { keepSkeleton, type SkeletonKind, type WriteSkeleton } from './skeleton.ts'
import { learnUnconfirmed, unconfirmedFor, type StoreKind } from './state.ts'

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
  /**
   * What Amazon shows once an add went in (candidates, as above). The owner's first real fill
   * (#1340) showed none of them on the Fresh page: a store kind that shows none twice in a fill is
   * remembered (state.ts, `unconfirmed`) and later fills send no `expect` for it. The way back: a
   * real confirmation, once a `product-not-confirmed-local` skeleton shows it, replaces this list,
   * and the changed list is tried again once, since the flag holds the list it was learned with.
   */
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

/**
 * The main store's own control, for a fill with nobody at the PC (#1332): the buy box's main row,
 * `#add-to-cart-button` in `form#addToCart`, which fills the main cart. Its name is the fallback.
 * No act was run on a real store (ADR-0079): the confirmation is the same candidates as the
 * local-market add's, and Amazon's side sheet. A redesign shows as a stop, never a guess.
 */
export const MAIN_SELECTORS = Object.freeze({
  addButton: '#add-to-cart-button',
  addOr: Object.freeze(['input[name="submit.add-to-cart"]']),
  addAny: '#add-to-cart-button, input[name="submit.add-to-cart"]',
  added: `${LOCAL_SELECTORS.added}, #attachDisplayAddBaseAlert, #attach-added-to-cart-message`,
})

/**
 * What no click of a main-store fill may touch, on top of the extension's own list: the main
 * checkout's never list (place-order, Buy Now, one-click, payment and address pages), the buy
 * box's local-market row and its candidates (its add fills another cart), the recommendations'
 * adds, and the carts' checkout controls. `#add-to-cart-button` is the control here, so it isn't
 * in the list, and neither is a form by where it posts: the main row's own form may post to
 * /cart/add-to-cart/ref=…, as the recommendations' do. At most MAX_ACT_NEVER (20).
 */
export const MAIN_NEVER: readonly string[] = Object.freeze([
  ...NEVER,
  '#add-to-cart-button-grocery',
  'form#groceryAxAddToCart',
  'form[action*="/cart/add-to-cart/local-market/"]',
  '#freshAddToCartButton',
  '#add-to-fresh-cart-button',
  '#add-to-fresh-cart',
  '[name="submit.addToCart"]',
  '[name*=proceedToALMCheckout]',
  '[name*=proceedToRetailCheckout]',
  '[href*="/alm/checkout"]',
])

/**
 * One act's steps for the main store (#1332), as localSteps() for a local-market store: each unit
 * opens the product's own page, waits for the main row's add control (a folded row's too) and
 * clicks it, with Amazon's sign that it went in unless `confirm` is false.
 */
export function mainSteps(
  host: string,
  units: readonly string[],
  opts: { confirm?: boolean } = {},
): ActStep[] {
  if (units.length === 0 || units.length > UNITS_PER_ACT) {
    throw new RangeError(`an act holds 1 to ${String(UNITS_PER_ACT)} units`)
  }
  return units.flatMap((asin): ActStep[] => [
    { kind: 'open', url: productUrl(host, asin) },
    { kind: 'wait', selector: MAIN_SELECTORS.addAny, unseen: true },
    {
      kind: 'click',
      selector: MAIN_SELECTORS.addButton,
      or: MAIN_SELECTORS.addOr,
      ...(opts.confirm === false ? {} : { expect: MAIN_SELECTORS.added }),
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

/** A store a fill puts lines in: a local-market one, or null for the main store. */
export type FillStore = { brand: string; name: string } | null

/** A confirmed line and the cart it goes in. */
export interface CartLine {
  asin: string
  name: string
  quantity: number
  store: FillStore
}

/** A confirmed line of a local-market store. */
export type LocalLine = CartLine & { store: { brand: string; name: string } }

/** One store's lines and the units planned for them, within the fill's limit. */
export interface StorePlan {
  store: FillStore
  lines: CartLine[]
  units: string[]
}

/**
 * A fill's lines by store, in the order they go in: the local-market stores as first seen, then
 * the main store. Each plan's units are filled in at its turn, once its cart was read (#1331).
 */
export function storePlans(lines: readonly CartLine[]): StorePlan[] {
  const by = new Map<string, StorePlan>()
  for (const l of [
    ...lines.filter((x) => x.store !== null),
    ...lines.filter((x) => x.store === null),
  ]) {
    const key = l.store?.brand ?? ''
    let plan = by.get(key)
    if (plan === undefined) {
      plan = { store: l.store, lines: [], units: [] }
      by.set(key, plan)
    }
    plan.lines.push(l)
  }
  return [...by.values()]
}

/**
 * One store's units, each line's ASIN once per item its cart doesn't hold yet (`held`, what the
 * cart showed before the adds), within what is `left` of the fill's LOCAL_UNIT_LIMIT. Writes how
 * many of each product that holds into `planned` and answers how many are left.
 */
export function planStore(
  plan: StorePlan,
  held: ReadonlyMap<string, number>,
  planned: Map<string, number>,
  left: number,
): number {
  for (const l of plan.lines) {
    const n = Math.max(0, Math.min(l.quantity - (held.get(l.asin) ?? 0), left))
    left -= n
    planned.set(l.asin, (planned.get(l.asin) ?? 0) + n)
    for (let i = 0; i < n; i += 1) plan.units.push(l.asin)
  }
  return left
}

/**
 * The fill's units, store by store (the local-market stores in the order first seen, then the
 * main store), each line's ASIN once per item: the first LOCAL_UNIT_LIMIT of them across every
 * store, and how many of each product that holds. As a fill plans them when no cart was read.
 */
export function planUnits(
  lines: readonly CartLine[],
  limit = LOCAL_UNIT_LIMIT,
): { stores: StorePlan[]; planned: Map<string, number> } {
  const stores = storePlans(lines)
  const planned = new Map<string, number>()
  let left = limit
  for (const plan of stores) left = planStore(plan, new Map(), planned, left)
  return { stores, planned }
}

/** How far the acts got. */
export interface Filled {
  /** The units whose click ran, by ASIN. */
  went: Map<string, number>
  /** The products whose page never showed their store's button. */
  notOnStore: Set<string>
  acts: number
  /** The acts a step stopped. */
  stopped: number
  /**
   * The clicks Amazon's page didn't confirm, by store kind (#1336, #1340): from
   * NOT_CONFIRMED_MOST on, that kind's acts ask for none. A kind remembered to show none starts
   * there.
   */
  unconfirmed: Record<StoreKind, number>
  /** The skeletons this fill wrote: one per stop code and store kind (#1340). */
  skeletons: Set<SkeletonKind>
  /**
   * The store kinds whose page after an unconfirmed press is still to be kept, with the product
   * that stopped: the next act for that kind with no `expect` reads it at its end.
   */
  afterPress: Map<StoreKind, string>
  /** What ended the filling (a sign-in, a pause, a refused click, a refusal), or null. */
  ended: ReadStop | null
}

export const noneFilled = (): Filled => ({
  went: new Map(),
  notOnStore: new Set(),
  acts: 0,
  stopped: 0,
  unconfirmed: { local: 0, main: 0 },
  skeletons: new Set(),
  afterPress: new Map(),
  ended: null,
})

/** A store's kind: a local-market one (Amazon Fresh, Whole Foods), or the main store. */
export const kindOf = (store: FillStore): StoreKind => (store === null ? 'main' : 'local')

/** The confirmation a store kind's click expects. */
const addedOf = (kind: StoreKind): string =>
  kind === 'main' ? MAIN_SELECTORS.added : LOCAL_SELECTORS.added

/**
 * A fill's starting point (#1340): no act yet, and each store kind whose page is remembered to
 * show no confirmation for today's list already past asking for one.
 */
export async function fillStart(ctx: PluginContext): Promise<Filled> {
  const filled = noneFilled()
  for (const kind of ['local', 'main'] as const) {
    if (await unconfirmedFor(ctx, kind, addedOf(kind))) {
      filled.unconfirmed[kind] = NOT_CONFIRMED_MOST
    }
  }
  return filled
}

/**
 * How many clicks of one fill may go unconfirmed before the rest stop asking for Amazon's sign
 * (#1336): the page's confirmation may simply look other than the portal expects, and the cart's
 * read-back decides what went in.
 */
export const NOT_CONFIRMED_MOST = 2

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

/** What a fill's acts are given besides the store's plan. */
export interface FillOptions {
  drawn: boolean
  writeSkeleton: WriteSkeleton
}

/** A unit's own product page, as its store sells it. */
const productOf = (host: string, store: FillStore, asin: string): string =>
  store === null ? productUrl(host, asin) : localProductUrl(host, asin, store.brand)

/**
 * A stopped product's page read once more (drawn where the owner turned that on, else fetched)
 * and its skeleton written as `kind`, as the reads do, so the next fix has the real shape (#1336,
 * #1340). For a missing control it is the page as it is. For a missing confirmation it is the
 * page after the press only where the add still shows there (a quantity widget that now says
 * how many): the act's own read of that page is better, and is tried first (fillStore). Once a
 * fill for each kind; never a sign-in's page.
 */
async function stoppedSkeleton(
  ctx: PluginContext,
  url: string,
  kind: SkeletonKind,
  opts: FillOptions,
  filled: Filled,
): Promise<void> {
  if (filled.skeletons.has(kind)) return
  filled.skeletons.add(kind)
  try {
    const page = opts.drawn
      ? await ctx.browser.getDrawn(url, { signal: ctx.signal })
      : await ctx.browser.get(url, { signal: ctx.signal })
    if (wantsOwner(pageKind(page.html, page.url))) return
    await keepSkeleton(ctx, opts.writeSkeleton, kind, page.html)
  } catch (err) {
    if (!isBrowserError(err)) throw err
    ctx.log.info({ code: err.code, kind }, 'stopped page not read')
  }
}

/**
 * The page after an unconfirmed press, for each store kind whose own act didn't read it: the
 * stopped product's page read once more (stoppedSkeleton), at the fill's end.
 */
export async function afterPressSkeletons(
  ctx: PluginContext,
  opts: FillOptions,
  filled: Filled,
): Promise<void> {
  for (const [kind, url] of filled.afterPress) {
    if (ctx.signal.aborted) break
    await stoppedSkeleton(ctx, url, `product-not-confirmed-${kind}`, opts, filled)
  }
  filled.afterPress.clear()
}

/**
 * One store's units, in acts of four, into `filled`. Each act opens a tab of the extension's own
 * and closes it, as it ends or stops. A unit went in once its click ran (each unit is three steps:
 * open, wait, click). A stop ends that act; a unit that stopped at its wait (the store's button
 * never showed) marks its product not on the store, and its other units are dropped; the units
 * the act didn't reach go first into the next one. A click that stopped `not-confirmed` was
 * pressed: it counts, and the units after it go on; after NOT_CONFIRMED_MOST of those for a store
 * kind, the rest of the fill, and every later fill while the list is the same, asks that kind for
 * no confirmation (#1336, #1340). Never throws for what the browser said.
 */
export async function fillStore(
  ctx: PluginContext,
  host: string,
  plan: StorePlan,
  filled: Filled,
  opts: FillOptions,
): Promise<void> {
  const store = plan.store
  const kind = kindOf(store)
  let queue = [...plan.units]
  while (queue.length > 0 && filled.ended === null && filled.acts < MAX_LOCAL_ACTS) {
    const confirm = filled.unconfirmed[kind] < NOT_CONFIRMED_MOST
    // The page an unconfirmed press left is lost when its act stops. An act with no `expect` runs
    // to its end, so the first one after it ends with a read of its last press's page: three
    // units and the read, 10 of the 12 steps (#1340).
    const reading = !confirm && filled.afterPress.has(kind)
    const [units = [], ...later] = chunk(queue, reading ? UNITS_PER_ACT - 1 : UNITS_PER_ACT)
    queue = later.flat()
    const adds =
      store === null
        ? mainSteps(host, units, { confirm })
        : localSteps(host, store.brand, units, { confirm })
    const steps: ActStep[] = reading ? [...adds, { kind: 'read' }] : adds
    let result: Awaited<ReturnType<typeof ctx.browser.act>>
    try {
      result = await ctx.browser.act(steps, {
        never: store === null ? MAIN_NEVER : LOCAL_NEVER,
        end: 'close',
        onStop: 'close',
        pace: LOCAL_PACE_MS,
        signal: ctx.signal,
      })
    } catch (err) {
      // The fill's time ran out: what went in still settles, and nothing more goes to Amazon.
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
    if (reading && result.stop === null && result.page !== null) {
      // The page after this act's last press, with no confirmation asked: the one that matters.
      const named: SkeletonKind = `product-not-confirmed-${kind}`
      filled.skeletons.add(named)
      filled.afterPress.delete(kind)
      await keepSkeleton(ctx, opts.writeSkeleton, named, result.page.html)
    }
    const done = Math.min(units.length, Math.floor(result.ran / 3))
    // A click Amazon didn't confirm still went: its unit counts, and the next one goes on.
    const pressed = result.stop === 'not-confirmed' && result.ran % 3 === 2 ? 1 : 0
    for (const asin of units.slice(0, done + pressed)) {
      filled.went.set(asin, (filled.went.get(asin) ?? 0) + 1)
    }
    if (result.stop === null) continue
    filled.stopped += 1
    if (ENDS.has(result.stop)) {
      filled.ended = result.stop
      break
    }
    const at = units[Math.min(done, units.length - 1)]
    if (result.stop === 'not-confirmed') {
      filled.unconfirmed[kind] += 1
      // Twice in one fill: this kind's page shows none of today's list, so later fills ask none.
      if (filled.unconfirmed[kind] === NOT_CONFIRMED_MOST) {
        await learnUnconfirmed(ctx, kind, addedOf(kind))
      }
      const named: SkeletonKind = `product-not-confirmed-${kind}`
      if (at !== undefined && !filled.skeletons.has(named) && !filled.afterPress.has(kind)) {
        filled.afterPress.set(kind, productOf(host, store, at))
      }
    }
    if (at !== undefined && result.stop === 'control-not-found' && result.ran % 3 === 1) {
      filled.notOnStore.add(at)
    }
    if (at !== undefined && result.stop === 'control-not-found') {
      await stoppedSkeleton(
        ctx,
        productOf(host, store, at),
        `product-missing-${kind}`,
        opts,
        filled,
      )
    }
    const next = result.stop === 'not-confirmed' && pressed === 0 ? done : done + 1
    queue = [...units.slice(next), ...queue].filter((a) => !filled.notOnStore.has(a))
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
 * the store when its page had no button), past the fill's limit, or not known when the cart
 * couldn't be read. Something in the cart before the confirm counts as the owner's: a line the
 * cart holds in full is sent, whoever put it there. `held` is what the cart showed before the
 * adds (#1331): with the cart not read afterwards, it counts with the presses.
 */
export function compareCart(
  lines: readonly CartLine[],
  planned: ReadonlyMap<string, number>,
  filled: Filled,
  cart: AmazonCart | null,
  failed: boolean,
  held: ReadonlyMap<string, number> = new Map(),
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
    const had = held.get(l.asin) ?? 0
    if (had < l.quantity && (planned.get(l.asin) ?? 0) === 0) miss('over-limit')
    else if (cart === null) {
      // Not read: what was there and what the acts pressed count, so nothing is doubled.
      const count = had + (filled.went.get(l.asin) ?? 0)
      if (count < l.quantity || failed || filled.went.has(l.asin)) {
        miss(off ? 'not-on-store' : failed || filled.went.has(l.asin) ? 'not-read' : 'not-added')
      }
      if (count >= l.quantity) out.sent.push(l.asin)
      else if (count > 0) out.fewer.set(l.asin, l.quantity - count)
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

/** A cart a fill read back: what it holds now at Amazon's price; `store` null for the main one. */
export type FilledCart = Omit<InCart, 'store'> & { store: FillStore }

/** A read cart as a fill quotes it. */
const filledOf = (c: AmazonCart & { store: FillStore }): FilledCart => ({
  store: c.store,
  lines: c.lines.map((l) => ({ asin: l.asin, name: l.name, quantity: l.quantity, price: l.price })),
  subtotal: c.subtotal,
  link: c.link,
})

/** Only the local-market carts: what the confirm's own answer quotes (`inCart`). */
export const localInCart = (carts: readonly FilledCart[]): InCart[] =>
  carts.flatMap((c) => (c.store === null ? [] : [{ ...c, store: c.store }]))

/** Read stops after which nothing more goes to Amazon in this fill. */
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

/** What a fill did: the acts, the carts read and what isn't in them. */
export interface CartsOutcome {
  filled: Filled
  carts: FilledCart[]
  missing: Missing[]
}

/** A store's own cart page: a local-market one's, or the main cart. */
const cartPageOf = (host: string, store: FillStore): string =>
  store === null ? mainCartUrl(host) : localCartUrl(host, store.brand)

/**
 * A fill's lines into their stores' carts, one store after another. First one read of the
 * store's cart (#1331), so only what it doesn't hold yet goes in: a line it holds in full gets no
 * press and is sent, one it holds 2 of 3 of gets one. A read that ends the fill (a sign-in, the
 * extension paused, the browser gone) ends it there; one that only couldn't read the cart goes on
 * as if it were empty. Then its acts, then one read of its cart again (readCartPage, drawn when
 * the fetch doesn't read and the owner turned that on), compared by ASIN; `settle` then writes
 * that store's lines at once, so a fill cut short keeps what the stores before it settled. A store
 * whose filling ended on a sign-in, a pause or the owner's switch, or with the fill's time run
 * out, isn't read again, nor one never reached: its lines count what was there and the units the
 * acts pressed. Today's prices of things bought that a cart showed are kept. Logs counts and the
 * code that ended it.
 */
export async function fillCarts(
  ctx: PluginContext,
  shop: Shop,
  lines: readonly CartLine[],
  opts: FillOptions & { settle: (done: Compared) => Promise<void> },
): Promise<CartsOutcome> {
  const stores = storePlans(lines)
  const planned = new Map<string, number>()
  let left = LOCAL_UNIT_LIMIT
  const currency = currencyOf(shop.host)
  const filled = await fillStart(ctx)
  const out: CartsOutcome = { filled, carts: [], missing: [] }
  let read = 0
  /** One read of a store's cart: the cart, null when it couldn't be read, or the end it met. */
  const readCart = async (store: FillStore): Promise<AmazonCart | null | ReadStop> => {
    const target = { store, url: cartPageOf(shop.host, store) }
    const got = await readCartPage(ctx, target.url, {
      currency,
      drawn: opts.drawn,
      writeSkeleton: opts.writeSkeleton,
    })
    if ('stop' in got) return READ_ENDS.has(got.stop) ? got.stop : null
    if (got.read.kind === 'unknown') return null
    const cart = cartOf(target, got.read, currency)
    read += 1
    await pageGood(ctx)
    await keepCartPrices(ctx, shop, [cart], currency)
    return cart
  }
  for (const plan of stores) {
    // What the cart holds before any press: only the rest goes in.
    let first: AmazonCart | null = null
    if (filled.ended === null && !ctx.signal.aborted) {
      const got = await readCart(plan.store)
      if (typeof got === 'string') filled.ended = got
      else first = got
    }
    const held = new Map((first?.lines ?? []).map((l) => [l.asin, l.quantity]))
    left = planStore(plan, held, planned, left)
    const before = filled.acts
    if (filled.ended === null && plan.units.length > 0) {
      await fillStore(ctx, shop.host, plan, filled, opts)
    }
    let cart: AmazonCart | null = null
    let failed = false
    const readable = filled.ended === null || !NO_READ.has(filled.ended)
    if (filled.acts > before && readable && !ctx.signal.aborted) {
      const got = await readCart(plan.store)
      if (typeof got === 'string') {
        failed = true
        filled.ended = got
      } else if (got === null) failed = true
      else cart = got
    } else if (filled.acts === before) {
      // Nothing was pressed here: the cart as first read is the cart as it is.
      cart = first
    }
    if (cart !== null) out.carts.push(filledOf({ ...cart, store: plan.store }))
    const done = compareCart(plan.lines, planned, filled, cart, failed, held)
    out.missing.push(...done.missing)
    await opts.settle(done)
  }
  await afterPressSkeletons(ctx, opts, filled)
  ctx.log.info(
    {
      acts: filled.acts,
      units: [...filled.went.values()].reduce((n, u) => n + u, 0),
      stopped: filled.stopped,
      ended: filled.ended,
      read,
      missing: out.missing.length,
    },
    'carts filled',
  )
  return out
}
