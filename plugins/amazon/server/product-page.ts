// A product's own page (/dp/<ASIN>, #1040), read for Silas when the owner asks what a product is
// or which is the better deal (amazon.product). parseProduct() is pure: the page comes in, the
// few facts come out, and readProducts() drops the page. The selectors are pages.ts's
// (SELECTORS.product…), written from Amazon's well-known public product page: no real page was
// saved, so every one of them is unverified on a real page, and fixtures/pages/product.html is
// hand-written with an invented product. Every text read is untrusted page text, cut short;
// nothing in it becomes a link, a path or an instruction. Each page is one GET through the
// owner's browser, at its pace, to an address built from the store and a checked ASIN; a sign-in
// or a robot check stops the reading as it stops any read. Nothing goes into the cart. Where the
// owner's things go (the "Deliver to" blocks, the header bar) is taken out before anything is
// read, and the delivery line keeps only its when and cost words (deliveryOf).
//
// The clip coupon, Subscribe & Save and the sizes (#1163) are read the same way, and are as
// unverified: each from its block when the selectors find one, else from the visible words of the
// product's own columns (never the carousels of other products, never the seller's own words), so
// a renamed block doesn't lose them. A number is kept only when the words name it; anything the
// portal can't read is null, never a guess. Reading them clips and subscribes to nothing.
import type { PluginContext } from '@silas/sdk'
import { Asin, MAX_PRODUCT_PAGES, MAX_SIZES, type ProductFacts } from '../contract.ts'
import { currencyOf, productUrl } from './cart.ts'
import { all, attr, first, parseHtml, text, walk, within, type Element } from './html.ts'
import { pageGood, readPage, STOP_TEXT, type ReadStop } from './reading.ts'
import { price } from './shop.ts'
import {
  asinFromHref,
  asinOf,
  countOf,
  cutText,
  dealIn,
  deliveryIn,
  lineOf,
  listPriceIn,
  parsePrice,
  priceIn,
  SELECTORS,
  starsOf,
} from './pages.ts'

/** The most characters kept of a product page's name, an "about" line and the brand. */
export const PRODUCT_NAME_CHARS = 200
export const ABOUT_CHARS = 160
export const BRAND_CHARS = 60
/** The most "about" lines kept. */
export const MAX_ABOUT = 5
/** The most characters kept of a coupon's words, and of a size's name (#1163). */
export const COUPON_CHARS = 80
export const SIZE_CHARS = 60
/** The most characters of a product column's words the word readings look through. */
const COLUMN_CHARS = 8000

/** The clip coupon as read: its words, and the amount (minor units) or percent they name. */
export interface CouponRead {
  text: string
  amountMinor: number | null
  pct: number | null
}

/** Subscribe & Save as read: its price (minor units) and percent, each null when not shown. */
export interface SubscribeRead {
  priceMinor: number | null
  pct: number | null
}

/** One size the page offers, as read. */
export interface SizeRead {
  label: string
  asin: string | null
  priceMinor: number | null
  selected: boolean
}

/** A product's page as read. */
export interface ProductPage {
  name: string
  about: string[]
  brand: string | null
  priceMinor: number | null
  /** The regular price ("List Price", struck), only when above the price now. */
  listMinor: number | null
  deal: string | null
  rating: number | null
  ratings: number | null
  delivery: string | null
  /** Whether the page says it can be bought now; null when it says neither. */
  inStock: boolean | null
  /** The clip coupon, or null when the page shows none (#1163). */
  coupon: CouponRead | null
  /** Subscribe & Save, or null when the page offers none (#1163). */
  subscribe: SubscribeRead | null
  /** The sizes offered, at most MAX_SIZES, in the page's order; empty for no choice (#1163). */
  sizes: SizeRead[]
}

/** Whether an element carries a class. */
const hasClass = (el: Element, name: string): boolean =>
  (attr(el, 'class') ?? '').split(/\s+/).includes(name)

/** "Visit the Example Store" or "Brand: Example" as "Example"; other words as they are. */
function brandOf(raw: string): string | null {
  const line = raw
    .replace(/^\s*visit the\s+/i, '')
    .replace(/\s+store\s*$/i, '')
    .replace(/^\s*brand:\s*/i, '')
  return line.trim() === '' ? null : cutText(line, BRAND_CHARS)
}

/** Whether the page's availability line says it can be bought now, in English. */
function inStockOf(availability: string, addToCart: boolean): boolean | null {
  if (/\b(?:currently unavailable|out of stock|unavailable)\b/i.test(availability)) return false
  if (/\bin stock\b/i.test(availability)) return true
  return addToCart ? true : null
}

