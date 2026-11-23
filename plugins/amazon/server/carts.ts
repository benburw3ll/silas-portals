// The owner's own carts on Amazon (#1133): what the main cart and the local-market stores' carts
// (Amazon Fresh, Whole Foods) hold now, read from their cart pages through the owner's browser
// (ADR-0051) for amazon.cart, and again after a confirm to check what went in. Read only: no
// click, nothing kept but today's price of a product the owner bought (as Buy Again's read does).
// Each cart is one GET at the link's pace; a page that doesn't read as a cart is read once more
// after the browser drew it, where the owner turned that on (ADR-0052), and a page still unknown
// sets "Amazon changed its pages" and writes its skeleton (`amazon-cart.skeleton.txt`). A sign-in,
// the browser closed or paused ends the reading with its words: nothing more goes to Amazon and
// nothing is retried. Logs hold counts only, never a name, a price or a URL.
import type { PluginContext } from '@silas/sdk'
import { asc } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { AmazonCart } from '../contract.ts'
import { localMarketName } from '../stores.ts'
import { currencyOf, isAlmBrand, localCartUrl, mainCartUrl } from './cart.ts'
import { parseCart, type CartRead } from './pages.ts'
import { priceWrites } from './prices.ts'
import { linkState, pageChanged, pageGood, readPage, STOP_TEXT, type ReadStop } from './reading.ts'
import { basket } from './schema.ts'
import { price, type Shop } from './shop.ts'
import { keepSkeleton, type WriteSkeleton } from './skeleton.ts'

/** The most local-market stores' carts one read asks for. */
export const MAX_LOCAL_CARTS = 3

/**
 * What a drawn read of a cart waits for: its active list, a row, or the main cart's empty
 * heading (a selector list, ADR-0052). A local cart's empty heading has no class: its fetch reads.
 */
export const CART_READY =
  '#sc-active-cart, div.sc-list-item[data-asin], [data-itemtype=active], h3.sc-your-amazon-cart-is-empty'

/** Stops that end the whole read: Amazon wants the owner, or the browser can't go on. */
const ENDS: ReadonlySet<ReadStop> = new Set([
  'sign-in',
  'away',
  'not-linked',
  'paused',
  'host-not-allowed',
  'too-many',
  'timeout',
])

export type WhichCarts = 'all' | 'main' | 'local'

/** A local-market store: its id (almBrandId) and its name. */
export interface LocalStoreValue {
  brand: string
  name: string
}

/** One cart to read: its store (null for the main one) and its page. */
export interface CartTarget {
  store: LocalStoreValue | null
  url: string
}

/**
 * The local-market stores whose carts the owner uses: those of the basket's lines first, then
 * those their orders named, newest first; once each, at most MAX_LOCAL_CARTS.
 */
export async function localStores(ctx: PluginContext, shop: Shop): Promise<LocalStoreValue[]> {
  const held = await ctx.db
    .select({ asin: basket.asin })
    .from(basket)
    .orderBy(asc(basket.createdAt))
  const brands = [
    ...held.map((r) => shop.bought.get(r.asin)?.almBrand ?? null),
    ...shop.rows.map((r) => r.almBrand),
  ]
  const out: string[] = []
  for (const b of brands) {
    if (b === null || !isAlmBrand(b) || out.includes(b)) continue
    out.push(b)
    if (out.length === MAX_LOCAL_CARTS) break
  }
  return out.map((brand) => ({ brand, name: localMarketName(shop.host, brand) }))
}

/** The carts `which` names on the store: the main one first, then the local-market ones. */
export const cartTargets = (
  store: string,
  locals: readonly LocalStoreValue[],
  which: WhichCarts,
): CartTarget[] => [
  ...(which === 'local' ? [] : [{ store: null, url: mainCartUrl(store) }]),
  ...(which === 'main' ? [] : locals.map((s) => ({ store: s, url: localCartUrl(store, s.brand) }))),
]

/**
 * One cart page as read, or the stop that kept it from being read. `moved`: a local-market cart
 * the browser ended up somewhere else for (Amazon's main cart, after a redirect), so not read.
 */
export type CartPage = { read: CartRead; moved?: true } | { stop: ReadStop }

/** A local-market store's own cart page's path (localCartUrl). */
const LOCAL_CART_PATH = '/cart/localmarket'

const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname
  } catch {
    return ''
  }
}

/**
 * One cart's page: fetched, and read once more after the browser drew it (`drawn`, the owner's
 * switch for the store) when the fetch didn't read as a cart. A page still unknown sets "Amazon
 * changed its pages" and writes its skeleton. A stop answers as it is, for the caller to weigh. A
 * local-market cart whose page came from another path (Amazon redirected it to the main cart) is
 * never read as that store's: it answers unknown and `moved`, with no attention and no skeleton.
 */
export async function readCartPage(
  ctx: PluginContext,
  url: string,
  opts: { currency: string; drawn: boolean; writeSkeleton: WriteSkeleton },
): Promise<CartPage> {
  const page: { html: string | null } = { html: null }
  const keep = (html: string) => {
    page.html = html
    return Promise.resolve()
  }
  const local = pathOf(url) === LOCAL_CART_PATH
  const moved = (at: string) => local && pathOf(at) !== LOCAL_CART_PATH
  let read: CartRead = { kind: 'unknown' }
  const fetched = await readPage(ctx, url, 'cart', { quiet: true, onChanged: keep })
  if (fetched.ok) {
    if (moved(fetched.url)) return { read, moved: true }
    page.html = fetched.html
    read = parseCart(fetched.html, opts.currency)
  } else if (fetched.stop !== 'changed') {
    return { stop: fetched.stop }
  }
  if (read.kind === 'unknown' && opts.drawn) {
    const drawn = await readPage(ctx, url, 'cart', {
      drawn: { ready: CART_READY },
      quiet: true,
      onChanged: keep,
    })
    if (drawn.ok) {
      if (moved(drawn.url)) return { read: { kind: 'unknown' }, moved: true }
      page.html = drawn.html
      read = parseCart(drawn.html, opts.currency)
    } else if (ENDS.has(drawn.stop)) {
      return { stop: drawn.stop }
    }
  }
  if (read.kind === 'unknown') {
    await pageChanged(ctx)
    if (page.html !== null) await keepSkeleton(ctx, opts.writeSkeleton, 'cart', page.html)
  }
  return { read }
}

