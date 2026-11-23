// Amazon links: the store's host, a product's page and the add-to-cart form. Pure: no ctx, no I/O.
// The add-to-cart form (https://<host>/gp/aws/cart/add.html?ASIN.1=..&Quantity.1=..) opens
// Amazon's own page, where the owner confirms the items go into their cart; nothing is bought.
// Hosts come from an allow-list: no other host ever ends up in a link, whatever the export says.
import { STORE_LIST, STORES } from '../stores.ts'

export { STORE_HOSTS, STORE_NAMES, STORES, type StoreName } from '../stores.ts'

const DEFAULT_HOST = 'www.amazon.com'

const CURRENCY: ReadonlyMap<string, string> = new Map(STORE_LIST.map(([s, c]) => [`www.${s}`, c]))

/** The currency a store's pages show prices in, by its host ("www.amazon.de" is EUR). */
export const currencyOf = (host: string): string => CURRENCY.get(host) ?? 'USD'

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
export const amazonHost = (websites: readonly (string | null)[]): string =>
  ordersHost(websites) ?? DEFAULT_HOST

/** The Amazon store most of the owner's orders came from, or null when no order names one. */
export const ordersHost = (websites: readonly (string | null)[]): string | null => {
  const counts = new Map<string, number>()
  for (const w of websites) {
    // Values that aren't a store ("panda01", the export's internal names) and nulls don't count.
    const host = storeHost(w)
    if (host !== null) counts.set(host, (counts.get(host) ?? 0) + 1)
  }
  let best: string | null = null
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
 * A local-market store's id as its links carry it (`almBrandId`, #1131), once URL-decoded: base64
 * letters and a few signs, 4 to 40 of them. Anything else is not kept.
 */
const ALM_BRAND = /^[A-Za-z0-9+/=_-]{4,40}$/
export const isAlmBrand = (value: string): boolean => ALM_BRAND.test(value)

/**
 * A local-market store's own cart on that store (Amazon Fresh's, Whole Foods'): the add-to-cart
 * form never reaches it (#1131). The brand is URL-encoded; the host is an allowed one.
 */
export const localCartUrl = (host: string, brand: string): string =>
  `https://${safeHost(host)}/cart/localmarket?almBrandId=${encodeURIComponent(brand)}`

/** The store's main cart (#1133): what the add-to-cart form fills. */
export const mainCartUrl = (host: string): string => `https://${safeHost(host)}/gp/cart/view.html`

/** A product's page on that store, as the local-market store sells it. */
export const localProductUrl = (host: string, asin: string, brand: string): string =>
  `https://${safeHost(host)}/dp/${encodeURIComponent(asin)}?almBrandId=${encodeURIComponent(brand)}&fpw=alm`

/** A local-market store's confirmed lines, with that store's own links (#1135). */
export interface LocalLinks {
  store: { brand: string; name: string }
  cartUrl: string
  products: { asin: string; name: string; quantity: number; url: string }[]
}

/**
 * The lines of local-market stores, by store in the order first seen, each with that store's own
 * cart and its products' pages there: the add-to-cart form never reaches those carts. A line of
 * the main store (no store) has none.
 */
export const localLinks = (
  host: string,
  lines: readonly {
    asin: string
    name: string
    quantity: number
    store: { brand: string; name: string } | null
  }[],
): LocalLinks[] => {
  const by = new Map<string, LocalLinks>()
  for (const l of lines) {
    if (l.store === null) continue
    let group = by.get(l.store.brand)
    if (group === undefined) {
      group = { store: l.store, cartUrl: localCartUrl(host, l.store.brand), products: [] }
      by.set(l.store.brand, group)
    }
    group.products.push({
      asin: l.asin,
      name: l.name,
      quantity: l.quantity,
      url: localProductUrl(host, l.asin, l.store.brand),
    })
  }
  return [...by.values()]
}

/** An order id as Amazon writes them ("111-2223334-4445556", "D01-…"). */
const ORDER_ID = /^[A-Za-z0-9][A-Za-z0-9-]{4,39}$/

/** An order's own page on that store, or null for an id that isn't one. */
export const orderUrl = (host: string, orderId: string): string | null =>
  ORDER_ID.test(orderId)
    ? `https://${safeHost(host)}/gp/your-account/order-details?orderID=${encodeURIComponent(orderId)}`
    : null

/**
 * An order id in the shape Amazon's order pages show it, the only shape that goes into a URL the
 * portal reads: three digits (or "D" and two digits, a digital order), then 7 and 7 digits.
 */
const READ_ORDER_ID = /^(?:\d{3}|D\d{2})-\d{7}-\d{7}$/
export const isOrderId = (value: string): boolean => READ_ORDER_ID.test(value)

/** The store's orders list (ADR-0052: read after the browser drew it). */
export const ordersUrl = (host: string): string => `https://${safeHost(host)}/your-orders/orders`

/**
 * An order's details page on that store, for the browser to fetch, built from an id checked
 * against its shape: never an address taken from a page. Null for an id that isn't one.
 */
export const orderDetailsUrl = (host: string, orderId: string): string | null =>
  isOrderId(orderId)
    ? `https://${safeHost(host)}/your-orders/order-details?orderID=${orderId}`
    : null

/** The store's Buy Again page: the products the owner bought before, with today's prices. */
export const buyAgainUrl = (host: string): string => `https://${safeHost(host)}/gp/buyagain`

/** A search of the store for the owner's words. */
export const searchUrl = (host: string, words: string): string =>
  `https://${safeHost(host)}/s?k=${encodeURIComponent(words.trim()).replace(/%20/g, '+')}`

/** Amazon's own picture hosts: public files, fetched by core with no session (ADR-0051). */
export const PICTURE_HOSTS: ReadonlySet<string> = new Set([
  'm.media-amazon.com',
  'images-na.ssl-images-amazon.com',
  'images-eu.ssl-images-amazon.com',
  'images-fe.ssl-images-amazon.com',
])

/**
 * A product picture's address at 96 px on its longest side, or null when it isn't on one of
 * Amazon's picture hosts. Amazon sizes a picture by the modifier before its extension
 * (`…/images/I/<id>._AC_UL320_.jpg`): it is swapped for `._SL96_`.
 */
export const pictureUrl = (src: string): string | null => {
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || !PICTURE_HOSTS.has(url.hostname) || url.port !== '') return null
  const m = /^(\/images\/[A-Za-z0-9/_+%-]+?)(?:\._[^/]*_)?\.(jpg|jpeg|png|webp)$/i.exec(
    url.pathname,
  )
  if (m === null) return null
  return `https://${url.hostname}${m[1] ?? ''}._SL96_.${(m[2] ?? 'jpg').toLowerCase()}`
}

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
