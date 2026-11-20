// Amazon links: the store's host, a product's page and the add-to-cart form. Pure: no ctx, no I/O.
// The add-to-cart form (https://<host>/gp/aws/cart/add.html?ASIN.1=..&Quantity.1=..) opens
// Amazon's own page, where the owner confirms the items go into their cart; nothing is bought.
// Hosts come from an allow-list: no other host ever ends up in a link, whatever the export says.

const DEFAULT_HOST = 'www.amazon.com'

/** Amazon's stores, by the export's Website value without "www." (lowercase). */
export const STORES: ReadonlySet<string> = new Set([
  'amazon.com',
  'amazon.co.uk',
  'amazon.ca',
  'amazon.de',
  'amazon.fr',
  'amazon.it',
  'amazon.es',
  'amazon.co.jp',
  'amazon.com.au',
  'amazon.in',
  'amazon.com.mx',
  'amazon.nl',
  'amazon.se',
  'amazon.pl',
  'amazon.com.be',
  'amazon.sg',
  'amazon.ae',
  'amazon.sa',
  'amazon.com.br',
  'amazon.com.tr',
])

/** The allowed host for a Website value or host ("Amazon.co.uk", "www.amazon.de"), or null. */
export const storeHost = (value: string | null): string | null => {
  if (value === null) return null
  const v = value
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
  return STORES.has(v) ? `www.${v}` : null
}

/** The host to put in a link: an allowed one as given, anything else amazon.com. */
const safeHost = (host: string): string => storeHost(host) ?? DEFAULT_HOST

/** At most this many items go in one add-to-cart link (see cartUrl). */
export const CART_LIMIT = 50

/** The Amazon store most of the owner's orders came from ("www.amazon.co.uk"); amazon.com when unknown. */
export const amazonHost = (websites: readonly (string | null)[]): string => {
  const counts = new Map<string, number>()
  for (const w of websites) {
    // Values that aren't a store ("panda01", the export's internal names) and nulls don't count.
    const host = storeHost(w)
    if (host !== null) counts.set(host, (counts.get(host) ?? 0) + 1)
  }
  let best = DEFAULT_HOST
  let most = 0
  // Map keeps first-seen order, so a tie goes to the store seen first.
  for (const [host, n] of counts) {
    if (n > most) {
      best = host
      most = n
    }
  }
  return best
}

/** A product's page on that store. */
export const productUrl = (host: string, asin: string): string =>
  `https://${safeHost(host)}/dp/${encodeURIComponent(asin)}`

/**
 * The add-to-cart link for every line, or null for none. The same ASIN twice is one line with
 * the quantities added; each quantity is a whole number from 1 to 99. Only the first CART_LIMIT
 * (50) lines go in: a longer link risks being cut by the browser or a chat client, and Amazon's
 * form isn't documented to take more, so a caller with more items says the rest were left out.
 */
export const cartUrl = (
  host: string,
  items: readonly { asin: string; quantity: number }[],
): string | null => {
  const lines = new Map<string, number>()
  for (const it of items) {
    const q = Number.isFinite(it.quantity) ? Math.trunc(it.quantity) : 1
    lines.set(it.asin, (lines.get(it.asin) ?? 0) + Math.max(1, q))
  }
  if (lines.size === 0) return null
  const params = [...lines]
    .slice(0, CART_LIMIT)
    .map(
      ([asin, quantity], i) =>
        `ASIN.${i + 1}=${encodeURIComponent(asin)}&Quantity.${i + 1}=${Math.min(99, quantity)}`,
    )
  return `https://${safeHost(host)}/gp/aws/cart/add.html?${params.join('&')}`
}
