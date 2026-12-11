// Stacking an offer's discounts (#1187): which of what a hunt read come off for the owner's order,
// by the store's rules and their profile, and what the order costs today, after money comes back
// later, and on the next order. Pure: no ctx, no AI. Page and search text only ever filled the
// discounts' fields; nothing here is clipped, joined or bought.
import { DISCOUNT_LAYERS, type Discount, type DiscountLayer, type Money } from '../contract.ts'
import { storeKey } from './links.ts'
import { formatMoney } from './money.ts'

/** A discount as a hunt read it, before the stacking rules decided it. */
export type DiscountRead = Omit<Discount, 'applies' | 'off' | 'why' | 'needs'>

/** How a store lets its discounts combine. */
export interface StackRule {
  /** Its own discounts that come off together; any other of its own combines with none. */
  together: readonly DiscountLayer[]
  /** Whether a store code or clip coupon works on a subscription order. */
  codeOnSubscription: boolean
  /** Whether the maker's coupon and a rebate app may come on top of its own discounts. */
  makerOnTop: boolean
}

/** The store's own discounts; the rest (the maker's, rebate apps, cashback) come from others. */
const STORE_SIDE: ReadonlySet<DiscountLayer> = new Set([
  'sale',
  'store_code',
  'subscription_first',
  'subscription_repeat',
  'card_or_membership',
])
const SUBSCRIPTION: ReadonlySet<DiscountLayer> = new Set([
  'subscription_first',
  'subscription_repeat',
])

/**
 * A store whose rules aren't known: one of its own discounts (the one that saves most), plus
 * cashback. The maker's coupon and a rebate app count only when none of its own does.
 */
export const CAUTIOUS: StackRule = { together: [], codeOnSubscription: false, makerOnTop: false }

/**
 * Stores' published terms, by store key, as known when this was written; a store not here gets
 * CAUTIOUS. Only what a store says itself: a clipped coupon at Amazon works with Subscribe & Save,
 * and a Target Circle offer combines with a sale and the store card.
 */
export const STACK_RULES: Readonly<Record<string, StackRule>> = {
  amazon: {
    together: ['sale', 'store_code', 'subscription_first', 'subscription_repeat'],
    codeOnSubscription: true,
    makerOnTop: true,
  },
  target: {
    together: ['sale', 'store_code', 'card_or_membership'],
    codeOnSubscription: false,
    makerOnTop: true,
  },
}

/** What a stack knows of the owner at this store, from their shopping profile (#1161). */
export interface StackProfile {
  /** They said they never ordered there: a first-order or new-customer discount counts. */
  newHere: boolean
  /** They said they have ordered there. */
  orderedHere: boolean
  /** Today, the owner's day (YYYY-MM-DD), so an ended discount doesn't count. */
  day: string | null
}

/** The offer as the stack needs it. */
export interface StackOffer {
  store: string
  /** The pack's listed price, before any discount. */
  price: Money
  /** Delivery when known, in the price's currency; out of `today` when not. */
  shipping: Money | null
  /** The listed price already has its checkout discounts off: none comes off again. */
  priceIncludes: boolean
  discounts: readonly DiscountRead[]
}

export interface Stacked {
  /** What checkout charges: the price and known delivery, less the discounts that come off then. */
  today: Money
  /** Today's price less mailed coupons, rebates and cashback; null when nothing comes back. */
  after: Money | null
  /** The next order's price, when a first-order discount makes today's differ; else null. */
  repeat: Money | null
  /** Every discount, layer by layer, with whether it applies and why not. */
  discounts: Discount[]
}

const LAYER_WORDS: Readonly<Record<DiscountLayer, string>> = {
  sale: 'sale',
  store_code: 'store code',
  subscription_first: 'first subscription discount',
  subscription_repeat: 'subscription discount',
  manufacturer: "maker's coupon",
  rebate_app: 'rebate',
  cashback_portal: 'cashback',
  card_or_membership: 'card or membership discount',
}

const layerOrder = (l: DiscountLayer): number => DISCOUNT_LAYERS.indexOf(l)

/**
 * Why a first-order discount doesn't count where the profile hasn't said: a first order is never
 * assumed, so the owner is told what would make it count.
 */
export const NEW_HERE_HINT = 'only on a first order: say you have never ordered there'

/** What a discount takes off a price on its own, in minor units, capped, never past the price. */
const offOn = (d: DiscountRead, base: number): number => {
  const raw =
    d.amount !== null ? d.amount.minor : d.pct !== null ? Math.round((base * d.pct) / 100) : 0
  const capped = d.cap === null ? raw : Math.min(raw, d.cap.minor)
  return Math.max(0, Math.min(capped, base))
}