type Doc = ReturnType<typeof parseHtml>

/** Takes every block the selectors name out of the tree. */
function drop(doc: Doc, selectors: readonly string[]): void {
  for (const selector of selectors) {
    for (const el of all(doc, selector)) {
      const kids = el.parentNode?.childNodes
      const at = kids?.indexOf(el) ?? -1
      if (at >= 0) kids?.splice(at, 1)
    }
  }
}

// --- The words the readings know (#1163), in English ----------------------------------------

/**
 * Money as a page writes it beside words: a sign then the digits ("$2.00", "£1", "CA$3.50"), and
 * never a price per unit ("$0.30/Ounce") nor the start of one split by spaces ("$ 12 . 99").
 */
const MONEY = String.raw`(?:[A-Za-z]{1,2})?[$£€¥₹]\d{1,6}(?:[.,]\d{1,3})*(?!\d|[.,]\d|\s?\/)`
/** A percent ("15%", "7.5 %"), never the tail of a bigger number. */
const PCT = String.raw`(?<![\d.,])\d{1,2}(?:[.,]\d{1,2})?\s?%`
const AMOUNT = `(${MONEY}|${PCT})`
const COUPON_WORD = String.raw`(?:coupon|voucher)`
/** A coupon's words: "Apply $2.00 coupon", "Save 15% with coupon", "$2.00 off coupon applied". */
const COUPON_PHRASES = [
  new RegExp(String.raw`\b(?:apply|clip)\s+${AMOUNT}(?:\s+off)?\s+${COUPON_WORD}\b`, 'i'),
  new RegExp(
    String.raw`\bsave\s+(?:an?\s+)?(?:extra\s+|additional\s+)?${AMOUNT}(?:\s+more)?\s+with\s+(?:a\s+|this\s+)?${COUPON_WORD}\b`,
    'i',
  ),
  new RegExp(String.raw`${AMOUNT}\s+(?:off\s+)?${COUPON_WORD}\s+applied\b`, 'i'),
]
const SAYS_COUPON = new RegExp(String.raw`\b${COUPON_WORD}s?\b`, 'i')
const SUBSCRIBE = String.raw`subscribe\s*(?:&|\+|and)\s*save`
const SAYS_SUBSCRIBE = new RegExp(String.raw`\b${SUBSCRIBE}\b`, 'gi')
/** "Save 5% more with Subscribe & Save": the percent, no price. */
const SUBSCRIBE_SAVE = new RegExp(
  String.raw`\bsave\s+(${PCT})(?:\s+more)?\s+with\s+${SUBSCRIBE}\b`,
  'i',
)
/** Where Subscribe & Save's own words end: the next way to buy begins. */
const SUBSCRIBE_END = /\b(?:one-?time purchase|buy new|add to cart|buy now)\b/i
/** How far past "Subscribe & Save" its price and percent may be. */
const SUBSCRIBE_REACH = 80
/** "Up to 15%" names the best tier, not what one subscription saves: never taken. */
const PERCENT = new RegExp(String.raw`(?<!\bup to\s{0,2})${PCT}`, 'i')
const MONEY_ANY = new RegExp(MONEY, 'gi')
/** A size picker's heading ("Size: 5 Pound"), the reading that needs no class or id. */
const SIZE_HEADING = /^size(?:\s+name)?\s*:\s*/i

/** A percent's number, when it is one above 0 and below 100; else null. */
function percentOf(token: string): number | null {
  const n = Number(token.replace(/[\s%]/g, '').replace(',', '.'))
  return Number.isFinite(n) && n > 0 && n < 100 ? n : null
}

/** The one money amount a line names, in minor units; null for none, or two different ones. */
function moneyIn(line: string, currency: string): number | null {
  const found = new Set(
    [...line.slice(0, 400).matchAll(MONEY_ANY)]
      .map((m) => parsePrice(m[0], currency))
      .filter((n): n is number => n !== null),
  )
  return found.size === 1 ? ([...found][0] ?? null) : null
}

/** The first coupon phrase in a line, with the amount or percent it names; null for none. */
function couponIn(line: string, currency: string): CouponRead | null {
  for (const phrase of COUPON_PHRASES) {
    const m = phrase.exec(line)
    const token = m?.[1]
    if (m === null || token === undefined) continue
    const isPct = token.trim().endsWith('%')
    return {
      text: cutText(m[0], COUPON_CHARS),
      amountMinor: isPct ? null : parsePrice(token, currency),
      pct: isPct ? percentOf(token) : null,
    }
  }
  return null
}

