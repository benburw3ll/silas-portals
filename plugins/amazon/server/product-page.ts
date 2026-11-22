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
import type { PluginContext } from '@silas/sdk'
import { Asin, MAX_PRODUCT_PAGES, type ProductFacts } from '../contract.ts'
import { currencyOf, productUrl } from './cart.ts'
import { all, attr, first, parseHtml, text, type Element } from './html.ts'
import { pageGood, readPage, STOP_TEXT, type ReadStop } from './reading.ts'
import { price } from './shop.ts'
import {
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

/**
 * A product's page: its name, up to five "about" lines, the brand, the price now and the regular
 * price, the deal words, the stars and ratings, the delivery line and whether it is in stock; or
 * null when the page has no product name. Prices are read in the store's currency.
 */
export function parseProduct(html: string, currency: string): ProductPage | null {
  const doc = parseHtml(html)
  // Where things go is never read: its blocks leave the tree before anything else is.
  for (const selector of SELECTORS.productLocation) {
    for (const el of all(doc, selector)) {
      const kids = el.parentNode?.childNodes
      const at = kids?.indexOf(el) ?? -1
      if (at >= 0) kids?.splice(at, 1)
    }
  }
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
  return {
    name: cutText(rawName, PRODUCT_NAME_CHARS),
    about,
    brand: brandOf(text(first(doc, SELECTORS.productByline), BRAND_CHARS * 2)),
    priceMinor,
    listMinor,
    deal: dealIn(doc, SELECTORS.productDeal),
    rating: stars,
    ratings: countOf(ratingsText.split(/\s+/)[0] ?? ''),
    delivery,
    inStock: inStockOf(
      text(first(doc, SELECTORS.productAvailability), 200),
      first(doc, SELECTORS.productAddToCart) !== null,
    ),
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
    const page = read.ok ? parseProduct(read.html, currency) : null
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
    })
  }
  if (products.length > 0) await pageGood(ctx)
  ctx.log.info({ asked: wanted.length, read: products.length }, 'products read')
  return { products, note }
}
