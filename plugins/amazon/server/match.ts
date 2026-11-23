// Matches the owner's words to the products they have bought, and ranks them: the best match
// first, then the most bought. Pure: no ctx, no I/O, no AI: Silas turns the owner's message into
// a query ("brocolli"), and this decides which product that is, the same way every time.

/** One product the owner has bought, summed over their orders. */
export interface Product {
  asin: string
  name: string
  /** How many separate orders it was in. */
  times: number
  /** How many in all. */
  units: number
  /** UTC ISO time of the last order. */
  lastAt: string
  /** The price of one in the last order that had one, in minor units, and its currency. */
  lastPriceMinor: number | null
  currency: string | null
  /**
   * The local-market store of its most recent line that names one (`almBrandId`, #1131): its
   * cart is that store's. Null for the main store.
   */
  almBrand: string | null
}

/** Words that never decide a match. */
const STOP = new Set([
  'a',
  'an',
  'and',
  'by',
  'each',
  'for',
  'from',
  'in',
  'item',
  'items',
  'my',
  'of',
  'on',
  'or',
  'per',
  'some',
  'stuff',
  'the',
  'thing',
  'things',
  'to',
  'usual',
  'with',
  'x',
])

/** Unit words: sizes, never the product ("12 oz" is gone before this; "fl oz" alone too). */
const UNITS = new Set([
  'ct',
  'count',
  'fl',
  'g',
  'gal',
  'gallon',
  'gallons',
  'gram',
  'grams',
  'kg',
  'l',
  'lb',
  'lbs',
  'mg',
  'ml',
  'oz',
  'ounce',
  'ounces',
  'pk',
  'pcs',
  'pound',
  'pounds',
  'pt',
  'qt',
])

/** Words kept for matching that never make a match alone ("organic broccoli" needs broccoli). */
const WEAK = new Set(['classic', 'fresh', 'natural', 'organic', 'original', 'premium', 'pure'])

/** Words never offered as a product term: weak words and the store's own names. */
const NOT_TERMS = new Set([
  ...WEAK,
  'amazon',
  'assorted',
  'basics',
  'brand',
  'extra',
  'family',
  'flavor',
  'flavored',
  'free',
  'large',
  'medium',
  'pack',
  'size',
  'small',
  'value',
  'variety',
])

const UNIT_WORDS =
  'fl\\.?\\s*oz|oz|ounces?|lbs?|pounds?|kg|kilograms?|g|grams?|mg|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|ct|count|pk|packs?|pcs|pieces?|gal|gallons?|qt|quarts?|pt|pints?|in|inch(?:es)?|ft|feet|cm|mm|sheets?|rolls?|bags?|cans?|bottles?|capsules?|tablets?|servings?|each'

/** "12 oz", "1.5-lb", "6 count", "16.9 fl oz", "pack of 6", "(case of 12)". */
const SIZE = new RegExp(
  `\\b\\d+(?:[.,]\\d+)?\\s*-?\\s*(?:${UNIT_WORDS})\\b|\\b(?:pack|case|set|box|bundle|bag) of \\d+\\b`,
  'g',
)

/** Lowercase words with sizes gone, accents folded; numbers and stop words stay for the caller. */
const words = (text: string): string[] =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(SIZE, ' ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '')

const isNumber = (w: string): boolean => /^\d+$/.test(w)

/** The words that can match: no stop words, unit words or bare numbers. */
const tokens = (text: string): string[] =>
  words(text).filter((w) => !STOP.has(w) && !UNITS.has(w) && !isNumber(w))

/** A word and its singular guesses: berries -> berry, tomatoes -> tomato, crowns -> crown. */
const forms = (w: string): string[] => {
  const out = [w]
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) out.push(w.slice(0, -1))
  if (w.length > 4 && w.endsWith('es')) out.push(w.slice(0, -2))
  if (w.length > 4 && w.endsWith('ies')) out.push(`${w.slice(0, -3)}y`)
  return out
}