/** What one read of the carts gives: each cart read, when, and why one wasn't. */
export interface CartsRead {
  carts: AmazonCart[]
  readAt: string
  note: string | null
}

/** What a local-market cart's read says when the browser ended up on another page. */
export const movedText = (store: string): string =>
  `Amazon showed another page instead of your ${store} cart, so that cart wasn't read: open it on Amazon.`

/** A cart as amazon.cart answers it. */
export function cartOf(target: CartTarget, read: CartRead, currency: string): AmazonCart {
  const base = { store: target.store, link: target.url }
  if (read.kind !== 'cart') {
    return {
      ...base,
      state: read.kind === 'empty' ? 'empty' : 'unknown',
      lines: [],
      subtotal: null,
    }
  }
  return {
    ...base,
    state: 'items',
    lines: read.lines.map((l) => ({
      asin: l.asin,
      name: l.name,
      quantity: l.quantity,
      price: price(l.priceMinor, currency),
      inStock: l.inStock,
    })),
    subtotal: price(read.subtotal, currency),
  }
}

/**
 * Reads the carts `which` names on the owner's store, one page each, the main cart first. With no
 * store, no browser, the browser closed or paused, or the store not allowed, nothing is read and
 * the note says the step. Today's price of each product the owner bought that a cart showed is
 * kept, as Buy Again's read keeps it.
 */
export async function readCarts(
  ctx: PluginContext,
  shop: Shop,
  which: WhichCarts,
  deps: { writeSkeleton: WriteSkeleton },
): Promise<CartsRead> {
  const readAt = ctx.now().toISOString()
  const nothing = (note: string): CartsRead => ({ carts: [], readAt, note })
  const store = shop.store
  if (store === null) {
    return nothing('No Amazon store is known yet: choose yours in the Amazon portal’s Set-up.')
  }
  const link = await linkState(ctx)
  if (!link.linked) return nothing(STOP_TEXT['not-linked'])
  if (link.away) return nothing(STOP_TEXT.away)
  if (link.paused) return nothing(STOP_TEXT.paused)
  if (!link.allowed.includes(store)) return nothing(STOP_TEXT['host-not-allowed'])
  const locals = which === 'main' ? [] : await localStores(ctx, shop)
  if (which === 'local' && locals.length === 0) {
    return nothing(
      'No Amazon Fresh or Whole Foods cart is known yet: none of your orders or basket lines named one.',
    )
  }
  const currency = currencyOf(store)
  const drawn = link.drawn.includes(store)
  const carts: AmazonCart[] = []
  let note: string | null = null
  let ended = false
  let unknown = 0
  for (const target of cartTargets(store, locals, which)) {
    const got = await readCartPage(ctx, target.url, {
      currency,
      drawn,
      writeSkeleton: deps.writeSkeleton,
    })
    if ('stop' in got) {
      // Amazon wants the owner, or the browser can't go on: nothing more goes to Amazon now.
      if (ENDS.has(got.stop)) {
        note = STOP_TEXT[got.stop]
        ended = true
        break
      }
      // This page alone didn't load: the cart isn't known, the others are still read.
      note ??= STOP_TEXT[got.stop]
      carts.push(cartOf(target, { kind: 'unknown' }, currency))
      continue
    }
    if (got.moved === true) {
      // Another page answered for this store's cart: not read, and not a page that changed.
      note ??= movedText(target.store?.name ?? 'Amazon')
      carts.push(cartOf(target, got.read, currency))
      continue
    }
    if (got.read.kind === 'unknown') {
      unknown += 1
      note ??= STOP_TEXT.changed
    }
    carts.push(cartOf(target, got.read, currency))
  }
  const read = carts.filter((c) => c.state !== 'unknown').length
  if (read > 0 && unknown === 0 && !ended) await pageGood(ctx)
  const prices = await keepCartPrices(ctx, shop, carts, currency)
  ctx.log.info(
    {
      which,
      carts: carts.length,
      lines: carts.reduce((n, c) => n + c.lines.length, 0),
      unknown,
      prices,
      ended,
    },
    'carts read',
  )
  return { carts, readAt, note }
}

/**
 * Today's price of each product the owner bought that a cart showed, once per product (the first
 * cart's), as Buy Again's read keeps it. Answers how many were kept.
 */
export async function keepCartPrices(
  ctx: PluginContext,
  shop: Shop,
  carts: readonly AmazonCart[],
  currency: string,
): Promise<number> {
  const seen = new Map<string, { asin: string; priceMinor: number | null; inStock: boolean }>()
  for (const c of carts) {
    for (const l of c.lines) {
      if (seen.has(l.asin) || l.price === null || !shop.bought.has(l.asin)) continue
      seen.set(l.asin, { asin: l.asin, priceMinor: l.price.minor, inStock: l.inStock })
    }
  }
  const writes = priceWrites(ctx, [...seen.values()], currency)
  if (writes.length > 0) {
    await ctx.db.batch(writes as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]])
  }
  return seen.size
}
