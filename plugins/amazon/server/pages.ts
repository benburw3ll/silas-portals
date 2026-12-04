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
import { isAlmBrand, isOrderId } from './cart.ts'
import { addDays, calendarDay, statusDay } from './days.ts'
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
  // and a carousel (`a-carousel-card`, a title link). A grocery card is a grid card with a
  // `div.brand-info-box` (the store's logo) after its shipment; a same-day service's cards link
  // a storefront (`ingressAction`, `ingressAsin`) and may name no product at all, and its badge
  // may be a weight ("0.5"): one line, sold by weight.
  orderItem: ['div.item-box', 'div.yo-enhanced-grid-cell', 'li.a-carousel-card'],
  orderItemTitle: ['div.yohtmlc-product-title', 'div.yo-enhanced-title'],
  orderItemQuantity: 'span.product-image__qty',
  // The list's time filter and pager (#1038). The filter is a `select` (id `time-filter`, in
  // `form.js-time-filter-form`; the nav bar has a select of its own) whose options name a span
  // of time; the pager after the last card has `li.a-selected` for the page shown and `li.a-last`
  // holding a link while a next page exists (on the last page it holds none: inferred). Only the
  // select's name, its options' values and those two items are read: no address on the page is
  // ever followed.
  timeFilter: ['select#time-filter', 'form.js-time-filter-form select'],
  timeFilterOption: 'option[value]',
  pager: 'ul.a-pagination',
  pagerShown: 'li.a-selected',
  pagerNext: 'li.a-last a',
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
  // Where a shipment stands, on the details page (#1091): one block per shipment, its lines each
  // an `od-status-message` (the first a heading, the second a row under it), in the words the
  // list's card uses. The tracking link beside them is never read.
  detailsShipmentStatus: '[data-component=shipmentStatus]',
  detailsStatusLine: '.od-status-message',
  // The details page's second layout (grocery and same-day orders): every block named `ufpo-…`,
  // all of it inside a `div.hide` the page's scripts show (read anyway). One table of products:
  // a header row, then a row per product with its picture (no link), its name's link, a quantity
  // column (empty for one), a weight column (a thing sold by weight), the price paid, and under a
  // substituted or missing product a status box. A carousel repeats them with a quantity bubble.
  // The "buy it again" widget, the ads, the address, the delivery notes and payment are never
  // read. The id and the day sit in two small grey lines above the charges.
  detailsUfpoPage: ['div.ufpo-order-details-page-only', 'div.ufpo-item-list-table'],
  ufpoTable: 'div.ufpo-item-list-table',
  // A product's row; the header row is `a-spacing-small`, so it never matches.
  ufpoRow: 'div.a-spacing-top-base.a-grid-center',
  ufpoImage: 'div.ufpo-item-image-column img',
  ufpoLink: 'a.a-text-normal',
  // The quantity column; the weight column has `a-text-center` too and is told apart in code.
  ufpoCenter: 'div.a-text-center',
  ufpoWeight: 'div.ufpo-item-weight-column',
  ufpoPrice: 'div.a-text-left.a-span-last',
  ufpoStatus: 'div.ufpo-item-status',
  ufpoBubbleItem: 'li.ufpo-carousel-item',
  ufpoBubble: 'span.line-item-quantity-bubble',
  ufpoSection: 'div.ufpo-order-details-page-only',
  ufpoCharges: 'dl.ufpo-charge-breakdown',
  ufpoChargeRow: 'div.a-row',
  ufpoChargeLabel: 'dt',
  ufpoChargeValue: 'dd',
  ufpoNotes: 'span.a-color-tertiary',
  // The second layout's status (#1091): two lines at the top, the first often a delivery
  // service's name, the second where the order stands.
  ufpoStatusPrimary: '#ufpo-order-status-primary',
  ufpoStatusSecondary: '#ufpo-order-status-secondary',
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
  // The regular price (#1040): a `.a-text-price` beside the price now ("List: $19.99"), struck
  // through. A price per unit ("($4.25/count)") wears the same class and is told apart in code.
  searchListPrice: 'span.a-price.a-text-price',
  // The deal badge and a coupon line. Their words were never recorded on a real page: these are
  // Amazon's usual badge classes, and only deal-like words are kept (a "Best Seller" badge isn't).
  searchDeal: ['span.a-badge-text', 'span.s-coupon-unclipped'],
  searchDelivery: 'div.udm-primary-delivery-message',
  // A product's own page (/dp/<ASIN>, #1040), whole by a plain fetch. Written from Amazon's
  // well-known public product page: no real page was saved, so every selector below is
  // unverified on a real page (product-page.ts reads them; fixtures/pages/product.html pins them).
  productPage: ['span#productTitle', 'div#dp-container'],
  productTitle: 'span#productTitle',
  // "About this item": one `li` per line; a hidden one (`aok-hidden`) is skipped in code.
  productAbout: 'div#feature-bullets li',
  // "Visit the Example Store" or "Brand: Example" under the name.
  productByline: 'a#bylineInfo',
  // The buy box's price block, by its names over the years; the price now is its first
  // `span.a-price` that isn't struck, and the regular price its "List Price" (`basisPrice`).
  productBuyBox: [
    'div#corePriceDisplay_desktop_feature_div',
    'div#corePrice_feature_div',
    'div#corePrice_desktop',
  ],
  productBasis: 'span.basisPrice span.a-offscreen',
  productListPrice: 'span.a-price.a-text-price',
  // The deal badge ("Limited time deal"), else the saving in percent ("-23%").
  productDeal: ['div#dealBadge_feature_div span.a-badge-text', 'span.savingsPercentage'],
  productStars: 'span#acrPopover span.a-icon-alt',
  productStarsBox: 'span#acrPopover',
  productRatings: 'span#acrCustomerReviewText',
  productAvailability: 'div#availability',
  productAddToCart: 'input#add-to-cart-button',
  productDelivery: [
    'div#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE',
    'div#mir-layout-DELIVERY_BLOCK',
  ],
  // Where things go ("Deliver to <name> - <city> <postcode>"): the buy box's and the header's
  // location blocks, and the whole header bar. Taken out of the page before anything is read.
  productLocation: [
    '#nav-belt',
    '#glow-ingress-block',
    '#nav-global-location-popover-link',
    '#contextualIngressPt',
  ],
  // The coupon, Subscribe & Save and the sizes (#1163), written the same way: from Amazon's
  // well-known public product page, no real page saved, so every one is unverified on a real page
  // (fixtures/pages/product-kibble.html pins them). Each has a second reading from the page's
  // visible words in productColumns (product-page.ts), so a renamed block doesn't lose the field.
  // The product's own columns, the only place those word readings look: never the carousels of
  // other products below them. The seller's own words (the name, "About this item", the overview
  // and the description) leave the tree before them, so a seller's text can't pose as a coupon.
  productColumns: ['div#centerCol', 'div#desktop_buybox', 'div#buybox'],
  productSellerText: [
    'span#productTitle',
    'a#bylineInfo',
    'div#feature-bullets',
    'div#productOverview_feature_div',
    'div#productDescription',
  ],
  // The clip coupon under the price ("Apply $2.00 coupon", "Save 15% with coupon"): the promotion
  // line, the coupon's own badge row, and its checkbox's label. A block counts only when its words
  // say "coupon" (or "voucher", as the UK store says).
  productCoupon: [
    'div#promoPriceBlockMessage_feature_div',
    'div#couponBadgeRegularVpc',
    'label[id^=couponText]',
  ],
  // Subscribe & Save's row in the buy box ("Subscribe & Save: $23.74 … Save 5%"), counted only when
  // its words say "subscribe". Its price is the row's first price that isn't struck.
  productSubscribe: ['div#snsAccordionRowMiddle', 'div#sns-base-price'],
  // The size picker: the inline swatches (one `li` per size, its ASIN in `data-asin`), the older
  // swatches (`li#size_name_<n>`, the ASIN in `data-defaultasin` or `data-dp-url`) and the
  // dropdown (`option`s valued "<n>,<ASIN>"). Its choices are found by those attributes, with no
  // class; then a choice's name box, its price box, and the marks of the size the page shows.
  productSizes: [
    'div#inline-twister-expander-content-size_name',
    'div#variation_size_name',
    'select#native_dropdown_selected_size_name',
  ],
  productSizeOption: [
    '[data-asin]',
    '[data-defaultasin]',
    '[data-dp-url]',
    'li[id^=size_name_]',
    'option',
  ],
  productSizeLabel: [
    'span.swatch-title-text-display',
    'div.twisterTextDiv',
    'span.swatch-title-text',
  ],
  productSizePrice: 'p.twisterSwatchPrice',
  productSizeChosen: [
    '[data-initiallyselected=true]',
    '.a-button-selected',
    '.swatchSelect',
    '.dropdownSelect',
    'option[selected]',
  ],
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
  // A cart (#1133). The main cart (/gp/cart/view.html) was seen on a real store, empty: its active
  // list `#sc-active-cart` holds one `div.sc-list-item` per product, whose data- attributes carry
  // the ASIN, the quantity, the price of one (a decimal), the title and the stock ("1" is out of
  // stock); Saved for later is `#sc-secondary-list` on the same page, its rows
  // `data-itemtype="saved"`, never read. Its subtotal ids were absent on the empty cart (expected
  // with items: unverified). A local-market store's own cart (/cart/localmarket?almBrandId=…) was
  // seen only empty, with no `#sc-active-cart` and a heading "Amazon Fresh Cart is Empty": its
  // rows were NOT seen, taken to be the same family, so without the active list a row is one
  // marked `data-itemtype="active"`.
  cartActive: '#sc-active-cart',
  cartRow: 'div.sc-list-item[data-asin]',
  cartActiveRow: '[data-itemtype=active][data-asin]',
  cartSaved: ['#sc-secondary-list', '[data-itemtype=saved]'],
  cartSubtotal: ['#sc-subtotal-amount-activecart', '#sc-subtotal-amount-buybox'],
  cartSubtotalPrice: '.a-price .a-offscreen',
  cartEmpty: 'h3.sc-your-amazon-cart-is-empty',
  // The local cart's empty heading has no class of its own: any h1 to h3 saying so.
  cartHeadings: ['h1', 'h2', 'h3'],
} as const