/** Subscribe & Save's price and percent in a line, read just past its name; null for none. */
function subscribeIn(line: string, currency: string): SubscribeRead | null {
  for (const m of line.matchAll(SAYS_SUBSCRIBE)) {
    const after = line.slice(m.index + m[0].length, m.index + m[0].length + SUBSCRIBE_REACH)
    const end = after.search(SUBSCRIBE_END)
    const reach = end === -1 ? after : after.slice(0, end)
    const money = new RegExp(MONEY, 'i').exec(reach)
    const pct = PERCENT.exec(reach)
    const read = {
      priceMinor: money === null ? null : parsePrice(money[0], currency),
      pct: pct === null ? null : percentOf(pct[0]),
    }
    if (read.priceMinor !== null || read.pct !== null) return read
  }
  const save = SUBSCRIBE_SAVE.exec(line)?.[1]
  const pct = save === undefined ? null : percentOf(save)
  return pct === null ? null : { priceMinor: null, pct }
}

/** The product's own columns, each once: where the word readings look. */
const columnsOf = (doc: Doc): Element[] => [
  ...new Set(SELECTORS.productColumns.flatMap((s) => all(doc, s))),
]

/** The first block a selector list finds whose words say `says`, and its words. */
function blockSaying(
  doc: Doc,
  selectors: readonly string[],
  says: RegExp,
): { el: Element; line: string } | null {
  for (const s of selectors) {
    for (const el of all(doc, s).slice(0, 5)) {
      const line = text(el, 400)
      says.lastIndex = 0
      if (says.test(line)) return { el, line }
    }
  }
  return null
}

/**
 * The clip coupon: its block's phrase, else a phrase in the product's columns, else the block's
 * words alone with no number; null when the page shows none.
 */
function couponOf(doc: Doc, columns: readonly Element[], currency: string): CouponRead | null {
  const block = blockSaying(doc, SELECTORS.productCoupon, SAYS_COUPON)
  const fromBlock = block === null ? null : couponIn(block.line, currency)
  if (fromBlock !== null) return fromBlock
  for (const column of columns) {
    const found = couponIn(text(column, COLUMN_CHARS), currency)
    if (found !== null) return found
  }
  return block === null
    ? null
    : { text: cutText(block.line, COUPON_CHARS), amountMinor: null, pct: null }
}

/**
 * Subscribe & Save: its row's price (the first not struck) and percent, else its words in the
 * product's columns, else the row with no number; null when the page offers none.
 */
function subscribeOf(
  doc: Doc,
  columns: readonly Element[],
  currency: string,
): SubscribeRead | null {
  const row = blockSaying(doc, SELECTORS.productSubscribe, SAYS_SUBSCRIBE)
  if (row !== null) {
    const words = subscribeIn(row.line, currency)
    const pct = PERCENT.exec(row.line)
    const read = {
      priceMinor: priceIn(row.el, currency) ?? words?.priceMinor ?? null,
      pct: words?.pct ?? (pct === null ? null : percentOf(pct[0])),
    }
    if (read.priceMinor !== null || read.pct !== null) return read
  }
  for (const column of columns) {
    const found = subscribeIn(text(column, COLUMN_CHARS), currency)
    if (found !== null) return found
  }
  return row === null ? null : { priceMinor: null, pct: null }
}

/** The elements of a list that no other element of it holds, in the order given. */
const outermostOf = (els: readonly Element[]): Element[] => {
  const set = new Set(els)
  return els.filter((el) => !within(el, set))
}

/** A size picker's choices, in the page's order, the outermost of each. */
function choicesIn(block: Element): Element[] {
  const found = new Set(SELECTORS.productSizeOption.flatMap((s) => all(block, s)))
  const ordered: Element[] = []
  for (const { el } of walk(block)) if (found.has(el)) ordered.push(el)
  return outermostOf(ordered).slice(0, 40)
}

/** A choice's name, from its name box, its title ("Click to select …") or its own words. */
function labelOf(el: Element): string | null {
  const named = SELECTORS.productSizeLabel
    .map((s) => text(first(el, s), SIZE_CHARS * 2))
    .find((t) => t !== '')
  const titled = (attr(el, 'title') ?? '')
    .slice(0, SIZE_CHARS * 2)
    .replace(/^\s*click to select\s+/i, '')
  const own = text(el, SIZE_CHARS * 4)
    .replace(/\([^)]*\/[^)]*\)/g, ' ')
    .replace(/(?:[A-Za-z]{1,2})?[$£€¥₹]\s?\d[\d\s.,]*/g, ' ')
  // What a price range or a list leaves at either end ("Small -") goes too.
  const raw = ([named ?? '', titled, own].find((t) => t.trim() !== '') ?? '').replace(
    /^[\s\-–—|·•:,]+|[\s\-–—|·•:,]+$/g,
    '',
  )
  return raw === '' ? null : cutText(raw, SIZE_CHARS)
}

