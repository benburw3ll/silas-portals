// Money for hunts (finance lane): minor units, pack sizes, landed cost, unit prices, savings and
// the ranking of offers. Pure functions, no ctx, no AI. Money is whole minor units plus a
// currency (data rule 6); only unit prices, which are for comparing, carry decimals.
import type {
  Baseline,
  Condition,
  Money,
  Offer,
  OfferKind,
  Quality,
  UnitPrice,
} from '../contract.ts'
import type { OfferDraft } from './types.ts'

/** A pack size in a standard unit: grams, millilitres or a count. */
export interface Size {
  amount: number
  unit: 'g' | 'ml' | 'each'
}

const digitsCache = new Map<string, number>()

/**
 * How many minor-unit digits a currency has: 2 for USD, 0 for JPY, 2 when Intl doesn't know it.
 * The one answer for stored minor units and for the amounts the prompts write.
 */
export const minorDigits = (currency: string): number => {
  const code = currency.toUpperCase()
  const cached = digitsCache.get(code)
  if (cached !== undefined) return cached
  let digits = 2
  try {
    digits =
      new Intl.NumberFormat(undefined, { style: 'currency', currency: code }).resolvedOptions()
        .maximumFractionDigits ?? 2
  } catch {
    // An unknown code: keep the usual two.
  }
  digitsCache.set(code, digits)
  return digits
}

/** Rounds half away from zero, past float noise (1.005 * 100 is 100.49999...). */
const roundHalfAway = (x: number): number => {
  const r = Math.sign(x) * Math.round(Number(Math.abs(x).toPrecision(15)))
  return r === 0 ? 0 : r
}

/** 23.99 USD to 2399; JPY has no minor unit. */
export const toMinor = (amount: number, currency: string): number =>
  roundHalfAway(amount * 10 ** minorDigits(currency))

/** "$23.99", in the currency's own way and the machine's locale. */
export const formatMoney = (m: Money): string => {
  const digits = minorDigits(m.currency)
  const major = m.minor / 10 ** digits
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: m.currency }).format(
      major,
    )
  } catch {
    return `${major.toFixed(digits)} ${m.currency}`
  }
}

// Pack sizes. Measures turn into grams or millilitres; counts stay counts.
const MEASURES: Readonly<Record<string, { unit: 'g' | 'ml'; factor: number }>> = {
  oz: { unit: 'g', factor: 28.349523125 },
  lb: { unit: 'g', factor: 453.59237 },
  lbs: { unit: 'g', factor: 453.59237 },
  mg: { unit: 'g', factor: 0.001 },
  g: { unit: 'g', factor: 1 },
  kg: { unit: 'g', factor: 1000 },
  floz: { unit: 'ml', factor: 29.5735295625 },
  ml: { unit: 'ml', factor: 1 },
  cl: { unit: 'ml', factor: 10 },
  l: { unit: 'ml', factor: 1000 },
  gal: { unit: 'ml', factor: 3785.411784 },
  qt: { unit: 'ml', factor: 946.352946 },
  pt: { unit: 'ml', factor: 473.176473 },
}
/** Counts of packs inside a pack: with a measure they multiply it ("12 pk 12 fl oz"). */
const PACKS = new Set(['pack', 'packs', 'pk', 'pks', 'case', 'cases'])
/** Counts of things: the unit when there is no measure, a multiplier when there is. */
const COUNTS = new Set([
  'count',
  'ct',
  'each',
  'ea',
  'pc',
  'pcs',
  'piece',
  'pieces',
  'roll',
  'rolls',
  'sheet',
  'sheets',
  'pod',
  'pods',
  'tablet',
  'tablets',
  'tabs',
  'capsule',
  'capsules',
  'caps',
  'softgels',
  'bags',
  'cans',
  'bottles',
])