/** Why a discount can't count for this order, or null when it can (before combining). */
function blocked(
  d: DiscountRead,
  offer: StackOffer,
  profile: StackProfile,
  basketMinor: number,
  firstOrder: boolean,
): { why: string; needs: Money | null } | null {
  const currency = offer.price.currency
  const foreign = [d.amount, d.cap, d.minOrder].some((m) => m !== null && m.currency !== currency)
  if (foreign) return { why: 'in another currency', needs: null }
  if (d.amount === null && (d.pct === null || d.pct <= 0)) {
    return { why: 'how much it takes off is not known', needs: null }
  }
  if (d.channel === 'in_store') return { why: 'in store only', needs: null }
  if (d.expiresOn !== null && profile.day !== null && d.expiresOn < profile.day) {
    return { why: `ended ${d.expiresOn}`, needs: null }
  }
  if (!firstOrder && (d.firstOrder || d.newCustomer || d.layer === 'subscription_first')) {
    return { why: 'only on a first order', needs: null }
  }
  if ((d.firstOrder || d.newCustomer) && !profile.newHere) {
    return {
      why: profile.orderedHere ? 'you have ordered there before' : NEW_HERE_HINT,
      needs: null,
    }
  }
  if (offer.priceIncludes && d.when === 'checkout') {
    return { why: 'already in the price', needs: null }
  }
  if (d.minOrder !== null && d.minOrder.minor > basketMinor) {
    const needs = { minor: d.minOrder.minor - basketMinor, currency }
    return { why: `needs ${formatMoney(needs)} more`, needs }
  }
  return null
}

const sum = (ds: readonly DiscountRead[], base: number): number =>
  ds.reduce((s, d) => s + offOn(d, base), 0)

/** The one discount of each layer that saves most, and the others with why they lost. */
function bestPerLayer(
  ds: readonly DiscountRead[],
  base: number,
  out: Map<DiscountRead, string>,
): DiscountRead[] {
  const best = new Map<DiscountLayer, DiscountRead>()
  for (const d of ds) {
    const was = best.get(d.layer)
    if (was === undefined || offOn(d, base) > offOn(was, base)) best.set(d.layer, d)
  }
  for (const d of ds) {
    const won = best.get(d.layer)
    if (won !== undefined && won !== d) {
      out.set(d, `one ${LAYER_WORDS[d.layer]} per order: ${won.label} saves more`)
    }
  }
  return [...best.values()]
}

/**
 * Which discounts come off together, and why each other one doesn't: the store's own by its
 * rule (the combination that saves most), the others on top, one of each layer.
 */
function choose(
  eligible: readonly DiscountRead[],
  rule: StackRule,
  store: string,
  base: number,
  firstOrder: boolean,
): { chosen: DiscountRead[]; why: Map<DiscountRead, string> } {
  const why = new Map<DiscountRead, string>()
  let pool = [...eligible]
  // A first subscription order takes its first-order discount; the repeat one is for later.
  const subFirst = pool.find((d) => d.layer === 'subscription_first')
  if (firstOrder && subFirst !== undefined) {
    for (const d of pool) {
      if (d.layer === 'subscription_repeat') why.set(d, 'from the next subscription order on')
    }
    pool = pool.filter((d) => d.layer !== 'subscription_repeat')
  }
  const own = bestPerLayer(
    pool.filter((d) => STORE_SIDE.has(d.layer)),
    base,
    why,
  )
  const others = bestPerLayer(
    pool.filter((d) => !STORE_SIDE.has(d.layer)),
    base,
    why,
  )

  // The store's own: each one alone, or the ones its rule lets come off together.
  const options: DiscountRead[][] = own.map((d) => [d])
  const together = own.filter((d) => rule.together.includes(d.layer))
  if (together.length > 1) {
    const sub = together.some((d) => SUBSCRIPTION.has(d.layer))
    const code = together.some((d) => d.layer === 'store_code')
    if (rule.codeOnSubscription || !sub || !code) options.push(together)
    else {
      options.push(together.filter((d) => d.layer !== 'store_code'))
      options.push(together.filter((d) => !SUBSCRIPTION.has(d.layer)))
    }
  }
  const mine = options.reduce<DiscountRead[]>(
    (best, o) => (sum(o, base) > sum(best, base) ? o : best),
    [],
  )
  const lead = mine.reduce<DiscountRead | null>(
    (a, d) => (a === null || offOn(d, base) > offOn(a, base) ? d : a),
    null,
  )
  for (const d of own) {
    if (mine.includes(d) || lead === null) continue
    const subscribing = mine.some((m) => SUBSCRIPTION.has(m.layer))
    why.set(
      d,
      rule === CAUTIOUS
        ? `only one store discount counts where the rules aren't known: ${lead.label} saves more`
        : d.layer === 'store_code' && subscribing && !rule.codeOnSubscription
          ? `${store} takes no code on a subscription order`
          : `doesn't combine with ${lead.label} there`,
    )
  }
  const onTop = others.filter((d) => {
    if (rule.makerOnTop || mine.length === 0) return true
    if (d.layer !== 'manufacturer' && d.layer !== 'rebate_app') return true
    why.set(
      d,
      rule === CAUTIOUS
        ? "only cashback comes on top of a store discount where the rules aren't known"
        : `${store} takes no ${LAYER_WORDS[d.layer]} with its own discount`,
    )
    return false
  })
  return { chosen: [...mine, ...onTop], why }
}

