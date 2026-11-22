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
import { attr, first, has, parseHtml, text, type Element } from './html.ts'

export const SELECTORS = {
  // Amazon's sign-in, its one-time code and its account check: the portal never goes past one.
  signIn: ['form[name=signIn]', 'input#ap_email', 'input#ap_password', 'form#auth-mfa-form'],
  // The robot check ("enter the characters you see"): never solved, never retried at once.
  robotCheck: ['form[action^=/errors/validateCaptcha]', 'input#captchacharacters'],
  // Buy Again (/gp/buyagain): the grid of products the owner bought before, drawn on the server.
  buyAgainPage: 'div.alm-grid-desktop-grid-container',
  // Search results (/s?k=…): the result list, drawn on the server.
  searchPage: 'div.s-main-slot',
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
const minorDigits = (currency: string): number => {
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

export { first, text }