/**
 * The sizes a page offers (#1163), at most MAX_SIZES: the picker the selectors name, else the
 * block in the product's columns headed "Size:" that holds two choices or more (the innermost).
 * Which one the page is for: the one with the page's own ASIN, else the one the page marks, else
 * the one the heading names; at most one. Past MAX_SIZES the shown one takes the last place.
 */
function sizesOf(
  doc: Doc,
  columns: readonly Element[],
  currency: string,
  pageAsin: string | null,
): SizeRead[] {
  let block = SELECTORS.productSizes.map((s) => first(doc, s)).find((b) => b !== null) ?? null
  // The heading's words after "Size:", which start with the size shown: only without a picker.
  let shown = ''
  if (block === null) {
    const headed = columns.flatMap((column) =>
      [...walk(column)]
        .map(({ el }) => el)
        .filter((el) => SIZE_HEADING.test(text(el, 40)) && choicesIn(el).length >= 2),
    )
    block = headed.find((el) => !headed.some((o) => o !== el && within(o, new Set([el])))) ?? null
    if (block !== null) shown = text(block, 400).replace(SIZE_HEADING, '')
  }
  if (block === null) return []
  const chosen = new Set(SELECTORS.productSizeChosen.flatMap((s) => all(block, s)))
  const marked = (el: Element) =>
    chosen.has(el) || [...chosen].some((c) => within(c, new Set([el])))
  const seen = new Set<string>()
  const read: { label: string; asin: string | null; priceMinor: number | null; marked: boolean }[] =
    []
  for (const el of choicesIn(block)) {
    const isOption = el.tagName === 'option'
    const value = attr(el, 'value') ?? ''
    if (isOption && (value === '' || value === '-1')) continue
    const label = labelOf(el)
    if (label === null) continue
    const asin =
      asinOf(attr(el, 'data-asin')) ??
      asinOf(attr(el, 'data-defaultasin')) ??
      asinFromHref(attr(el, 'data-dp-url')) ??
      (isOption ? asinOf(value.split(',')[1] ?? null) : null)
    const key = asin ?? label.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const box = first(el, SELECTORS.productSizePrice)
    read.push({
      label,
      asin,
      priceMinor:
        priceIn(el, currency) ??
        (box === null ? null : moneyIn(text(box, 120), currency)) ??
        moneyIn(text(el, 200), currency),
      marked: marked(el),
    })
  }
  const byHeading = read
    .filter((s) => shown !== '' && shown.startsWith(s.label))
    .sort((a, b) => b.label.length - a.label.length)[0]
  const pick =
    read.find((s) => pageAsin !== null && s.asin === pageAsin) ??
    read.find((s) => s.marked) ??
    byHeading
  const sizes: SizeRead[] = read.map((s) => ({
    label: s.label,
    asin: s.asin,
    priceMinor: s.priceMinor,
    selected: s === pick,
  }))
  const kept = sizes.slice(0, MAX_SIZES)
  const picked = sizes.findIndex((s) => s.selected)
  const last = sizes[picked]
  if (picked >= MAX_SIZES && last !== undefined) kept[MAX_SIZES - 1] = last
  return kept
}

/**
 * A product's page: its name, up to five "about" lines, the brand, the price now and the regular
 * price, the deal words, the stars and ratings, the delivery line, whether it is in stock, the
 * clip coupon, Subscribe & Save and the sizes offered; or null when the page has no product name.
 * Prices are read in the store's currency. `asin`, when given, is the page's own: the size with it
 * is the one the page is for.
 */
