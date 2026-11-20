// Matches the owner's words to the products they have bought, and ranks them: the best match
// first, then the most bought. Pure: no ctx, no I/O.
// STUB from the lead: the lib lane replaces the bodies; the signatures stay.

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
}

/**
 * The products that match `query` ("broccoli", "oat milk", an ASIN, a misspelling such as
 * "brocolli"), best match first, then most orders, then most recent; at most `limit`. A query
 * that matches nothing gives [].
 */
export const rankUsual = (
  query: string,
  products: readonly Product[],
  limit: number,
): Product[] => {
  const q = query.trim().toLowerCase()
  return products
    .filter((p) => p.asin.toLowerCase() === q || p.name.toLowerCase().includes(q))
    .sort((a, b) => b.times - a.times)
    .slice(0, limit)
}

/**
 * Words from the owner's product names that should bring this portal's tools into a message
 * ("broccoli", "oat milk"): lowercase, no brand noise or sizes, most common first, at most `max`.
 */
export const productTerms = (names: readonly string[], max: number): string[] =>
  [
    ...new Set(names.flatMap((n) => n.toLowerCase().split(/[^a-z]+/)).filter((w) => w.length > 4)),
  ].slice(0, max)