/** The paths Amazon sends a fetch to when it wants a sign-in or a robot check. */
const SIGN_IN_PATHS = ['/ap/signin', '/ap/mfa', '/ap/cvf', '/ax/claim']
const ROBOT_PATHS = ['/errors/validateCaptcha']

export type PageKind =
  | 'sign-in'
  | 'robot-check'
  | 'buy-again'
  | 'search'
  | 'orders'
  | 'order-details'
  | 'product'
  | 'cart'
  | 'other'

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
  // A cart's own blocks (`sc-…`) are on no other page: before the pages a cart may hold a tile of.
  if (isCartList(doc)) return 'cart'
  if (has(doc, SELECTORS.buyAgainPage)) return 'buy-again'
  if (has(doc, SELECTORS.searchPage)) return 'search'
  if (has(doc, SELECTORS.detailsOrderId)) return 'order-details'
  if (SELECTORS.detailsUfpoPage.some((s) => has(doc, s))) return 'order-details'
  if (isOrdersPage(doc)) return 'orders'
  if (SELECTORS.productPage.some((s) => has(doc, s))) return 'product'
  // A heading's words only after every other kind: another page's cart box may say them too.
  if (emptyHeading(doc)) return 'cart'
  return 'other'
}

const isOrdersPage = (doc: ReturnType<typeof parseHtml>): boolean =>
  SELECTORS.ordersPage.some((s) => has(doc, s)) || has(doc, SELECTORS.orderCard)

/** Whether a page holds a cart's own list, a row of one, or its empty heading. */
const isCartList = (doc: ReturnType<typeof parseHtml>): boolean =>
  has(doc, SELECTORS.cartActive) ||
  has(doc, SELECTORS.cartRow) ||
  has(doc, SELECTORS.cartActiveRow) ||
  has(doc, SELECTORS.cartEmpty)

/** A heading that says the cart is empty ("Amazon Fresh Cart is Empty"), in English. */
const CART_EMPTY = /\bcart is empty\b/i
const emptyHeading = (doc: ReturnType<typeof parseHtml>): boolean =>
  has(doc, SELECTORS.cartEmpty) ||
  SELECTORS.cartHeadings.some((h) =>
    all(doc, h)
      .slice(0, 20)
      .some((el) => CART_EMPTY.test(text(el, 120))),
  )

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
export function priceIn(el: Element, currency: string): number | null {
  for (const p of all(el, SELECTORS.price)) {
    if ((attr(p, 'class') ?? '').split(/\s+/).includes('a-text-price')) continue
    const minor = parsePrice(text(first(p, SELECTORS.priceText)), currency)
    if (minor !== null) return minor
  }
  return null
}

