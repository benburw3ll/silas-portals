// Reads the Amazon pages the owner's own browser fetched (ADR-0051). Pure: no ctx, no I/O. The
// HTML comes in, the few facts the portal keeps come out, and the page is dropped by the caller:
// never stored, never logged. Only pages that arrive whole are read: a fetch of the order list
// gets empty placeholders that Amazon's scripts fill in later, so orders come from the export
// until the owner decides how the order pages are read (ADR-0051, "Found on the first look").
//
// Every selector is in this one table, a comment per page shape. Class names with a build hash
// in them (`_YnV5L_…`) are never used: they change with every Amazon release. When Amazon
// changes a page, this table is the one place to fix, and the fixtures under fixtures/pages/
// (hand-written in the pages' shape, invented products only) pin what it reads.
import { all, attr, first, has, parseHtml, text, type Element } from './html.ts'

export const SELECTORS = {
  // Amazon's sign-in, its one-time code and its account check: the portal never goes past one.
  signIn: ['form[name=signIn]', 'input#ap_email', 'input#ap_password', 'form#auth-mfa-form'],
  // The robot check ("enter the characters you see"): never solved, never retried at once.
  robotCheck: ['form[action^=/errors/validateCaptcha]', 'input#captchacharacters'],
  // Buy Again (/gp/buyagain): the grid of products the owner bought before, drawn on the server.
  buyAgainPage: 'div.alm-grid-desktop-grid-container',
  // Search results (/s?k=…): the result list, drawn on the server.
  searchPage: 'div.s-main-slot',
  // One result: a card with its ASIN. Full-width widgets are `.s-widget` (some with an empty
  // data-asin) and are skipped by needing `.s-asin` and a real ASIN.
  searchCard: 'div.s-result-item.s-asin[data-asin]',
  // A sponsored result carries AdHolder on the card, or the sponsored label inside it.
  searchSponsored: '.puis-sponsored-label-text',
  searchName: ['div.s-title-instructions-style h2', 'h2'],
  // The price paid is the first `span.a-price` that isn't the struck-out list price
  // (`.a-text-price`); its text is in `span.a-offscreen`.
  price: 'span.a-price',
  priceText: 'span.a-offscreen',
  searchImage: 'img.s-image',
  // "4.5 out of 5 stars", and the count of ratings beside it ("(1,234)", "1.2K").
  searchStars: 'i.a-icon-star-mini span.a-icon-alt',
  searchRatings: 'span.puis-normal-weight-text.s-underline-text',
  // Buy Again: one grid cell per product (`gridCell-<ASIN>`); the hidden skeleton template and
  // the recommendation tiles above the grid have no such id. Only the first batch is drawn on
  // the server; the rest load by script, so a fetch reads what the page held.
  buyAgainCell: 'div[id^=gridCell-]',
  buyAgainAsin: 'div.almGridDesktopAsinInfoSummary[data-asin]',
  buyAgainName: ['a[id^=title-] span.a-truncate-full', 'a[id^=title-]'],
  buyAgainImage: 'div.a-dynamic-image-container img',
  // A product that can go in the cart has its add-to-cart form; one out of stock has none.
  buyAgainInStock: 'div.atc-faceout-container',
  // Amazon's usual pagination, when a page has one (the Buy Again page seen had none).
  nextPage: 'ul.a-pagination li.a-last a[href]',
} as const

/** The paths Amazon sends a fetch to when it wants a sign-in or a robot check. */
const SIGN_IN_PATHS = ['/ap/signin', '/ap/mfa', '/ap/cvf', '/ax/claim']
const ROBOT_PATHS = ['/errors/validateCaptcha']

export type PageKind = 'sign-in' | 'robot-check' | 'buy-again' | 'search' | 'other'

const pathOf = (url: string | undefined): string => {
  if (url === undefined) return ''
  try {
    return new URL(url).pathname
  } catch {
    return ''
  }
}

/**
 * What a fetched page is: a sign-in, a robot check, Buy Again, search results or anything else.
 * `url` is the final URL after redirects, when known: Amazon's sign-in often arrives by one.
 */
