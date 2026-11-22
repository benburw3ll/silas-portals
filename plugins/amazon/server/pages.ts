// Reads the Amazon pages the owner's own browser fetched (ADR-0051). Pure: no ctx, no I/O. The
// HTML comes in, the few facts the portal keeps come out, and the page is dropped by the caller:
// never stored, never logged. A fetch of the orders list gets empty placeholders that Amazon's
// scripts fill in later, so that one page is read after the browser drew it (ADR-0052); an
// order's details page, Buy Again and search results arrive whole by a plain fetch.
//
// The HTML is input a stranger can shape: nothing in it runs, no value from it becomes a path,
// a host or a table name, every text read is cut short, and a card the reader doesn't know is
// counted as not understood, never guessed at.
//
// Every selector is in this one table, a comment per page shape. Class names with a build hash
// in them (`_YnV5L_…`) are never used: they change with every Amazon release. When Amazon
// changes a page, this table is the one place to fix, and the fixtures under fixtures/pages/
// (hand-written in the pages' shape, invented products only) pin what it reads.
import type { OrderStatus } from '../contract.ts'
import { isOrderId } from './cart.ts'
import { calendarDay, statusDay } from './days.ts'
import { all, attr, first, has, parseHtml, text, within, type Element } from './html.ts'

export const SELECTORS = {
  // The orders list (/your-orders/orders) as the owner's browser drew it (ADR-0052). Fetched,
  // each card is one empty `div.csd-encrypted-sensitive` that Amazon's scripts fill in.
  ordersPage: ['div.js-yo-main-content', 'section.your-orders-content-container'],
  orderCard: 'div.order-card',
  // A card's header: "Order placed" and "Total", each a label and its value, and the order's id
  // (its label is `.a-text-caps` too); the link to its details carries the id in `orderID`.
  orderHeaderItem: 'li.order-header__header-list-item',
  orderHeaderLabel: 'span.a-text-caps',
  orderHeaderValue: 'span.a-size-base',
  orderIdBox: 'div.yohtmlc-order-id',
  orderIdText: 'span.a-color-secondary',
  orderLinks: 'li.yohtmlc-order-level-connections',
  // One shipment of a card (two for an order sent in two): its status in Amazon's words, and
  // the line under it, which holds the status when the first line names a delivery service.
  shipment: 'div.delivery-box',
  shipmentPrimary: '.delivery-box__primary-text',
  shipmentSecondary: '.delivery-box__secondary-text',
  // A shipment's products, in one of three layouts: a list (`item-box`, a title link), a grid
  // of pictures (`yo-enhanced-grid-cell`: the name only in the picture's alt text, a quantity
  // badge only above 1, and some with no product link but the ASIN in the link's `ingressAsin`)
  // and a carousel (`a-carousel-card`, a title link).
  orderItem: ['div.item-box', 'div.yo-enhanced-grid-cell', 'li.a-carousel-card'],
  orderItemTitle: ['div.yohtmlc-product-title', 'div.yo-enhanced-title'],
  orderItemQuantity: 'span.product-image__qty',
  // An order's details page (/your-orders/order-details?orderID=…), whole by a plain fetch: its
  // blocks are named by `data-component`. The address, payment and tracking blocks are never read.
  detailsOrderId: '[data-component=orderId]',
  detailsOrderDate: '[data-component=orderDate]',
  detailsItem: '[data-component=purchasedItems]',
  detailsItemTitle: '[data-component=itemTitle]',
  detailsItemImage: '[data-component=itemImage]',
  detailsQuantity: '[data-component=quantity]',
  detailsUnitPrice: '[data-component=unitPrice]',
  detailsCharges: '[data-component=chargeSummary]',
  detailsChargeRow: 'div.od-line-item-row',
  detailsChargeLabel: '.od-line-item-row-label',
  detailsChargeValue: '.od-line-item-row-content',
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

export type PageKind =
  'sign-in' | 'robot-check' | 'buy-again' | 'search' | 'orders' | 'order-details' | 'other'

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
  if (has(doc, SELECTORS.detailsOrderId)) return 'order-details'
  if (isOrdersPage(doc)) return 'orders'
  return 'other'
}

const isOrdersPage = (doc: ReturnType<typeof parseHtml>): boolean =>
  SELECTORS.ordersPage.some((s) => has(doc, s)) || has(doc, SELECTORS.orderCard)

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

// --- Orders ---------------------------------------------------------------------------------

/** The most order cards read from one list page (Amazon shows 10), and products per order. */
export const MAX_ORDER_CARDS = 30
export const MAX_ORDER_ITEMS = 60
/** The most characters of a product's name kept from an order page. */
export const ORDER_NAME_CHARS = 200