/** The one singular a fuzzy match compares, so "pears" (pear) is never one edit from "peas". */
const singular = (w: string): string => {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`
  if (w.length > 4 && /(?:oes|ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2)
  if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1)
  return w
}

/** Levenshtein distance, or max + 1 as soon as it must exceed max. */
const distance = (a: string, b: string, max: number): number => {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    let best = i
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1
      const v = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost)
      row.push(v)
      if (v < best) best = v
    }
    if (best > max) return max + 1
    prev = row
  }
  return prev[b.length] ?? max + 1
}

const EXACT = 4
const FOLD = 3
const PREFIX = 2
const FUZZY = 1

/**
 * How well one query word matches one name word: 0 for not at all. An edit counts only when
 * `fuzzy`, and only on words of six letters or more (two edits from eight): five-letter words are
 * too close to each other ("pasta" and "paste", "flour" and "floor", "water" and "wafer").
 */
const quality = (q: string, n: string, fuzzy: boolean): number => {
  if (q === n) return EXACT
  const qf = forms(q)
  if (forms(n).some((f) => qf.includes(f))) return FOLD
  if (q.length >= 4 && n.startsWith(q)) return PREFIX
  if (!fuzzy) return 0
  const qs = singular(q)
  const max = qs.length >= 8 ? 2 : qs.length >= 6 ? 1 : 0
  if (max > 0 && distance(qs, singular(n), max) <= max) return FUZZY
  return 0
}

/**
 * The query's score for one product name, and whether a word that must match does so only as
 * the start of a name word (#1132); null when a word that must match doesn't.
 */
const score = (
  query: readonly string[],
  name: readonly string[],
  fuzzy: boolean,
): { total: number; prefix: boolean } | null => {
  const needed = query.filter((w) => !WEAK.has(w))
  // Weak words alone ("organic") never make a match.
  if (needed.length === 0) return null
  let total = 0
  let prefix = false
  for (const q of query) {
    let best = 0
    for (const n of name) best = Math.max(best, quality(q, n, fuzzy))
    if (best === 0 && !WEAK.has(q)) return null
    if (best === PREFIX && !WEAK.has(q)) prefix = true
    total += best
  }
  return { total, prefix }
}

/** Where a product name's parts split: "Oat Milk, Original", "Peanut Butter (Creamy)". */
const PARTS = /[,;:()[\]|/]| - /

/**
 * The word a product name is about: the last strong word of its first part, sizes gone
 * ("Example Whole Milk, 1 gal" is milk; "Example Milk Chocolate Bar, 3.5 oz" is a bar).
 */
const headOf = (name: string): string | undefined => {
  for (const part of name.split(PARTS)) {
    const ws = tokens(part).filter((w) => !WEAK.has(w))
    if (ws.length > 0) return ws[ws.length - 1]
  }
  return undefined
}

/** Whether the query's last word is the name's head: exactly, as a plural, or (fuzzy) an edit. */
const isHead = (last: string, head: string | undefined, fuzzy: boolean): boolean => {
  if (head === undefined) return false
  const m = quality(last, head, fuzzy)
  return m === EXACT || m === FOLD || m === FUZZY
}

const byUsage = (a: Product, b: Product): number =>
  b.times - a.times ||
  b.units - a.units ||
  (b.lastAt < a.lastAt ? -1 : b.lastAt > a.lastAt ? 1 : 0) ||
  (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

/**
 * One product that matched, whether it is named for the query's last word, how well, and
 * whether the match is full: not one that holds only because a word begins a name word (#1132).
 */
interface Match {
  product: Product
  head: boolean
  score: number
  full: boolean
}

/** Every product that matches `query`, ranked as rankUsual() says; the ASIN's own first. */
const matches = (query: string, products: readonly Product[]): Match[] => {
  const q = query.trim()
  const byAsin = /^[a-z0-9]{10}$/i.test(q)
    ? products.find((p) => p.asin.toUpperCase() === q.toUpperCase())
    : undefined
  const wanted = tokens(q)
  const strong = wanted.filter((w) => !WEAK.has(w))
  const last = strong[strong.length - 1]
  const match = (fuzzy: boolean): Match[] => {
    const out: Match[] = []
    if (last === undefined) return out
    for (const product of products) {
      if (product === byAsin) continue
      const s = score(wanted, tokens(product.name), fuzzy)
      if (s === null) continue
      const head = isHead(last, headOf(product.name), fuzzy)
      // "salt" begins "Salted", and rice cakes are not salt; "choc bar" is a bar all the same.
      out.push({ product, head, score: s.total, full: head || !s.prefix })
    }
    return out
  }
  // Misspellings only when nothing matches as written: an edit never adds a near-miss product.
  let scored = match(false)
  if (scored.length === 0 && byAsin === undefined) scored = match(true)
  scored.sort(
    (a, b) => Number(b.head) - Number(a.head) || b.score - a.score || byUsage(a.product, b.product),
  )
  return byAsin === undefined
    ? scored
    : [{ product: byAsin, head: true, score: 0, full: true }, ...scored]
}

/**
 * The products that match `query` ("broccoli", "oat milk", an ASIN, a misspelling such as
 * "brocolli"), best match first, then most orders, then most recent; at most `limit`. A query
 * that matches nothing gives [].
 *
 * Every word of the query must match a word of the name (but "organic" and its like are
 * optional): exactly, as a plural ("tomato" for "tomatoes") or as the start of a word of four
 * letters or more ("choc"). Only when no product matches so may a misspelling: within one edit
 * (six letters or more) or two (eight or more), so "brocolli" is broccoli but "pasta" is never
 * tomato paste.
 *
 * A product named for the query's last word ranks first: "milk" is "Whole Milk" before "Milk
 * Chocolate Bar", however much more chocolate was bought. Then better matches, then the product
 * bought in the most orders, the most units, the most recently.
 */
export const rankUsual = (query: string, products: readonly Product[], limit: number): Product[] =>
  limit <= 0
    ? []
    : matches(query, products)
        .slice(0, limit)
        .map((m) => m.product)

/**
 * The one product the owner's words mean, for the cart (#1132): the best full match, else the
 * best match with `full` false, else null. A match is full when every word that must match does
 * so exactly, as a plural or (when nothing else matched) as a misspelling, or when the query's
 * last word is the name's head. One that holds only because a word begins a name word ("salt" in
 * "Lightly Salted Rice Cakes") is not: the owner never bought that thing, so it is searched for,
 * not guessed. An ASIN is full.
 */
export const bestUsual = (
  query: string,
  products: readonly Product[],
): { product: Product; full: boolean } | null => {
  const found = matches(query, products)
  const best = found.find((m) => m.full) ?? found[0]
  return best === undefined ? null : { product: best.product, full: best.full }
}

/**
 * Words from the owner's product names that should bring this portal's tools into a message
 * ("broccoli", "oat milk"): lowercase, no brand noise or sizes, most common first, at most `max`.
 *
 * A term is a word of four letters or more, or two words side by side ("oat milk", "paper
 * towels"), with no stop words, sizes, numbers or marketing words ("organic", "value"). Ranked by
 * how many products have it, then alphabetically; each at most 80 characters. A brand the owner
 * buys often can still rank high: nothing here knows brands, and an extra term only offers the
 * portal's tools, it never acts.
 */
export const productTerms = (names: readonly string[], max: number): string[] => {
  if (max <= 0) return []
  const counts = new Map<string, number>()
  const usable = (w: string, minLength: number): boolean =>
    w.length >= minLength &&
    /^[a-z]+$/.test(w) &&
    !STOP.has(w) &&
    !UNITS.has(w) &&
    !NOT_TERMS.has(w)
  for (const name of names) {
    const found = new Set<string>()
    // A pair never spans a comma or a bracket: "Oat Milk, Original" gives "oat milk" only.
    for (const part of name.split(PARTS)) {
      const ws = words(part)
      ws.forEach((w, i) => {
        if (usable(w, 4)) found.add(w)
        const next = ws[i + 1]
        if (
          next !== undefined &&
          usable(w, 3) &&
          usable(next, 3) &&
          (w.length >= 4 || next.length >= 4)
        ) {
          found.add(`${w} ${next}`)
        }
      })
    }
    for (const t of found) counts.set(t, (counts.get(t) ?? 0) + 1)
  }
  return [...counts]
    .filter(([t]) => t.length <= 80)
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, max)
    .map(([t]) => t)
}