export function pageKind(html: string, url?: string): PageKind {
  const path = pathOf(url)
  if (ROBOT_PATHS.some((p) => path.startsWith(p))) return 'robot-check'
  if (SIGN_IN_PATHS.some((p) => path.startsWith(p))) return 'sign-in'
  const doc = parseHtml(html)
  if (SELECTORS.robotCheck.some((s) => has(doc, s))) return 'robot-check'
  if (SELECTORS.signIn.some((s) => has(doc, s))) return 'sign-in'
  if (has(doc, SELECTORS.buyAgainPage)) return 'buy-again'
  if (has(doc, SELECTORS.searchPage)) return 'search'
  return 'other'
}

/** Whether a page is Amazon asking the owner for something: the reading stops at once. */
export const wantsOwner = (kind: PageKind): boolean => kind === 'sign-in' || kind === 'robot-check'

// --- What the parsers share -----------------------------------------------------------------

/** A currency's minor digits: 2 for USD, 0 for JPY. */
export const minorDigits = (currency: string): number => {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    )
  } catch {
    return 2
  }
}

/**
 * A price as the page writes it ("$12.99", "12,99 €", "£1,299.00", "¥1,280") in minor units of
 * the store's currency, or null when it isn't one. A separator followed by exactly two digits at
 * the end is the decimal one; every other separator groups thousands.
 */
export function parsePrice(raw: string, currency: string): number | null {
  const digits = raw.replace(/[^\d.,]/g, '')
  if (!/\d/.test(digits)) return null
  const m = /^(.*?)[.,](\d{2})$/.exec(digits)
  const whole = (m === null ? digits : (m[1] ?? '')).replace(/[.,]/g, '')
  const cents = m === null ? 0 : Number(m[2])
  if (whole !== '' && !/^\d+$/.test(whole)) return null
  const value = Number(whole === '' ? '0' : whole) + cents / 100
  if (!Number.isFinite(value) || value <= 0 || value > 1_000_000) return null
  return Math.round(value * 10 ** minorDigits(currency))
}

/** An ASIN, or null: ten capital letters and digits. */
export const asinOf = (value: string | null): string | null => {
  const v = (value ?? '').trim().toUpperCase()
  return /^[A-Z0-9]{10}$/.test(v) ? v : null
}

/** Page text the portal keeps (a product's name): one line, at most `most` characters. */
export const cutText = (value: string, most: number): string => {
  const one = value.replace(/\s+/g, ' ').trim()
  return one.length <= most ? one : `${one.slice(0, most - 1).trimEnd()}…`
}

/** A picture's address, when it is an absolute https one. */
export const imageOf = (el: Element | null): string | null => {
  const src = el === null ? null : (attr(el, 'src') ?? attr(el, 'data-src'))
  return src?.startsWith('https://') === true ? src : null
}

/** The price an element shows, in minor units: its first price that isn't a list price. */
function priceIn(el: Element, currency: string): number | null {
  for (const p of all(el, SELECTORS.price)) {
    if ((attr(p, 'class') ?? '').split(/\s+/).includes('a-text-price')) continue
    const minor = parsePrice(text(first(p, SELECTORS.priceText)), currency)
    if (minor !== null) return minor
  }
  return null
}

/** "4.5 out of 5 stars" (or "4,5 von 5 Sternen") as 4.5; null when it isn't one. */
const starsOf = (raw: string): number | null => {
  const m = /^(\d(?:[.,]\d)?)/.exec(raw.trim())
  const n = m === null ? NaN : Number((m[1] ?? '').replace(',', '.'))
  return Number.isFinite(n) && n >= 0 && n <= 5 ? n : null
}