/** "4.5 out of 5 stars" (or "4,5 von 5 Sternen") as 4.5; null when it isn't one. */
export const starsOf = (raw: string): number | null => {
  const m = /^(\d(?:[.,]\d)?)/.exec(raw.trim())
  const n = m === null ? NaN : Number((m[1] ?? '').replace(',', '.'))
  return Number.isFinite(n) && n >= 0 && n <= 5 ? n : null
}

/** "(1,234)", "1.2K", "87" as a count; null when it isn't one. */
export const countOf = (raw: string): number | null => {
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
  /** The regular price, struck through above the price now, or null (#1040). */
  listMinor: number | null
  /** The card's deal words, cut to DEAL_CHARS, or null. Untrusted page text. */
  deal: string | null
  rating: number | null
  ratings: number | null
  /** The card's delivery line, cut to DELIVERY_CHARS, or null. Untrusted page text. */
  delivery: string | null
  /** The picture's address on Amazon's picture host, or null. */
  imageSrc: string | null
  sponsored: boolean
}

/** The most characters of page text kept for a product's name. */
export const NAME_CHARS = 120
/** The most characters kept of a deal's words, and of a delivery line (#1040). */
export const DEAL_CHARS = 40
export const DELIVERY_CHARS = 60

/** Words a deal badge or a coupon line says, in English; other badges ("Best Seller") aren't. */
const DEAL_WORDS = /\b(?:deals?|sale|save|savings|coupon|off)\b|%/i

/** An element's text as one cut line, or null when it has none. */
export const lineOf = (el: Element | null, most: number): string | null => {
  const t = text(el, most * 4)
  return t === '' ? null : cutText(t, most)
}

/** Words that name where a delivery goes ("Deliver to …", "Ships to …"), and a postcode. */
const WHERE_TO = /\b(?:deliver(?:s|y|ing)?|ship(?:s|ping)?|sends?)\s+to\b/i
// "00000", "1012", "100-0001": four digits or more in a row, or three, a dash and four. A year in
// a delivery line ("2026") drops its piece too: a place never gets through, a date may not.
const POSTCODE = /\d{3}-\d{4}|\d{4,}/

/**
 * A delivery line with its when and cost words only, never where it goes: split at a full stop,
 * a bar or a dot, each piece is cut where it starts naming a place ("Deliver to …"), a piece with
 * a postcode's shape (POSTCODE) is left out, and so is "Details"; then cut to DELIVERY_CHARS.
 * Null when nothing is left.
 */
export function deliveryOf(raw: string): string | null {
  const kept = raw
    .slice(0, DELIVERY_CHARS * 8)
    .split(/(?:\.(?=\s|$)|[|·•])+/)
    .map((piece) => {
      const at = piece.search(WHERE_TO)
      return (at === -1 ? piece : piece.slice(0, at)).trim()
    })
    .filter((piece) => piece !== '' && !POSTCODE.test(piece) && !/^details$/i.test(piece))
  return kept.length === 0 ? null : cutText(kept.join('. '), DELIVERY_CHARS)
}

/** An element's delivery line (deliveryOf), or null. */
export const deliveryIn = (el: Element | null): string | null =>
  deliveryOf(text(el, DELIVERY_CHARS * 8))

/**
 * The regular price beside the price now, in minor units: a `.a-text-price` that is struck
 * (`data-a-strike`), or whose line holds no "/" (a price per unit does), kept only when it is
 * above the price now. Null without a price now: a regular price alone says no saving.
 */
export function listPriceIn(
  el: Element,
  selector: string,
  nowMinor: number | null,
  currency: string,
): number | null {
  if (nowMinor === null) return null
  for (const p of all(el, selector).slice(0, 10)) {
    const parent = p.parentNode
    const line = parent !== null && 'tagName' in parent ? text(parent, 200) : ''
    if (attr(p, 'data-a-strike') !== 'true' && line.includes('/')) continue
    const minor = parsePrice(text(first(p, SELECTORS.priceText), 60), currency)
    if (minor !== null && minor > nowMinor) return minor
  }
  return null
}