/** One pass of the stack, for a first order or for the next one. */
function pass(
  offer: StackOffer,
  profile: StackProfile,
  basketMinor: number,
  firstOrder: boolean,
): { checkoutOff: number; laterOff: number; discounts: Discount[] } {
  const sorted = [...offer.discounts].sort((a, b) => layerOrder(a.layer) - layerOrder(b.layer))
  const base = offer.price.minor
  const stopped = new Map<DiscountRead, { why: string; needs: Money | null }>()
  for (const d of sorted) {
    const no = blocked(d, offer, profile, basketMinor, firstOrder)
    if (no !== null) stopped.set(d, no)
  }
  const rule = STACK_RULES[storeKey(offer.store)] ?? CAUTIOUS
  const { chosen, why } = choose(
    sorted.filter((d) => !stopped.has(d)),
    rule,
    offer.store,
    base,
    firstOrder,
  )

  // Layer by layer: a percent comes off what checkout charges after the layers before it. What
  // comes back later (mailed, paid back) is worked out on what checkout charged in the end, so a
  // store card listed after cashback still comes off first.
  let running = base
  let laterOff = 0
  const offs = new Map<DiscountRead, number>()
  for (const d of sorted) {
    if (!chosen.includes(d) || d.when !== 'checkout') continue
    const off = offOn(d, running)
    offs.set(d, off)
    running -= off
  }
  for (const d of sorted) {
    if (!chosen.includes(d) || d.when === 'checkout') continue
    const off = offOn(d, running)
    offs.set(d, off)
    laterOff += off
  }
  const currency = offer.price.currency
  const discounts = sorted.map((d): Discount => {
    const off = offs.get(d)
    const no = stopped.get(d)
    return {
      ...d,
      applies: off !== undefined,
      off: off === undefined ? null : { minor: off, currency },
      why: off !== undefined ? null : (no?.why ?? why.get(d) ?? 'does not combine here'),
      needs: no?.needs ?? null,
    }
  })
  return { checkoutOff: base - running, laterOff, discounts }
}

/**
 * The stack for one offer (#1187): which discounts come off for the owner's order, by the store's
 * rules and their profile, and the three prices. `basketMinor` is what the order's items cost
 * before discounts, for minimums: the offer's own price, or more with what else goes in the cart.
 */
export function stackOffer(offer: StackOffer, profile: StackProfile, basketMinor: number): Stacked {
  const currency = offer.price.currency
  const delivery = offer.shipping?.currency === currency ? offer.shipping.minor : 0
  const first = pass(offer, profile, basketMinor, true)
  const today = Math.max(0, offer.price.minor - first.checkoutOff + delivery)
  const money = (minor: number): Money => ({ minor: Math.max(0, minor), currency })
  // The next order: no first-order discount, and the repeat subscription discount instead.
  const firstOnly = first.discounts.some(
    (d) => d.applies && (d.firstOrder || d.newCustomer || d.layer === 'subscription_first'),
  )
  const next = firstOnly ? pass(offer, profile, basketMinor, false) : null
  const repeat = next === null ? null : Math.max(0, offer.price.minor - next.checkoutOff + delivery)
  return {
    today: money(today),
    after: first.laterOff > 0 ? money(today - first.laterOff) : null,
    repeat: repeat === null || repeat === today ? null : money(repeat),
    discounts: first.discounts,
  }
}