/** "(1,234)", "1.2K", "87" as a count; null when it isn't one. */
const countOf = (raw: string): number | null => {
  const m = /^\(?\s*([\d.,]+)\s*([KkMm])?\s*\)?$/.exec(raw.trim())
  if (m === null) return null
  const unit = (m[2] ?? '').toLowerCase()
  const digits = m[1] ?? ''
  const n = unit === '' ? Number(digits.replace(/[.,]/g, '')) : Number(digits.replace(',', '.'))
  if (!Number.isFinite(n)) return null
  return Math.round(n * (unit === 'k' ? 1_000 : unit === 'm' ? 1_000_000 : 1))
}

/** One search result, as the page showed it. Names are page text: untrusted, cut short. */
export interface SearchResult {
  asin: string
  name: string
  priceMinor: number | null
  rating: number | null
  ratings: number | null
  /** The picture's address on Amazon's picture host, or null. */
  imageSrc: string | null
  sponsored: boolean
}

/** The most characters of page text kept for a product's name. */
export const NAME_CHARS = 120

/**
 * The results on a search page, in the page's order, one per ASIN, or null when the page isn't
 * a search page. Prices are read in the store's currency.
 */
export function parseSearch(html: string, currency: string): SearchResult[] | null {
  const doc = parseHtml(html)
  const slot = first(doc, SELECTORS.searchPage)
  if (slot === null) return null
  const out: SearchResult[] = []
  const seen = new Set<string>()
  for (const card of all(slot, SELECTORS.searchCard)) {
    const asin = asinOf(attr(card, 'data-asin'))
    if (asin === null || seen.has(asin)) continue
    const name = SELECTORS.searchName.map((s) => text(first(card, s))).find((n) => n !== '')
    if (name === undefined) continue
    seen.add(asin)
    const classes = (attr(card, 'class') ?? '').split(/\s+/)
    out.push({
      asin,
      name: cutText(name, NAME_CHARS),
      priceMinor: priceIn(card, currency),
      rating: starsOf(text(first(card, SELECTORS.searchStars))),
      ratings: countOf(text(first(card, SELECTORS.searchRatings))),
      imageSrc: imageOf(first(card, SELECTORS.searchImage)),
      sponsored: classes.includes('AdHolder') || has(card, SELECTORS.searchSponsored),
    })
  }
  return out
}

/** One product on the Buy Again page, with today's price. */
export interface BuyAgainProduct {
  asin: string
  name: string
  /** The price now in minor units of the store's currency, or null when the page showed none. */
  priceMinor: number | null
  inStock: boolean
  imageSrc: string | null
}

/**
 * The products on a Buy Again page, one per ASIN, and the next page's path when the page has
 * one; null when the page isn't a Buy Again page.
 */
export function parseBuyAgain(
  html: string,
  currency: string,
): { products: BuyAgainProduct[]; next: string | null } | null {
  const doc = parseHtml(html)
  const grid = first(doc, SELECTORS.buyAgainPage)
  if (grid === null) return null
  const products: BuyAgainProduct[] = []
  const seen = new Set<string>()
  for (const cell of all(grid, SELECTORS.buyAgainCell)) {
    const info = first(cell, SELECTORS.buyAgainAsin)
    const asin =
      asinOf(info === null ? null : attr(info, 'data-asin')) ??
      asinOf((attr(cell, 'id') ?? '').replace(/^gridCell-/, ''))
    if (asin === null || seen.has(asin)) continue
    const name = SELECTORS.buyAgainName.map((s) => text(first(cell, s))).find((n) => n !== '')
    if (name === undefined) continue
    seen.add(asin)
    products.push({
      asin,
      name: cutText(name, NAME_CHARS),
      priceMinor: priceIn(cell, currency),
      inStock: has(cell, SELECTORS.buyAgainInStock),
      imageSrc: imageOf(first(cell, SELECTORS.buyAgainImage)),
    })
  }
  const href = attr(first(doc, SELECTORS.nextPage) ?? grid, 'href')
  // A path on the same store only: never another host, nor a protocol-relative address.
  // A URL parser reads "/\host" as "//host", so a backslash second is another host too.
  const next = href !== null && /^\/(?![/\\])/.test(href) ? href : null
  return { products, next }
}

export { first, text }