/** The first deal-like words under `root` that the selectors find, cut short, or null. */
export function dealIn(
  root: Parameters<typeof all>[0],
  selectors: readonly string[],
): string | null {
  for (const s of selectors) {
    for (const found of all(root, s).slice(0, 10)) {
      const words = lineOf(found, DEAL_CHARS)
      if (words !== null && DEAL_WORDS.test(words)) return words
    }
  }
  return null
}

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
    const priceMinor = priceIn(card, currency)
    out.push({
      asin,
      name: cutText(name, NAME_CHARS),
      priceMinor,
      listMinor: listPriceIn(card, SELECTORS.searchListPrice, priceMinor, currency),
      deal: dealIn(card, SELECTORS.searchDeal),
      rating: starsOf(text(first(card, SELECTORS.searchStars))),
      ratings: countOf(text(first(card, SELECTORS.searchRatings))),
      delivery: deliveryIn(first(card, SELECTORS.searchDelivery)),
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

/**
 * A product link's ASIN: `/dp/<ASIN>`, `/gp/product/<ASIN>`, `/gp/aw/d/<ASIN>`, or the
 * `ingressAsin`, `asin` or `asins` query value (the first of a list).
 */
const DP = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Za-z0-9]{10})(?=[/?#]|$)/
export function asinFromHref(href: string | null): string | null {
  if (href === null) return null
  const cut = href.slice(0, 2000)
  const m = DP.exec(cut)
  if (m !== null) return asinOf(m[1] ?? null)
  try {
    const query = new URL(cut, 'https://page.invalid').searchParams
    for (const key of ['ingressAsin', 'asin', 'asins']) {
      const asin = asinOf((query.get(key) ?? '').split(',')[0] ?? null)
      if (asin !== null) return asin
    }
    return null
  } catch {
    return null
  }
}

/**
 * A product link's local-market store (`almBrandId`, #1131): a grocery card's links read
 * `/dp/<ASIN>?almBrandId=<id>&…&fpw=alm`. The raw value is URL-decoded (a `+` stays a `+`: it is
 * base64) and kept only in its shape (isAlmBrand); else null.
 */
const ALM_BRAND_IN = /[?&]almBrandId=([^&#]*)/
function almBrandFromHref(href: string | null): string | null {
  if (href === null) return null
  const raw = ALM_BRAND_IN.exec(href.slice(0, 2000))?.[1]
  if (raw === undefined || raw.length > 200) return null
  try {
    const brand = decodeURIComponent(raw)
    return isAlmBrand(brand) ? brand : null
  } catch {
    return null
  }
}

/** The first local-market store a link under `root` (or `root` itself) names, or null. */
function almBrandIn(root: Element | null): string | null {
  if (root === null) return null
  for (const a of [root, ...all(root, 'a[href]').slice(0, 20)]) {
    const brand = almBrandFromHref(attr(a, 'href'))
    if (brand !== null) return brand
  }
  return null
}

/** The first ASIN any link under `root` names, or its own or a child's `data-asin`, or null. */
function firstAsin(root: Element | null): string | null {
  if (root === null) return null
  for (const a of all(root, 'a[href]').slice(0, 20)) {
    const asin = asinFromHref(attr(a, 'href'))
    if (asin !== null) return asin
  }
  for (const el of [root, ...all(root, '[data-asin]').slice(0, 20)]) {
    const asin = asinOf(attr(el, 'data-asin'))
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

/** A link's `orderID` (or `orderId`) value, checked against its shape, or null. */
function orderIdFromHref(href: string | null): string | null {
  if (href === null) return null
  try {
    const query = new URL(href.slice(0, 2000), 'https://page.invalid').searchParams
    const id = query.get('orderID') ?? query.get('orderId')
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

/** Whether a quantity a page writes is a weight or a part ("0.5", "1,2 kg"): sold by weight. */
const isWeight = (line: string): boolean => /\d[.,]\d/.test(line.slice(0, 40))

/**
 * Why an order was left out, one word each: the log says it, and an order's not-read row keeps
 * it. Never page text. The list card's: `no-id`, `no-shipment`, `no-items`, `too-many`,
 * `duplicate`; `status` (a shipment's words the reader didn't know) only on rows kept before such
 * a card was read with its status unknown (#1034). The details page's: `no-id`,
 * `no-items`, `too-many`, `item-asin` (a product with no ASIN), `quantity`. The reader's:
 * `details-other` (a page of another kind), `details-failed`, `other-id`, `no-day`, `no-url`.
 */
export type UnreadReason =
  | 'no-id'
  | 'no-shipment'
  | 'status'
  | 'no-items'
  | 'too-many'
  | 'duplicate'
  | 'item-asin'
  | 'quantity'
  | 'details-other'
  | 'details-failed'
  | 'other-id'
  | 'no-day'
  | 'no-url'

/** An order left out: why, and its id and day when the page gave them. */
export interface LeftOut {
  reason: UnreadReason
  orderId: string | null
  day: string | null
}

/** Where one shipment stands, from a line in Amazon's words, and the day it names. */
export interface ShipmentStatus {
  status: Exclude<OrderStatus, 'unknown'>
  day: string | null
}

/**
 * How many days after an "Ordered on <day>" line with nothing else an order is taken as come.
 * A grocery order's card says "Delivered <day>" for some weeks, then only when it was placed.
 */
export const ORDERED_ON_DAYS = 7

/**
 * A shipment's status from one of its lines, in English, or null when the line says none the
 * reader knows ("Same-Day delivery" names a service, not where it stands). The day is the one
 * the line names, near `today`: when it is expected, or when it came.
 *
 * Two lines say an order came without the word (#1091, both seen on real cards): a delivery
 * note ("Your package was left near the front door or porch."), the day not known; and "Ordered
 * on <day>" as the whole status once that day is ORDERED_ON_DAYS back, since an order still
 * coming says when it arrives and one cancelled says so.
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
  if (/\b(?:package|parcel|order|item)s? (?:was|were) left\b/.test(l)) {
    return { status: 'delivered', day: null }
  }
  if (/\b(?:arriving|arrives|expected|shipped|on the way|in transit|delayed)\b/.test(l)) {
    return { status: 'shipped', day: statusDay(l, today, true) }
  }
  if (/\b(?:ordered|order placed)\b/.test(l)) {
    const on = /\bordered on\b/.test(l) ? statusDay(l, today, false) : null
    return on !== null && on <= addDays(today, -ORDERED_ON_DAYS)
      ? { status: 'delivered', day: null }
      : { status: 'ordered', day: null }
  }
  return null
}

/** One product of a listed order, as its card showed it. */
export interface ListedItem {
  asin: string
  /** The title's text, or the picture's alt text in the grid layout; null when neither. */
  name: string | null
  imageSrc: string | null
  /**
   * The quantity badge's number (shown only above 1), or null when the card shows none or its
   * badge is a weight (a thing sold by weight is one line).
   */
  quantity: number | null
  /** The local-market store its link names (`almBrandId`, #1131), or null for none. */
  almBrand: string | null
}

/** One order as its card on the list showed it. */
export interface ListedOrder {
  orderId: string
  /** The day it was placed, from the header; null when the header's words aren't read. */
  day: string | null
  totalMinor: number | null
  /** Where it stands; `unknown` when a shipment's words are new to the reader. */
  status: OrderStatus
  expectedDay: string | null
  deliveredDay: string | null
  /**
   * Its products with an ASIN. Empty when the card names none (a same-day service's links): its
   * details page then gives them, as it does for every new order.
   */
  items: ListedItem[]
}

/** A list page as read: its cards, the orders understood, and the cards that were not. */
export interface OrderList {
  cards: number
  orders: ListedOrder[]
  /** Cards in a shape the reader doesn't know: never written as an order, only counted. */
  unknown: number
  /** Each of them, with why, and its id and day when the card gave them (`unknown` of them). */
  unread: LeftOut[]
  /**
   * Each order read with its status unknown, and its status words masked (statusWords()) for the
   * log: what the reader should learn next. The id is for the caller to match, never to log.
   */
  newWords: { orderId: string; words: string }[]
  /**
   * Each order read on its way with no day named, and the status line that said so, masked the
   * same way: the reader's weakest reading (a card that only says when it was ordered reads so),
   * for the log to show what such cards say (#1090).
   */
  noDay: { orderId: string; words: string }[]
}

/**
 * Status words as the log may keep them. Every word after the first that starts with a capital
 * (a name, a place) and every word mixing letters and digits (a tracking or locker id) becomes
 * `*`; words are cut at any sign, so "(Jane)" or "to:Jane" are words too. Then lower case, each
 * digit a `#`, nothing but letters, spaces, `#` and `*`, at most 40 characters.
 */
export const statusWords = (line: string): string =>
  line
    .slice(0, 400)
    .trim()
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w !== '')
    .map((w, i) => ((i > 0 && /^[A-Z]/.test(w)) || (/\d/.test(w) && /[A-Za-z]/.test(w)) ? '*' : w))
    .join(' ')
    .toLowerCase()
    .replace(/\d/g, '#')
    .replace(/[^a-z #*]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, 40)
    .trimEnd()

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

/** One product of a card, or null when it names no ASIN. */
function listedItem(unit: Element): ListedItem | null {
  const asin = firstAsin(unit)
  if (asin === null) return null
  const badge = first(unit, SELECTORS.orderItemQuantity)
  const said = badge === null ? '' : text(badge, 40)
  // A badge that is a weight, or no number at all, is a thing sold by weight: one line.
  const quantity = badge === null || isWeight(said) ? null : quantityOf(said)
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
    almBrand: almBrandIn(unit),
  }
}

/** The whole order's status from its shipments: open while any is on its way. */
function orderStatus(ships: readonly ShipmentStatus[]): {
  status: ShipmentStatus['status']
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

/**
 * One card, or why it is left out when its id or its products are in a shape the reader doesn't
 * know. A product with no ASIN is left out of the card, not the card out of the list: the card's
 * details page names its products. A shipment in words the reader doesn't know makes the order's
 * status unknown, with those words (masked) for the log; a later read moves it on (#1034).
 */
function listedOrder(
  card: Element,
  today: string,
  currency: string,
): { order: ListedOrder; words: string | null; noDay: string | null } | LeftOut {
  const orderId = cardOrderId(card)
  let day: string | null = null
  let totalMinor: number | null = null
  for (const li of all(card, SELECTORS.orderHeaderItem).slice(0, 10)) {
    const label = text(first(li, SELECTORS.orderHeaderLabel), 60).toLowerCase()
    const value = text(first(li, SELECTORS.orderHeaderValue), 100)
    if (label === 'order placed') day = calendarDay(value)
    else if (label === 'total') totalMinor = parsePrice(value, currency)
  }
  const left = (reason: UnreadReason): LeftOut => ({ reason, orderId, day })
  if (orderId === null) return left('no-id')
  const boxes = unitsOf(card, [SELECTORS.shipment], 10)
  if (boxes.length === 0) return left('no-shipment')
  const ships: ShipmentStatus[] = []
  let words: string | null = null
  let noDay: string | null = null
  const items = new Map<string, ListedItem>()
  let found = 0
  for (const box of boxes) {
    const primary = text(first(box, SELECTORS.shipmentPrimary), 200)
    const secondary = text(first(box, SELECTORS.shipmentSecondary), 200)
    const fromFirst = shipmentStatus(primary, today)
    const ship = fromFirst ?? shipmentStatus(secondary, today)
    // Of a shipment the reader doesn't know, only the first line's words reach the log: the
    // second may name who took the parcel.
    if (ship === null) words ??= statusWords(primary)
    else {
      ships.push(ship)
      // On its way with no day: the line that said so, masked the same way. It is a line the
      // reader took for "ordered" or "shipped", so a status line, not one naming a person.
      if (ship.day === null && (ship.status === 'ordered' || ship.status === 'shipped')) {
        noDay ??= statusWords(fromFirst === null ? secondary : primary)
      }
    }
    const units = unitsOf(box, SELECTORS.orderItem, MAX_ORDER_ITEMS + 1)
    if (units.length > MAX_ORDER_ITEMS) return left('too-many')
    found += units.length
    for (const unit of units) {
      const item = listedItem(unit)
      if (item === null) continue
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
              almBrand: had.almBrand ?? item.almBrand,
            },
      )
    }
  }
  if (found === 0) return left('no-items')
  if (items.size > MAX_ORDER_ITEMS) return left('too-many')
  // A shipment in new words makes the order unknown, still expected on the day its known
  // shipments name: orders.ts keeps it on the way only while that day is to come.
  const where =
    words === null
      ? orderStatus(ships)
      : {
          status: 'unknown' as const,
          expectedDay: ships.length > 0 ? orderStatus(ships).expectedDay : null,
          deliveredDay: null,
        }
  const open =
    where.status === 'ordered' || where.status === 'shipped' || where.status === 'out-for-delivery'
  return {
    order: { orderId, day, totalMinor, ...where, items: [...items.values()] },
    words,
    noDay: open && where.expectedDay === null ? noDay : null,
  }
}

/**
 * The orders on a list page, as the browser drew it, in the page's order (newest first), or null
 * when the page isn't the orders list. `today` is the owner's day, for the days a status names;
 * prices are read in the store's currency. A card the reader doesn't know (no order id of the
 * known shape, no product at all) is left out with why, in `unread`, and counted in `unknown`:
 * never a half-read order. A card whose status words are new is read, its status unknown.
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
  const unread: LeftOut[] = []
  const newWords: OrderList['newWords'] = []
  const noDay: OrderList['noDay'] = []
  const seen = new Set<string>()
  for (const card of cards) {
    const read = listedOrder(card, opts.today, opts.currency)
    if ('reason' in read) {
      unread.push(read)
    } else if (seen.has(read.order.orderId)) {
      unread.push({ reason: 'duplicate', orderId: read.order.orderId, day: read.order.day })
    } else {
      seen.add(read.order.orderId)
      orders.push(read.order)
      if (read.words !== null) newWords.push({ orderId: read.order.orderId, words: read.words })
      if (read.noDay !== null) noDay.push({ orderId: read.order.orderId, words: read.noDay })
    }
  }
  return { cards: cards.length, orders, unknown: unread.length, unread, newWords, noDay }
}

/** The time filter's query name as the page names it: letters only, short. */
export const FILTER_NAME = /^[A-Za-z]{1,20}$/
/** The filter values taken, by shape: a year, some months, some days. Nothing else is kept. */
const FILTER_VALUE = /^(?:year-\d{4}|months-\d{1,2}|last\d{1,3})$/
/** A year's filter value ("year-2025"): the walk back goes through these. */
export const YEAR_FILTER = /^year-(\d{4})$/
/** The most options read from the filter (Amazon shows about fifteen). */
const MAX_FILTER_OPTIONS = 40

/** The list's own time filter and pager, as a list page drew them (#1038). */
export interface ListPager {
  /** The filter's query name ("timeFilter"), or null when the page has none of that shape. */
  name: string | null
  /** The filter's values of a known shape, once each, in the page's order. */
  filters: string[]
  /** The value the page shows (its one selected option), or null when it doesn't say. */
  selected: string | null
  /** The page number the pager shows, or null when it shows none. */
  page: number | null
  /** Whether the pager offers a next page: its last item holds a link. */
  next: boolean
}

/**
 * The orders list's time filter and pager, or null when the page isn't the orders list. Every
 * value is checked against its shape and the rest dropped; the caller builds each address from
 * the store's own host and these values, never from a link on the page.
 */
export function parseListPager(html: string): ListPager | null {
  const doc = parseHtml(html)
  if (!isOrdersPage(doc)) return null
  const select = SELECTORS.timeFilter.map((s) => first(doc, s)).find((el) => el !== null) ?? null
  const name = select === null ? null : attr(select, 'name')
  const options =
    select === null ? [] : all(select, SELECTORS.timeFilterOption).slice(0, MAX_FILTER_OPTIONS)
  const value = (o: Element) => (attr(o, 'value') ?? '').trim()
  const filters = [...new Set(options.map(value).filter((v) => FILTER_VALUE.test(v)))]
  const chosen = options.filter((o) => attr(o, 'selected') !== null).map(value)
  const [one] = chosen
  const selected = chosen.length === 1 && one !== undefined && FILTER_VALUE.test(one) ? one : null
  const main = first(doc, SELECTORS.ordersPage[0]) ?? doc
  const pager = first(main, SELECTORS.pager)
  const shown = pager === null ? '' : text(first(pager, SELECTORS.pagerShown), 10)
  return {
    name: name !== null && FILTER_NAME.test(name) ? name : null,
    filters,
    selected,
    page: /^\d{1,3}$/.test(shown) ? Number(shown) : null,
    next: pager !== null && has(pager, SELECTORS.pagerNext),
  }
}

/** One product on an order's details page. */
export interface DetailItem {
  asin: string
  name: string | null
  quantity: number
  /** The price of one in minor units of the store's currency, or null when none is shown. */
  unitPriceMinor: number | null
  imageSrc: string | null
  /** The local-market store its link names (`almBrandId`, #1131), or null for none. */
  almBrand: string | null
}

/** An order's details page as read. Never its address, payment, recipient or tracking blocks. */
export interface OrderDetails {
  orderId: string
  day: string | null
  totalMinor: number | null
  items: DetailItem[]
}

/** Why a details page gave no order: one of the words UnreadReason holds. */
export interface DetailsLeft {
  reason: Extract<UnreadReason, 'no-id' | 'no-items' | 'too-many' | 'item-asin' | 'quantity'>
}

/** The products of a page, one per ASIN: quantities added, the first name, price and picture. */
function mergeItems(rows: readonly DetailItem[]): DetailItem[] {
  const items = new Map<string, DetailItem>()
  for (const row of rows) {
    const had = items.get(row.asin)
    items.set(row.asin, {
      asin: row.asin,
      name: had?.name ?? row.name,
      quantity: (had?.quantity ?? 0) + row.quantity,
      unitPriceMinor: had?.unitPriceMinor ?? row.unitPriceMinor,
      imageSrc: had?.imageSrc ?? row.imageSrc,
      almBrand: had?.almBrand ?? row.almBrand,
    })
  }
  return [...items.values()]
}

/** A product's name from page text, cut short, or null for none. */
const nameOf = (raw: string): string | null => (raw === '' ? null : cutText(raw, ORDER_NAME_CHARS))

/** The first layout: blocks named by `data-component`. */
function readDataComponents(
  doc: ReturnType<typeof parseHtml>,
  currency: string,
): OrderDetails | DetailsLeft {
  const orderId = orderIdIn(text(first(doc, SELECTORS.detailsOrderId), 100))
  if (orderId === null) return { reason: 'no-id' }
  const blocks = outermost(all(doc, SELECTORS.detailsItem).slice(0, MAX_ORDER_ITEMS * 2))
  if (blocks.length === 0) return { reason: 'no-items' }
  if (blocks.length > MAX_ORDER_ITEMS) return { reason: 'too-many' }
  const rows: DetailItem[] = []
  for (const block of blocks) {
    const title = first(block, SELECTORS.detailsItemTitle)
    const asin = firstAsin(title) ?? firstAsin(first(block, SELECTORS.detailsItemImage))
    if (asin === null) return { reason: 'item-asin' }
    // Amazon leaves the quantity empty for one.
    const said = text(first(block, SELECTORS.detailsQuantity), 40)
    const quantity = said === '' ? 1 : quantityOf(said)
    if (quantity === null) return { reason: 'quantity' }
    const priceBox = first(block, SELECTORS.detailsUnitPrice)
    rows.push({
      asin,
      name: nameOf(text(title, ORDER_NAME_CHARS * 2)),
      quantity,
      unitPriceMinor:
        priceBox === null
          ? null
          : parsePrice(text(first(priceBox, SELECTORS.priceText), 60), currency),
      imageSrc: imageOf(first(block, 'img')),
      almBrand: almBrandIn(title) ?? almBrandIn(first(block, SELECTORS.detailsItemImage)),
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
    items: mergeItems(rows),
  }
}

/** Whether an element carries a class. */
const hasClass = (el: Element, name: string): boolean =>
  (attr(el, 'class') ?? '').split(/\s+/).includes(name)

/**
 * The price an element shows in plain text, skipping a struck-out one: `{ minor }` (null when it
 * shows none), or `struck` when its only price is struck out (a thing not charged).
 */
function plainPrice(
  el: Element | null,
  currency: string,
): { minor: number | null; struck: boolean } {
  if (el === null) return { minor: null, struck: false }
  const spans = all(el, 'span').slice(0, 20)
  const struck = new Set(spans.filter((s) => hasClass(s, 'a-text-strike')))
  const leaves = spans.filter((s) => !has(s, 'span'))
  if (leaves.length === 0) return { minor: parsePrice(text(el, 60), currency), struck: false }
  let sawStruck = false
  for (const leaf of leaves) {
    if (struck.has(leaf) || within(leaf, struck, 10)) {
      sawStruck ||= parsePrice(text(leaf, 60), currency) !== null
      continue
    }
    const minor = parsePrice(text(leaf, 60), currency)
    if (minor !== null) return { minor, struck: false }
  }
  return { minor: null, struck: sawStruck }
}

/**
 * A product's status box in the second layout, in English: whether the thing did not come.
 * A substitution keeps its row: the row is the thing that came. (Inferred: the box's words have
 * not been seen; a box the reader doesn't know keeps the row.)
 */
const NOT_CAME =
  /\b(?:unavailable|not available|out of stock|refunded|not delivered|undelivered|missing|cancell?ed|removed|could ?n[o'’]t|was ?n[o'’]t|not included)\b/
const SWAPPED = /\b(?:substitut\w*|replac\w*)\b/

/** The second layout (`ufpo-…`): one table of products, the charges as a list of terms. */
/**
 * The second layout's order id and the small grey lines that hold it: the lines first, then a
 * link's `orderID`; one id, or none.
 */
function ufpoOrderId(doc: ReturnType<typeof parseHtml>): {
  orderId: string | null
  notes: string[]
} {
  const notes = all(doc, SELECTORS.ufpoNotes)
    .slice(0, 40)
    .map((s) => text(s, 100))
  let ids = new Set(notes.map(orderIdIn).filter((id): id is string => id !== null))
  if (ids.size === 0) {
    const section = first(doc, SELECTORS.ufpoSection)
    const roots = section === null ? [doc] : [section, doc]
    for (const root of roots) {
      ids = new Set(
        all(root, 'a[href]')
          .slice(0, root === doc ? 300 : 100)
          .map((a) => orderIdFromHref(attr(a, 'href')))
          .filter((id): id is string => id !== null),
      )
      if (ids.size > 0) break
    }
  }
  const [orderId] = ids
  return { orderId: ids.size === 1 && orderId !== undefined ? orderId : null, notes }
}

function readUfpo(doc: ReturnType<typeof parseHtml>, currency: string): OrderDetails | DetailsLeft {
  const { orderId, notes } = ufpoOrderId(doc)
  if (orderId === null) return { reason: 'no-id' }
  const day = notes.map(calendarDay).find((d) => d !== null) ?? null

  const table = first(doc, SELECTORS.ufpoTable)
  const rowEls =
    table === null ? [] : outermost(all(table, SELECTORS.ufpoRow).slice(0, MAX_ORDER_ITEMS * 2))
  if (rowEls.length === 0) return { reason: 'no-items' }
  if (rowEls.length > MAX_ORDER_ITEMS) return { reason: 'too-many' }
  // The carousel's bubbles, used only when it holds one picture per row.
  const bubbles = all(doc, SELECTORS.ufpoBubbleItem).slice(0, MAX_ORDER_ITEMS + 1)
  const bubbleOf = (i: number): number | null => {
    if (bubbles.length !== rowEls.length) return null
    const at = bubbles[i]
    return at === undefined ? null : quantityOf(text(first(at, SELECTORS.ufpoBubble), 40))
  }

  const rows: { row: DetailItem; paid: number | null }[] = []
  for (const [i, rowEl] of rowEls.entries()) {
    const status = all(rowEl, SELECTORS.ufpoStatus)
    const statusSet = new Set(status)
    const statusWords = status
      .map((s) => text(s, 200))
      .join(' ')
      .toLowerCase()
    // A thing that did not come is left out; a substitution came, whatever else its box says.
    if (NOT_CAME.test(statusWords) && !SWAPPED.test(statusWords)) continue
    const price = plainPrice(all(rowEl, SELECTORS.ufpoPrice).at(-1) ?? null, currency)
    if (price.struck) continue
    // The row's own name link, never one in its status box (a substitution may name the other).
    const link = all(rowEl, SELECTORS.ufpoLink).find((a) => !within(a, statusSet, 20)) ?? null
    const asin =
      (link === null ? null : asinFromHref(attr(link, 'href'))) ??
      firstAsin(link) ??
      asinOf(attr(rowEl, 'data-asin'))
    if (asin === null) return { reason: 'item-asin' }
    const weight = first(rowEl, SELECTORS.ufpoWeight)
    const byWeight = weight !== null && /\d/.test(text(weight, 60))
    const centre = all(rowEl, SELECTORS.ufpoCenter).find(
      (c) => !hasClass(c, 'ufpo-item-weight-column'),
    )
    const said = centre === undefined ? '' : text(centre, 40)
    let quantity: number | null
    if (byWeight || isWeight(said)) quantity = 1
    else if (said === '') quantity = bubbleOf(i) ?? 1
    else quantity = quantityOf(said)
    if (quantity === null) return { reason: 'quantity' }
    rows.push({
      row: {
        asin,
        name: nameOf(text(link, ORDER_NAME_CHARS * 2)),
        quantity,
        unitPriceMinor: null,
        imageSrc: imageOf(first(rowEl, SELECTORS.ufpoImage)),
        almBrand: almBrandIn(link),
      },
      paid: price.minor,
    })
  }
  if (rows.length === 0) return { reason: 'no-items' }

  // The charges: the subtotal (its label, else the first row) and the total (the bold row, else a
  // label with "total" that isn't the subtotal or a before-tax line).
  const charges = first(doc, SELECTORS.ufpoCharges)
  const terms = (charges === null ? [] : all(charges, SELECTORS.ufpoChargeRow).slice(0, 20)).map(
    (r) => {
      const dd = first(r, SELECTORS.ufpoChargeValue)
      return {
        label: text(first(r, SELECTORS.ufpoChargeLabel), 60).toLowerCase(),
        value: plainPrice(dd, currency).minor,
        bold: dd !== null && has(dd, 'span.a-text-bold'),
      }
    },
  )
  const subtotal = (terms.find((t) => t.label.includes('subtotal')) ?? terms[0])?.value ?? null
  const total =
    [...terms].reverse().find((t) => t.bold)?.value ??
    terms.find(
      (t) =>
        /\btotal\b/.test(t.label) && !t.label.includes('subtotal') && !t.label.includes('before'),
    )?.value ??
    null

  // Whether the prices are per line or per one: whichever adds up to the subtotal. Unknown, and
  // more than one of anything, is no price of one rather than a guess.
  const priced = rows.every((r) => r.paid !== null)
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + f(r), 0)
  const lineTotals = priced && subtotal !== null && sum((r) => r.paid ?? 0) === subtotal
  const perOne =
    priced &&
    !lineTotals &&
    ((subtotal !== null && sum((r) => (r.paid ?? 0) * r.row.quantity) === subtotal) ||
      rows.every((r) => r.row.quantity === 1))
  const items = rows.map(({ row, paid }) => ({
    ...row,
    unitPriceMinor:
      paid === null ? null : lineTotals ? Math.round(paid / row.quantity) : perOne ? paid : null,
  }))
  return { orderId, day, totalMinor: total, items: mergeItems(items) }
}

/**
 * An order's details page, in either layout: its id, the day it was placed, its total and each
 * product with its quantity and price of one; or why not, when the page isn't one or a product on
 * it is in a shape the reader doesn't know (no ASIN, a quantity that isn't a number). In the
 * second layout a thing sold by weight is one, at the price paid; a thing that did not come is
 * left out; a substitution is the thing that came.
 */
export function readOrderDetails(html: string, currency: string): OrderDetails | DetailsLeft {
  const doc = parseHtml(html)
  if (has(doc, SELECTORS.detailsOrderId)) return readDataComponents(doc, currency)
  if (SELECTORS.detailsUfpoPage.some((s) => has(doc, s))) return readUfpo(doc, currency)
  return { reason: 'no-id' }
}

/** Where an order stands, as its own details page says it. */
export interface OrderStanding {
  orderId: string
  /** Null when a shipment's words are new to the reader, or the page names no status. */
  standing: {
    status: Exclude<OrderStatus, 'unknown'>
    expectedDay: string | null
    deliveredDay: string | null
  } | null
}

/**
 * Where an order stands, from its details page in either layout (#1091): the same status lines
 * the list's card shows, read by the same shipmentStatus(), a shipment's first line and then its
 * second. Null when the page isn't an order's details page or names no single order id. Only the
 * status lines are read: never the address, the payment or the tracking beside them.
 */
export function readOrderStanding(html: string, today: string): OrderStanding | null {
  const doc = parseHtml(html)
  let orderId: string | null
  let shipments: [string, string][]
  if (has(doc, SELECTORS.detailsOrderId)) {
    orderId = orderIdIn(text(first(doc, SELECTORS.detailsOrderId), 100))
    shipments = outermost(all(doc, SELECTORS.detailsShipmentStatus).slice(0, 20))
      .slice(0, 10)
      .map((block) => {
        const said = all(block, SELECTORS.detailsStatusLine)
          .slice(0, 2)
          .map((el) => text(el, 200))
        return [said[0] ?? '', said[1] ?? '']
      })
  } else if (SELECTORS.detailsUfpoPage.some((s) => has(doc, s))) {
    orderId = ufpoOrderId(doc).orderId
    const primary = first(doc, SELECTORS.ufpoStatusPrimary)
    const secondary = first(doc, SELECTORS.ufpoStatusSecondary)
    shipments =
      primary === null && secondary === null ? [] : [[text(primary, 200), text(secondary, 200)]]
  } else {
    return null
  }
  if (orderId === null) return null
  const ships = shipments.map(([a, b]) => shipmentStatus(a, today) ?? shipmentStatus(b, today))
  if (ships.length === 0 || ships.some((s) => s === null)) return { orderId, standing: null }
  return { orderId, standing: orderStatus(ships.filter((s): s is ShipmentStatus => s !== null)) }
}

/** An order's details page as readOrderDetails() reads it, or null when it gives no order. */
export function parseOrderDetails(html: string, currency: string): OrderDetails | null {
  const read = readOrderDetails(html, currency)
  return 'reason' in read ? null : read
}

// --- Carts ----------------------------------------------------------------------------------

/** One product in a cart, as its row's data- attributes say it. The name is untrusted page text. */
export interface CartRow {
  asin: string
  name: string
  quantity: number
  /** The price of one in minor units of the store's currency, or null when the row shows none. */
  priceMinor: number | null
  inStock: boolean
}

/** A cart page as read (#1133): its products and subtotal, empty, or a page it doesn't know. */
export type CartRead =
  | { kind: 'cart'; lines: CartRow[]; subtotal: number | null }
  | { kind: 'empty' }
  | { kind: 'unknown' }

/** The most rows read from one cart. */
export const MAX_CART_ROWS = 100

/**
 * A plain decimal ("2.49", "1280") in minor units of the currency, or null: the cart's
 * `data-price` is written that way, whatever the store's own number format.
 */
export function decimalMinor(raw: string | null, currency: string): number | null {
  const v = (raw ?? '').trim()
  if (!/^\d{1,7}(?:\.\d{1,4})?$/.test(v)) return null
  const minor = Math.round(Number(v) * 10 ** minorDigits(currency))
  return minor > 0 ? minor : null
}

/** One cart row, or null when it names no ASIN. */
function cartRow(row: Element, currency: string): CartRow | null {
  const asin = asinOf(attr(row, 'data-asin'))
  if (asin === null) return null
  const said = (attr(row, 'data-quantity') ?? '').slice(0, 40)
  // A quantity that is a weight (a thing sold by weight), or none read, is one.
  const quantity = isWeight(said) ? 1 : (quantityOf(said) ?? 1)
  const title = (attr(row, 'data-producttitle') ?? '').slice(0, NAME_CHARS * 4)
  return {
    asin,
    name: title.trim() === '' ? asin : cutText(title, NAME_CHARS),
    quantity,
    priceMinor: decimalMinor(attr(row, 'data-price'), currency) ?? priceIn(row, currency),
    inStock: attr(row, 'data-outofstock') !== '1',
  }
}

/**
 * A cart page (#1133), main or a local-market store's: the rows of its active list only (inside
 * `#sc-active-cart`, or marked active when the page has none), never Saved for later; the
 * subtotal from its block, else the rows' sum when every row has a price; or `empty` when it
 * says so, or `unknown` for a page it can't read as a cart. Prices are read in the store's
 * currency.
 */
export function parseCart(html: string, currency: string): CartRead {
  const doc = parseHtml(html)
  const active = first(doc, SELECTORS.cartActive)
  const found = active === null ? all(doc, SELECTORS.cartActiveRow) : all(active, SELECTORS.cartRow)
  const saved = new Set(SELECTORS.cartSaved.flatMap((s) => all(doc, s).slice(0, 200)))
  const rows = outermost(found.slice(0, MAX_CART_ROWS * 2))
    .filter((r) => !saved.has(r) && !within(r, saved))
    .slice(0, MAX_CART_ROWS)
  const lines = new Map<string, CartRow>()
  for (const r of rows) {
    const line = cartRow(r, currency)
    if (line === null) continue
    const had = lines.get(line.asin)
    lines.set(
      line.asin,
      had === undefined ? line : { ...had, quantity: had.quantity + line.quantity },
    )
  }
  if (lines.size > 0) {
    const list = [...lines.values()]
    let subtotal: number | null = null
    for (const s of SELECTORS.cartSubtotal) {
      const box = first(doc, s)
      if (box === null) continue
      const priced = first(box, SELECTORS.cartSubtotalPrice)
      subtotal = parsePrice(text(priced ?? box, 60), currency)
      if (subtotal !== null) break
    }
    if (subtotal === null && list.every((l) => l.priceMinor !== null)) {
      subtotal = list.reduce((n, l) => n + (l.priceMinor ?? 0) * l.quantity, 0)
    }
    return { kind: 'cart', lines: list, subtotal }
  }
  if (rows.length === 0 && emptyHeading(doc)) return { kind: 'empty' }
  return { kind: 'unknown' }
}

export { first, text }