const SPELLINGS: readonly (readonly [RegExp, string])[] = [
  [/\bfl\.?\s*oz\.?|\bfluid\s+ounces?\b|\bfl\.?\s*ounces?\b/g, ' floz '],
  [/\bounces?\b/g, 'oz'],
  [/\bpounds?\b/g, 'lb'],
  [/\bkilo(?:gram)?s?\b/g, 'kg'],
  [/\bgrams?\b/g, 'g'],
  [/\bmillilit(?:er|re)s?\b/g, 'ml'],
  [/\blit(?:er|re)s?\b/g, 'l'],
  [/\bgallons?\b/g, 'gal'],
  [/\bquarts?\b/g, 'qt'],
  [/\bpints?\b/g, 'pt'],
  [/[×*]/g, ' x '],
  [/(\d),(\d{3})\b/g, '$1$2'], // 1,000 count
  [/(\d),(\d{1,2})\b/g, '$1.$2'], // 1,5 l
]

const UNIT_WORDS = [...Object.keys(MEASURES), ...PACKS, ...COUNTS]
  .sort((a, b) => b.length - a.length)
  .join('|')
const QUANTITY = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*-?\\s*(${UNIT_WORDS})\\b\\.?`, 'g')

/** "24 oz", "2 lb", "6 x 500 ml", "100 count", "2-pack" to a standard size, or null. */
export const parseSize = (text: string | null): Size | null => {
  if (text === null) return null
  let s = ` ${text.toLowerCase()} `
  for (const [re, to] of SPELLINGS) s = s.replace(re, to)

  let packs = 1
  const multiply = (n: string): string => {
    packs *= Number(n)
    return ' '
  }
  // "pack of 24 x 330 ml": the pack's count, before the "N x" rule takes 24 and leaves "pack of
  // 330" a count with the measure's unit lost.
  s = s.replace(/\b(?:pack|case|set|box)\s+of\s+(\d+)\s*x\s*(?=\d)/g, (_m, n: string) =>
    multiply(n),
  )
  // "6 x 500 ml", "2 x 100": the number before x is how many.
  s = s.replace(/(\d+(?:\.\d+)?)\s*x\s*(?=\d)/g, (_m, n: string) => multiply(n))
  // "pack of 6", "case of 12".
  s = s.replace(/\b(?:pack|case|set|box)\s+of\s+(\d+)\b/g, (_m, n: string) => multiply(n))
  // "500 ml x 6".
  s = s.replace(/\bx\s*(\d+)\b/g, (_m, n: string) => multiply(n))

  let measure: Size | null = null
  let count: number | null = null
  let packed = 1
  let rest = s
  for (const m of s.matchAll(QUANTITY)) {
    const n = Number(m[1])
    const unit = m[2] ?? ''
    rest = rest.replace(m[0], ' ')
    const per = MEASURES[unit]
    if (per !== undefined) measure ??= { amount: n * per.factor, unit: per.unit }
    else if (PACKS.has(unit)) packed *= n
    else count ??= n
  }

  let amount: number
  let unit: Size['unit']
  if (measure !== null) {
    amount = measure.amount * packs * packed * (count ?? 1)
    unit = measure.unit
  } else if (count !== null || packed !== 1 || packs !== 1) {
    // "2 x 100" has no unit: the bare number is the count in each pack.
    const bare = count === null && packs !== 1 ? /(\d+(?:\.\d+)?)/.exec(rest) : null
    amount = packs * packed * (count ?? (bare !== null ? Number(bare[1]) : 1))
    unit = 'each'
  } else return null
  return Number.isFinite(amount) && amount > 0 ? { amount, unit } : null
}

/**
 * A size's words in a product's title: "6 x", "pack of 2", and a number with its unit, with a
 * trailing "x 24" ("500 ml x 24"). The trailing count rides on a measure only, so a model number
 * ("Model X 12") is no size.
 */
const TITLE_SIZE = new RegExp(
  [
    '\\b\\d+(?:[.,]\\d+)?\\s*[x×]\\s*(?=\\d)',
    '\\b(?:pack|case|set|box)\\s+of\\s+\\d+\\b',
    `\\b\\d+(?:[.,]\\d+)?\\s*-?\\s*(?:fl\\.?\\s*oz|fluid\\s+ounces?|ounces?|pounds?|kilo(?:gram)?s?|grams?|millilit(?:er|re)s?|lit(?:er|re)s?|gallons?|quarts?|pints?|${UNIT_WORDS})\\b(?:\\s*[x×]\\s*\\d+\\b)?`,
  ].join('|'),
  'gi',
)

/**
 * The pack size a product's title gives ("Example Kibble, 5 lb Bag" to "5 lb", "Oat Drink,
 * 6 x 1 L" to "6 x 1 L"), as its words, or null when there is none parseSize() reads (#1162).
 */
export const sizeOf = (title: string): string | null => {
  const parts = [...title.matchAll(TITLE_SIZE)].map((m) => m[0].trim())
  const size = parts.join(' ')
  return parts.length === 0 || parseSize(size) === null ? null : size
}

/** What an offer costs in the end: price plus shipping, less the coupon, never below 0. */
export const landed = (d: OfferDraft): Money => {
  // Shipping in another currency can't be added to the price; the listing's price stands.
  const shipping =
    d.shipping !== null && d.shipping.currency === d.price.currency ? d.shipping.minor : 0
  const off = Math.max(0, d.couponMinor ?? 0)
  return {
    minor: Math.max(0, Math.round(d.price.minor + shipping - off)),
    currency: d.price.currency,
  }
}

/** A store's delivery rules for one find (#1165): only what the profile or the page gave. */
export interface DeliveryRule {
  /** The order total from which delivery is free. */
  min: Money | null
  /** What delivery costs under it. */
  fee: Money | null
  /** A membership the owner holds makes delivery free there, as the find's notes say. */
  memberFree: boolean
}

/**
 * What delivery costs on an order by its store's rules, and how far the order is under the
 * free-delivery minimum (#1165). At or over the minimum, or free with the owner's membership,
 * delivery is 0; under it, delivery is the store's fee when known, else what the find said, and
 * `shortOfFree` says by how much. No minimum: delivery is as the find said, unknown when it said
 * nothing. Amounts in another currency than the order's are not used.
 */
export const deliveryFor = (
  order: Money,
  shipping: Money | null,
  rule: DeliveryRule,
): { shipping: Money | null; shortOfFree: Money | null } => {
  const free = { minor: 0, currency: order.currency }
  if (rule.memberFree) return { shipping: free, shortOfFree: null }
  // The find says delivery is free (a promotion, say): no minimum to reach.
  if (shipping?.minor === 0) return { shipping, shortOfFree: null }
  const min = rule.min?.currency === order.currency ? rule.min : null
  if (min === null) return { shipping, shortOfFree: null }
  if (order.minor >= min.minor) return { shipping: free, shortOfFree: null }
  const fee = rule.fee?.currency === order.currency ? rule.fee : null
  return {
    shipping: fee ?? shipping,
    shortOfFree: { minor: min.minor - order.minor, currency: order.currency },
  }
}

/**
 * An offer's fields that the stack, the profile and the page check fill (#1165, #1187), and its
 * condition (#1431).
 */
export type OfferExtras = Pick<
  Offer,
  | 'landedKnown'
  | 'shortOfFree'
  | 'after'
  | 'repeat'
  | 'discounts'
  | 'yearly'
  | 'checkedAt'
  | 'condition'
>

/**
 * Those fields with nothing worked out yet, as an old offer row reads: its landed price is a total
 * only when its delivery is known and was added to it (landed() leaves out another currency's), and
 * it is new.
 */
export const plainExtras = (price: Money, shipping: Money | null): OfferExtras => ({
  landedKnown: shipping !== null && shipping.currency === price.currency,
  shortOfFree: null,
  after: null,
  repeat: null,
  discounts: [],
  yearly: null,
  checkedAt: null,
  condition: 'new',
})

const PER: Readonly<Record<Size['unit'], UnitPrice['per']>> = {
  g: '100g',
  ml: '100ml',
  each: 'each',
}
const perUnit = (minor: number, size: Size): number =>
  size.unit === 'each' ? minor / size.amount : (minor / size.amount) * 100

/** The price per 100 g, 100 ml or each, for a total and a pack size. */
export const unitPrice = (total: Money, size: string | null): UnitPrice | null => {
  const parsed = parseSize(size)
  if (parsed === null) return null
  const minor = Math.round(perUnit(total.minor, parsed) * 1e4) / 1e4
  return { minor, currency: total.currency, per: PER[parsed.unit] }
}

const sameText = (a: string | null, b: string | null): boolean =>
  a !== null && b !== null && a.trim().toLowerCase() === b.trim().toLowerCase()

/** Kinds that are the very product, so a pack price can stand against a pack price. */
const SAME_PRODUCT: ReadonlySet<OfferKind> = new Set(['same', 'coupon'])

/**
 * How much less than the baseline, for the owner's usual pack. Per like unit when both sizes are
 * known in the same unit (a 48 oz bulk bag against the usual 24 oz). When both sizes are missing
 * or read the same, the pack prices are compared, but only for the same product (same, coupon)
 * when `kind` is given. Otherwise, with no baseline price or another currency: null. Negative
 * when the offer is dearer.
 */
export const savings = (
  baseline: Baseline,
  landedPrice: Money,
  size: string | null,
  kind?: OfferKind,
): { savings: Money; pct: number } | null => {
  const base = baseline.price
  if (base?.currency !== landedPrice.currency || base.minor <= 0) return null
  const pct = (offer: number, usual: number): number =>
    roundHalfAway(1000 * (1 - offer / usual)) / 10
  const was = parseSize(baseline.size)
  const now = parseSize(size)
  if (was !== null && now !== null) {
    if (was.unit !== now.unit) return null
    const usualUnit = perUnit(base.minor, was)
    const offerUnit = perUnit(landedPrice.minor, now)
    const per = was.unit === 'each' ? was.amount : was.amount / 100
    return {
      savings: { minor: roundHalfAway((usualUnit - offerUnit) * per), currency: base.currency },
      pct: pct(offerUnit, usualUnit),
    }
  }
  const comparable = (baseline.size === null && size === null) || sameText(baseline.size, size)
  if (!comparable || (kind !== undefined && !SAME_PRODUCT.has(kind))) return null
  return {
    savings: { minor: base.minor - landedPrice.minor, currency: base.currency },
    pct: pct(landedPrice.minor, base.minor),
  }
}

const DAYS_A_YEAR = 365

/**
 * What switching to an offer saves in a year (#1162): the packs the owner buys in a year at their
 * cadence, times what the offer saves per like unit on one of their packs. Negative when it costs
 * more. Null without a cadence, a baseline price in the offer's currency, or both sizes in one unit:
 * a size that can't be read leaves it out rather than guessing.
 */
export const yearlyOf = (
  baseline: Baseline,
  landedPrice: Money,
  size: string | null,
  everyDays: number | null,
): Money | null => {
  const base = baseline.price
  if (everyDays === null || !(everyDays > 0)) return null
  if (base?.currency !== landedPrice.currency || base.minor <= 0) return null
  const was = parseSize(baseline.size)
  const now = parseSize(size)
  if (was === null || was.unit !== now?.unit) return null
  const per = was.unit === 'each' ? was.amount : was.amount / 100
  const perPack = (perUnit(base.minor, was) - perUnit(landedPrice.minor, now)) * per
  return { minor: roundHalfAway((perPack * DAYS_A_YEAR) / everyDays), currency: base.currency }
}

const QUALITY_RANK: Readonly<Record<Quality, number>> = {
  same: 0,
  equal: 1,
  comparable: 2,
  unsure: 3,
}
const byQuality = (a: Offer, b: Offer): number =>
  QUALITY_RANK[a.quality] - QUALITY_RANK[b.quality] || b.confidence - a.confidence

/**
 * The drafts as offers, best first. With a baseline price: offers that save, by savings percent,
 * then quality, then confidence; then the even ones and those that can't be compared; then those
 * in another currency; dearer ones last. With none: by unit price (among the offers priced in
 * the commonest currency and unit), then quality, then confidence, and the rest after.
 */
export const rankOffers = (
  huntId: string,
  baseline: Baseline,
  drafts: readonly OfferDraft[],
  seenAt: string,
  newId: () => string,
  /** How often the owner buys it, in days, for each offer's yearly saving; null when not known. */
  everyDays: number | null = null,
): Offer[] => {
  const offers = drafts.map((d): Offer => {
    const end = landed(d)
    const saved = savings(baseline, end, d.size, d.kind)
    return {
      id: newId(),
      huntId,
      kind: d.kind,
      title: d.title,
      store: d.store,
      url: d.url,
      price: d.price,
      shipping: d.shipping,
      coupon: d.coupon,
      size: d.size,
      landed: end,
      unitPrice: unitPrice(end, d.size),
      savings: saved?.savings ?? null,
      savingsPct: saved?.pct ?? null,
      quality: d.quality,
      why: d.why,
      confidence: Math.min(100, Math.max(0, Math.round(d.confidence))),
      seenAt,
      ...plainExtras(d.price, d.shipping),
      shortOfFree: d.shortOfFree ?? null,
      after: d.after ?? null,
      repeat: d.repeat ?? null,
      discounts: d.discounts ?? [],
      yearly: yearlyOf(baseline, end, d.size, everyDays),
      checkedAt: d.checkedAt ?? null,
      condition: d.condition ?? 'new',
    }
  })

  const base = baseline.price
  if (base !== null) {
    const group = (o: Offer): number => {
      if (o.savingsPct !== null) return o.savingsPct > 0 ? 0 : o.savingsPct < 0 ? 3 : 1
      return o.landed.currency === base.currency ? 1 : 2
    }
    // The condition guard last: the unknown-fees guard may move a new find under a second-hand
    // one, and a second-hand find never leads a new one it doesn't beat by its margin.
    return newFirst(
      knownFirst(
        offers.sort(
          (a, b) =>
            group(a) - group(b) ||
            (a.savingsPct !== null && b.savingsPct !== null ? b.savingsPct - a.savingsPct : 0) ||
            byQuality(a, b),
        ),
      ),
    )
  }

  // No baseline: unit prices compare only within one currency and unit, so take the commonest.
  const keyOf = (o: Offer): string | null =>
    o.unitPrice === null ? null : `${o.unitPrice.currency}/${o.unitPrice.per}`
  const tally = new Map<string, number>()
  for (const o of offers) {
    const k = keyOf(o)
    if (k !== null) tally.set(k, (tally.get(k) ?? 0) + 1)
  }
  let lead: string | null = null
  for (const [k, n] of tally) if (lead === null || n > (tally.get(lead) ?? 0)) lead = k
  if (lead === null) return newFirst(knownFirst(byPackPrice(offers)))
  const priced = (o: Offer): boolean => keyOf(o) === lead
  return newFirst(
    knownFirst(
      offers.sort(
        (a, b) =>
          Number(priced(b)) - Number(priced(a)) ||
          (priced(a) && priced(b) ? (a.unitPrice?.minor ?? 0) - (b.unitPrice?.minor ?? 0) : 0) ||
          byQuality(a, b),
      ),
    ),
  )
}

/** From this confidence on, the hunt is sure enough of a find to lead with it. */
const SURE_CONFIDENCE = 70

/**
 * The ranking when no offer has a size to compare by and there is no price to beat (#1431): one
 * thing, not a pack, as most of what is bought second-hand is. The very product's offers (same,
 * coupon) in the commonest currency go by what they cost, the ones the hunt is sure of first (its
 * own page confirmed it, or it is at least 70% sure), so the cheapest sound find leads and never
 * only the one the notes were surest of; the rest follow by quality.
 */
const byPackPrice = (offers: Offer[]): Offer[] => {
  const tally = new Map<string, number>()
  for (const o of offers) {
    if (SAME_PRODUCT.has(o.kind))
      tally.set(o.landed.currency, (tally.get(o.landed.currency) ?? 0) + 1)
  }
  let currency: string | null = null
  for (const [c, n] of tally) if (currency === null || n > (tally.get(currency) ?? 0)) currency = c
  const priced = (o: Offer): boolean => SAME_PRODUCT.has(o.kind) && o.landed.currency === currency
  const sure = (o: Offer): boolean => o.checkedAt !== null || o.confidence >= SURE_CONFIDENCE
  return offers.sort(
    (a, b) =>
      Number(priced(b)) - Number(priced(a)) ||
      (priced(a) && priced(b)
        ? Number(sure(b)) - Number(sure(a)) || a.landed.minor - b.landed.minor
        : 0) ||
      byQuality(a, b),
  )
}

/** How much cheaper than a known total an offer with unknown fees must be to rank above it. */
export const UNKNOWN_FEES_MARGIN = 0.03

/** What two offers are compared on: the price per unit, else the pack's landed price and size. */
const yardstick = (o: Offer): { key: string; value: number } =>
  o.unitPrice === null
    ? {
        key: `${o.landed.currency}/pack:${(o.size ?? '').trim().toLowerCase()}`,
        value: o.landed.minor,
      }
    : { key: `${o.unitPrice.currency}/${o.unitPrice.per}`, value: o.unitPrice.minor }

/**
 * The ranking with one guard (#1165): an offer whose delivery or fees are unknown never ranks
 * above one with a known total that it doesn't beat by more than UNKNOWN_FEES_MARGIN, like for
 * like. Each such offer moves to just after the last known total it doesn't clearly beat; the
 * rest keep their order.
 */
const knownFirst = (ranked: Offer[]): Offer[] => {
  const out = [...ranked]
  for (let i = out.length - 1; i >= 0; i--) {
    const o = out[i]
    if (o === undefined || o.landedKnown) continue
    const mine = yardstick(o)
    let to = i
    for (let j = i + 1; j < out.length; j++) {
      const k = out[j]
      if (k?.landedKnown !== true) continue
      const theirs = yardstick(k)
      if (theirs.key === mine.key && mine.value >= theirs.value * (1 - UNKNOWN_FEES_MARGIN)) to = j
    }
    if (to > i) out.splice(to, 0, ...out.splice(i, 1))
  }
  return out
}

/**
 * How much cheaper than a new offer a second-hand one must be to lead (#1431), like for like, and
 * at least how much it must save against what the owner pays: open box 5%, refurbished 10%, used
 * 15%. A second-hand find leads only when it clearly beats new.
 */
export const CONDITION_MARGIN: Readonly<Record<Condition, number>> = {
  new: 0,
  open_box: 0.05,
  refurbished: 0.1,
  used: 0.15,
}

/**
 * The ranking with one more guard (#1431), shaped like knownFirst(): a second-hand offer never
 * ranks above a new one it doesn't beat by more than its margin (CONDITION_MARGIN), like for like.
 * Each such offer moves to just after the last new one it doesn't clearly beat; the rest keep their
 * order, so a ranking of new offers is as it was.
 */
const newFirst = (ranked: Offer[]): Offer[] => {
  const out = [...ranked]
  for (let i = out.length - 1; i >= 0; i--) {
    const o = out[i]
    if (o === undefined || o.condition === 'new') continue
    const margin = CONDITION_MARGIN[o.condition]
    const mine = yardstick(o)
    let to = i
    for (let j = i + 1; j < out.length; j++) {
      const k = out[j]
      if (k?.condition !== 'new') continue
      const theirs = yardstick(k)
      if (theirs.key === mine.key && mine.value >= theirs.value * (1 - margin)) to = j
    }
    if (to > i) out.splice(to, 0, ...out.splice(i, 1))
  }
  return out
}

/**
 * The best offer that saves at least minPct, or null: the first, in rank order, that saves
 * something, skipping an unsure match unless the hunt is at least 70% sure of it, and a
 * second-hand one that saves less than its margin (#1431).
 */
export const bestOffer = (offers: readonly Offer[], minPct = 0): Offer | null =>
  offers.find(
    (o) =>
      o.savingsPct !== null &&
      o.savingsPct > 0 &&
      o.savingsPct >= minPct &&
      o.savingsPct >= CONDITION_MARGIN[o.condition] * 100 &&
      (o.quality !== 'unsure' || o.confidence >= 70),
  ) ?? null

/** Under this share of what like new finds cost, an unconfirmed new find is too good to be true. */
export const FAR_BELOW = 0.5

/**
 * What `other` costs for `find`'s pack, in minor units: per like unit when both sizes read in one
 * unit, else pack for pack when both sizes are missing or read the same, as savings() compares;
 * null when they don't compare.
 */
const forPackOf = (
  find: { price: Money; size: string | null },
  other: { price: Money; size: string | null },
): number | null => {
  if (other.price.currency !== find.price.currency || other.price.minor <= 0) return null
  const mine = parseSize(find.size)
  const theirs = parseSize(other.size)
  if (mine !== null && theirs !== null) {
    return mine.unit === theirs.unit ? (other.price.minor / theirs.amount) * mine.amount : null
  }
  const comparable = (find.size === null && other.size === null) || sameText(find.size, other.size)
  return comparable ? other.price.minor : null
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2
}

/**
 * The finds without the ones too good to be true (#1431): a new find of the very product (same or
 * coupon) that no page confirmed is left out when its listed price is under FAR_BELOW of the
 * median of the other new same-product finds that compare with it (per like unit, else pack for
 * pack), when two or more do; with fewer, under FAR_BELOW of what the owner pays, by the same
 * rules, when that is known. A find its own page confirmed always stays, and so does a
 * second-hand one (its margin guards it). Answers the finds kept and how many were left out.
 */
export const farBelow = (
  finds: readonly OfferDraft[],
  baseline: Baseline,
): { finds: OfferDraft[]; leftOut: number } => {
  const newSame = (d: OfferDraft): boolean =>
    SAME_PRODUCT.has(d.kind) && (d.condition ?? 'new') === 'new'
  const kept = finds.filter((d) => {
    if (!newSame(d) || d.checkedAt != null) return true
    const others = finds.flatMap((o) => {
      const v = o === d || !newSame(o) ? null : forPackOf(d, o)
      return v === null ? [] : [v]
    })
    const paid =
      baseline.price === null ? null : forPackOf(d, { price: baseline.price, size: baseline.size })
    const yardstick = others.length >= 2 ? median(others) : paid
    return yardstick === null || d.price.minor >= FAR_BELOW * yardstick
  })
  return { finds: kept, leftOut: finds.length - kept.length }
}

/**
 * The find a hunt's answer leads with (#1170, #1171): the best that beats what the owner pays;
 * with no price to beat, the first ranked that the hunt is sure enough of. Null when nothing beat
 * a known price.
 */
export const winnerOf = (offers: readonly Offer[], baseline: Baseline): Offer | null =>
  baseline.price === null
    ? (offers.find((o) => o.quality !== 'unsure' || o.confidence >= 70) ?? null)
    : bestOffer(offers)