/** The elements of a list that no other element of it holds: nested look-alikes are dropped. */
function outermost(els: readonly Element[]): Element[] {
  const set = new Set(els)
  return els.filter((el) => !within(el, set))
}

/** Each selector's matches under `root`, once each, in the order found, outermost only. */
const unitsOf = (root: Element, selectors: readonly string[], most: number): Element[] =>
  outermost([...new Set(selectors.flatMap((s) => all(root, s)))].slice(0, most))

/** A product link's ASIN: `/dp/<ASIN>`, `/gp/product/<ASIN>`, or the `ingressAsin` query value. */
const DP = /\/(?:dp|gp\/product)\/([A-Za-z0-9]{10})(?=[/?#]|$)/
function asinFromHref(href: string | null): string | null {
  if (href === null) return null
  const cut = href.slice(0, 2000)
  const m = DP.exec(cut)
  if (m !== null) return asinOf(m[1] ?? null)
  try {
    return asinOf(new URL(cut, 'https://page.invalid').searchParams.get('ingressAsin'))
  } catch {
    return null
  }
}

/** The first ASIN any link under `root` names, or null. */
function firstAsin(root: Element | null): string | null {
  if (root === null) return null
  for (const a of all(root, 'a[href]').slice(0, 20)) {
    const asin = asinFromHref(attr(a, 'href'))
    if (asin !== null) return asin
  }
  return null
}

/** An order id in a line of text, checked against its shape, or null. */
const ORDER_ID_IN = /(?:\d{3}|D\d{2})-\d{7}-\d{7}/
const orderIdIn = (line: string): string | null => {
  const id = ORDER_ID_IN.exec(line.slice(0, 100))?.[0]
  return id !== undefined && isOrderId(id) ? id : null
}

/** A details link's `orderID` value, checked against its shape, or null. */
function orderIdFromHref(href: string | null): string | null {
  if (href === null) return null
  try {
    const id = new URL(href.slice(0, 2000), 'https://page.invalid').searchParams.get('orderID')
    return id !== null && isOrderId(id) ? id : null
  } catch {
    return null
  }
}

/** A quantity a page writes ("2", "Qty: 2"): a whole number from 1 to 999, or null. */
function quantityOf(line: string): number | null {
  const m = /\d{1,4}/.exec(line.slice(0, 40))
  const n = m === null ? NaN : Number(m[0])
  return Number.isInteger(n) && n >= 1 && n <= 999 ? n : null
}

/** Where one shipment stands, from a line in Amazon's words, and the day it names. */
export interface ShipmentStatus {
  status: Exclude<OrderStatus, 'unknown'>
  day: string | null
}

/**
 * A shipment's status from one of its lines, in English, or null when the line says none the
 * reader knows ("Same-Day delivery" names a service, not where it stands). The day is the one
 * the line names, near `today`: when it is expected, or when it came.
 */
export function shipmentStatus(line: string, today: string): ShipmentStatus | null {
  const l = line.slice(0, 200).toLowerCase()
  if (/\bcancell?ed\b/.test(l)) return { status: 'cancelled', day: null }
  if (/\b(?:returned|refunded|return (?:complete|started|received)|refund issued)\b/.test(l)) {
    return { status: 'returned', day: null }
  }
  if (/\b(?:not yet shipped|preparing for shipment|preparing to ship)\b/.test(l)) {
    return { status: 'ordered', day: statusDay(l, today, true) }
  }
  if (/\bout for delivery\b/.test(l)) return { status: 'out-for-delivery', day: today }
  if (/\bdelivered\b/.test(l)) return { status: 'delivered', day: statusDay(l, today, false) }
  if (/\b(?:arriving|arrives|expected|shipped|on the way|in transit|delayed)\b/.test(l)) {
    return { status: 'shipped', day: statusDay(l, today, true) }
  }
  if (/\b(?:ordered|order placed)\b/.test(l)) return { status: 'ordered', day: null }
  return null
}

/** One product of a listed order, as its card showed it. */
export interface ListedItem {
  asin: string
  /** The title's text, or the picture's alt text in the grid layout; null when neither. */
  name: string | null
  imageSrc: string | null
  /** The quantity badge's number (shown only above 1), or null when the card shows none. */
  quantity: number | null
}

/** One order as its card on the list showed it. */
export interface ListedOrder {
  orderId: string
  /** The day it was placed, from the header; null when the header's words aren't read. */
  day: string | null
  totalMinor: number | null
  status: Exclude<OrderStatus, 'unknown'>
  expectedDay: string | null
  deliveredDay: string | null
  items: ListedItem[]
}

/** A list page as read: its cards, the orders understood, and how many cards were not. */
export interface OrderList {
  cards: number
  orders: ListedOrder[]
  /** Cards in a shape the reader doesn't know: never written, only counted. */
  unknown: number
}

/** A card's order id: the header's, the details link's, both the same when both are there. */
function cardOrderId(card: Element): string | null {
  const box = first(card, SELECTORS.orderIdBox)
  const fromText =
    box === null
      ? null
      : (all(box, SELECTORS.orderIdText)
          .filter((s) => !(attr(s, 'class') ?? '').split(/\s+/).includes('a-text-caps'))
          .map((s) => orderIdIn(text(s, 100)))
          .find((id) => id !== null) ?? null)
  const links = first(card, SELECTORS.orderLinks)
  const fromLink =
    links === null
      ? null
      : (all(links, 'a[href]')
          .slice(0, 10)
          .map((a) => orderIdFromHref(attr(a, 'href')))
          .find((id) => id !== null) ?? null)
  if (fromText !== null && fromLink !== null && fromText !== fromLink) return null
  return fromText ?? fromLink
}

/** One product of a card, or null when it names no ASIN or its badge isn't a number. */
function listedItem(unit: Element): ListedItem | null {
  const asin = firstAsin(unit)
  if (asin === null) return null
  const badge = first(unit, SELECTORS.orderItemQuantity)
  const quantity = badge === null ? null : quantityOf(text(badge, 40))
  if (badge !== null && quantity === null) return null
  const img = first(unit, 'img')
  const title = SELECTORS.orderItemTitle
    .map((s) => text(first(unit, s), ORDER_NAME_CHARS * 2))
    .find((t) => t !== '')
  const name =
    title ?? (img === null ? '' : (attr(img, 'alt') ?? '').slice(0, ORDER_NAME_CHARS * 2))
  return {
    asin,
    name: name.trim() === '' ? null : cutText(name, ORDER_NAME_CHARS),
    imageSrc: imageOf(img),
    quantity,
  }
}

/** The whole order's status from its shipments: open while any is on its way. */
function orderStatus(ships: readonly ShipmentStatus[]): {
  status: ListedOrder['status']
  expectedDay: string | null
  deliveredDay: string | null
} {
  const every = (s: ShipmentStatus['status']) => ships.every((x) => x.status === s)
  if (every('cancelled')) return { status: 'cancelled', expectedDay: null, deliveredDay: null }
  if (every('returned')) return { status: 'returned', expectedDay: null, deliveredDay: null }
  const open = ships.filter(
    (x) => x.status === 'ordered' || x.status === 'shipped' || x.status === 'out-for-delivery',
  )
  const days = (list: readonly ShipmentStatus[]) =>
    list
      .map((x) => x.day)
      .filter((d): d is string => d !== null)
      .sort()
  if (open.length === 0) {
    const came = ships.filter((x) => x.status === 'delivered')
    return {
      status: came.length > 0 ? 'delivered' : 'returned',
      expectedDay: null,
      deliveredDay: days(came).at(-1) ?? null,
    }
  }
  const status = open.some((x) => x.status === 'out-for-delivery')
    ? 'out-for-delivery'
    : open.some((x) => x.status === 'shipped')
      ? 'shipped'
      : 'ordered'
  return { status, expectedDay: days(open)[0] ?? null, deliveredDay: null }
}

/** One card, or null when any part of it is in a shape the reader doesn't know. */
function listedOrder(card: Element, today: string, currency: string): ListedOrder | null {
  const orderId = cardOrderId(card)
  if (orderId === null) return null
  let day: string | null = null
  let totalMinor: number | null = null
  for (const li of all(card, SELECTORS.orderHeaderItem).slice(0, 10)) {
    const label = text(first(li, SELECTORS.orderHeaderLabel), 60).toLowerCase()
    const value = text(first(li, SELECTORS.orderHeaderValue), 100)
    if (label === 'order placed') day = calendarDay(value)
    else if (label === 'total') totalMinor = parsePrice(value, currency)
  }
  const boxes = unitsOf(card, [SELECTORS.shipment], 10)
  if (boxes.length === 0) return null
  const ships: ShipmentStatus[] = []
  const items = new Map<string, ListedItem>()
  for (const box of boxes) {
    const ship =
      shipmentStatus(text(first(box, SELECTORS.shipmentPrimary), 200), today) ??
      shipmentStatus(text(first(box, SELECTORS.shipmentSecondary), 200), today)
    if (ship === null) return null
    ships.push(ship)
    const units = unitsOf(box, SELECTORS.orderItem, MAX_ORDER_ITEMS + 1)
    if (units.length === 0 || units.length > MAX_ORDER_ITEMS) return null
    for (const unit of units) {
      const item = listedItem(unit)
      if (item === null) return null
      const had = items.get(item.asin)
      // The same product in two shipments: one line, its badges added.
      items.set(
        item.asin,
        had === undefined
          ? item
          : {
              ...had,
              name: had.name ?? item.name,
              imageSrc: had.imageSrc ?? item.imageSrc,
              quantity: (had.quantity ?? 1) + (item.quantity ?? 1),
            },
      )
    }
  }
  if (items.size > MAX_ORDER_ITEMS) return null
  return { orderId, day, totalMinor, ...orderStatus(ships), items: [...items.values()] }
}

/**
 * The orders on a list page, as the browser drew it, in the page's order (newest first), or null
 * when the page isn't the orders list. `today` is the owner's day, for the days a status names;
 * prices are read in the store's currency. A card the reader doesn't know whole (no order id of
 * the known shape, a shipment whose status it can't read, a product with no ASIN) is counted in
 * `unknown` and left out: never a half-read order.
 */
export function parseOrderList(
  html: string,
  opts: { today: string; currency: string },
): OrderList | null {
  const doc = parseHtml(html)
  if (!isOrdersPage(doc)) return null
  const cards = outermost(all(doc, SELECTORS.orderCard).slice(0, MAX_ORDER_CARDS * 2)).slice(
    0,
    MAX_ORDER_CARDS,
  )
  const orders: ListedOrder[] = []
  const seen = new Set<string>()
  let unknown = 0
  for (const card of cards) {
    const order = listedOrder(card, opts.today, opts.currency)
    if (order === null || seen.has(order.orderId)) {
      unknown += 1
      continue
    }
    seen.add(order.orderId)
    orders.push(order)
  }
  return { cards: cards.length, orders, unknown }
}

/** One product on an order's details page. */
export interface DetailItem {
  asin: string
  name: string | null
  quantity: number
  /** The price of one in minor units of the store's currency, or null when none is shown. */
  unitPriceMinor: number | null
  imageSrc: string | null
}

/** An order's details page as read. Never its address, payment, recipient or tracking blocks. */
export interface OrderDetails {
  orderId: string
  day: string | null
  totalMinor: number | null
  items: DetailItem[]
}

/**
 * An order's details page: its id, the day it was placed, its grand total and each product with
 * its quantity and price of one. Null when the page isn't one, or any product on it is in a shape
 * the reader doesn't know (no ASIN, a quantity that isn't a number).
 */
export function parseOrderDetails(html: string, currency: string): OrderDetails | null {
  const doc = parseHtml(html)
  const orderId = orderIdIn(text(first(doc, SELECTORS.detailsOrderId), 100))
  if (orderId === null) return null
  const blocks = outermost(all(doc, SELECTORS.detailsItem).slice(0, MAX_ORDER_ITEMS * 2))
  if (blocks.length === 0 || blocks.length > MAX_ORDER_ITEMS) return null
  const items = new Map<string, DetailItem>()
  for (const block of blocks) {
    const title = first(block, SELECTORS.detailsItemTitle)
    const asin = firstAsin(title) ?? firstAsin(first(block, SELECTORS.detailsItemImage))
    if (asin === null) return null
    // Amazon leaves the quantity empty for one.
    const said = text(first(block, SELECTORS.detailsQuantity), 40)
    const quantity = said === '' ? 1 : quantityOf(said)
    if (quantity === null) return null
    const priceBox = first(block, SELECTORS.detailsUnitPrice)
    const unitPriceMinor =
      priceBox === null
        ? null
        : parsePrice(text(first(priceBox, SELECTORS.priceText), 60), currency)
    const name = text(title, ORDER_NAME_CHARS * 2)
    const had = items.get(asin)
    items.set(asin, {
      asin,
      name: had?.name ?? (name === '' ? null : cutText(name, ORDER_NAME_CHARS)),
      quantity: (had?.quantity ?? 0) + quantity,
      unitPriceMinor: had?.unitPriceMinor ?? unitPriceMinor,
      imageSrc: had?.imageSrc ?? imageOf(first(block, 'img')),
    })
  }
  let totalMinor: number | null = null
  const charges = first(doc, SELECTORS.detailsCharges)
  for (const row of charges === null ? [] : all(charges, SELECTORS.detailsChargeRow).slice(0, 20)) {
    if (!/\bgrand total\b/i.test(text(first(row, SELECTORS.detailsChargeLabel), 60))) continue
    totalMinor = parsePrice(text(first(row, SELECTORS.detailsChargeValue), 60), currency)
  }
  return {
    orderId,
    day: calendarDay(text(first(doc, SELECTORS.detailsOrderDate), 100)),
    totalMinor,
    items: [...items.values()],
  }
}

export { first, text }