export function parseProduct(
  html: string,
  currency: string,
  asin: string | null = null,
): ProductPage | null {
  const doc = parseHtml(html)
  // Where things go is never read: its blocks leave the tree before anything else is.
  drop(doc, SELECTORS.productLocation)
  const rawName = text(first(doc, SELECTORS.productTitle), PRODUCT_NAME_CHARS * 2)
  if (rawName === '') return null
  const about = all(doc, SELECTORS.productAbout)
    .slice(0, 20)
    .filter((li) => !hasClass(li, 'aok-hidden'))
    .map((li) => lineOf(li, ABOUT_CHARS))
    .filter((line): line is string => line !== null)
    .slice(0, MAX_ABOUT)
  const box = SELECTORS.productBuyBox.map((s) => first(doc, s)).find((b) => b !== null) ?? null
  const priceMinor = box === null ? null : priceIn(box, currency)
  const basis = parsePrice(text(first(box ?? doc, SELECTORS.productBasis), 60), currency)
  const listMinor =
    priceMinor !== null && basis !== null && basis > priceMinor
      ? basis
      : box === null
        ? null
        : listPriceIn(box, SELECTORS.productListPrice, priceMinor, currency)
  const starsBox = first(doc, SELECTORS.productStarsBox)
  const stars =
    starsOf(text(first(doc, SELECTORS.productStars), 60)) ??
    starsOf(starsBox === null ? '' : (attr(starsBox, 'title') ?? '').slice(0, 60))
  const ratingsText = text(first(doc, SELECTORS.productRatings), 60)
  const delivery =
    SELECTORS.productDelivery.map((s) => deliveryIn(first(doc, s))).find((d) => d !== null) ?? null
  const brand = brandOf(text(first(doc, SELECTORS.productByline), BRAND_CHARS * 2))
  const deal = dealIn(doc, SELECTORS.productDeal)
  const inStock = inStockOf(
    text(first(doc, SELECTORS.productAvailability), 200),
    first(doc, SELECTORS.productAddToCart) !== null,
  )
  // The seller's own words are read above and leave the tree here, before the word readings:
  // a name or an "about" line that says "Apply $50.00 coupon" is never taken for one.
  drop(doc, SELECTORS.productSellerText)
  const columns = columnsOf(doc)
  return {
    name: cutText(rawName, PRODUCT_NAME_CHARS),
    about,
    brand,
    priceMinor,
    listMinor,
    deal,
    rating: stars,
    ratings: countOf(ratingsText.split(/\s+/)[0] ?? ''),
    delivery,
    inStock,
    coupon: couponOf(doc, columns, currency),
    subscribe: subscribeOf(doc, columns, currency),
    sizes: sizesOf(doc, columns, currency, asin),
  }
}

/** Stops that skip one page and go on: it failed, or read as another kind. Any other ends it. */
const SKIPS: ReadonlySet<ReadStop> = new Set(['failed', 'changed'])

/** What one ask read: the products, in the order asked, and why the rest weren't. */
export interface ProductsRead {
  products: ProductFacts[]
  note: string | null
}

/**
 * Reads each product's page on the store, one GET each, one after another at the browser's pace,
 * at most MAX_PRODUCT_PAGES. A page that failed or isn't a product page is left out with a note;
 * any other stop (a sign-in, a robot check, the browser closed) ends the reading there. A page of
 * another kind never sets "Amazon changed its pages": this reader's shape is the unverified one.
 */
export async function readProducts(
  ctx: PluginContext,
  store: string | null,
  asins: readonly string[],
): Promise<ProductsRead> {
  if (store === null) {
    return { products: [], note: 'Pick your Amazon store first, on the hub’s Portals page.' }
  }
  const currency = currencyOf(store)
  const products: ProductFacts[] = []
  let note: string | null = null
  const wanted = [...new Set(asins)].filter((a) => Asin.safeParse(a).success)
  for (const asin of wanted.slice(0, MAX_PRODUCT_PAGES)) {
    const url = productUrl(store, asin)
    const read = await readPage(ctx, url, 'product', { quiet: true })
    const page = read.ok ? parseProduct(read.html, currency, asin) : null
    if (!read.ok || page === null) {
      const stop: ReadStop = read.ok ? 'changed' : read.stop
      note ??= STOP_TEXT[stop]
      if (SKIPS.has(stop)) continue
      note = STOP_TEXT[stop]
      break
    }
    products.push({
      asin,
      url,
      name: page.name,
      about: page.about,
      brand: page.brand,
      price: price(page.priceMinor, page.priceMinor === null ? null : currency),
      listPrice: price(page.listMinor, page.listMinor === null ? null : currency),
      deal: page.deal,
      rating: page.rating,
      ratings: page.ratings,
      delivery: page.delivery,
      inStock: page.inStock,
      coupon:
        page.coupon === null
          ? null
          : {
              text: page.coupon.text,
              amount: price(page.coupon.amountMinor, currency),
              pct: page.coupon.pct,
            },
      subscribe:
        page.subscribe === null
          ? null
          : { price: price(page.subscribe.priceMinor, currency), pct: page.subscribe.pct },
      sizes: page.sizes.map((s) => ({
        label: s.label,
        asin: s.asin,
        price: price(s.priceMinor, currency),
        selected: s.selected,
      })),
    })
  }
  if (products.length > 0) await pageGood(ctx)
  ctx.log.info({ asked: wanted.length, read: products.length }, 'products read')
  return { products, note }
}
