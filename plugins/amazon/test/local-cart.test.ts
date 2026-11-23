// The local-market acts (#1134, ADR-0054) on the server, with the fake context playing the owner's
// browser over a store with an Amazon Fresh cart: each act walks the hand-written pages as the
// extension would (a wait or a click needs its control on the page, and a click inside or holding
// a `never` selector is refused, matched by jsdom as the browser matches it), and a press of the
// Fresh row's Add to cart puts one of that product in the fake cart. Invented products, ids and
// prices only; nothing is bought and no act reaches a checkout.
import {
  MAX_ACT_NEVER,
  type ActionContract,
  type ActOptions,
  type ActResult,
  type ActStep,
  type PluginContext,
} from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { inArray } from 'drizzle-orm'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { basketAdd, basketConfirm, basketSet, importOrders } from '../contract.ts'
import { localProductUrl } from '../server/cart.ts'
import { cartSteps, NEVER, SELECTORS } from '../server/checkout.ts'
import { amazonPlugin } from '../server/index.ts'
import { LOCAL_NEVER, LOCAL_SELECTORS, LOCAL_UNIT_LIMIT, localSteps } from '../server/local-cart.ts'
import { lines } from '../server/schema.ts'
import { fixture } from './fixtures.ts'

const NOW = new Date('2026-04-02T12:00:00.000Z')
const HOST = 'www.amazon.com'
const FRESH = 'QW1hem9uIEZyZXNo'
const at = (path: string) => `https://${HOST}${path}`
const plugin = amazonPlugin({
  fetchPicture: () => Promise.reject(new Error('no pictures here')),
  writeSkeleton: () => Promise.resolve(),
})

const run = async <I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

/** One main-store product, and four from Amazon Fresh: one of them not sold there now. */
const CSV = [
  'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,4.99,B0EXAMPLE1,2,Closed,Example Oat Drink 1 L',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,1.99,B0EXFRESH1,2,Closed,Example Broccoli Crowns',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,2.49,B0EXFRESH2,1,Closed,Example Frozen Peas',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,0.79,B0EXFRESH3,1,Closed,Example Bananas',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,5.49,B0EXFRESH0,1,Closed,Example Sparkling Water',
  '',
].join('\n')
const FRESH_ASINS = ['B0EXFRESH0', 'B0EXFRESH1', 'B0EXFRESH2', 'B0EXFRESH3']

/** The main checkout's pages and where its clicks lead, as checkout.test.ts walks them. */
const MAIN_PAGES: Record<string, string> = {
  [at('/gp/aws/cart/add.html')]: 'checkout-add.html',
  [at('/gp/cart/view.html')]: 'checkout-cart.html',
  [at('/checkout')]: 'checkout-review.html',
}
const CLICKS: Record<string, string> = {
  [SELECTORS.add]: at('/gp/cart/view.html'),
  [SELECTORS.proceed]: at('/checkout'),
}
const PRODUCT = /^\/dp\/(B0[A-Z0-9]{8})$/

const domOf = (html: string) => new JSDOM(html).window.document

/** Whether the extension refuses a click on `el`: it lies inside a never selector, or holds one. */
const refused = (el: Element, never: readonly string[]) =>
  never.some((n) => el.closest(n) !== null || el.querySelector(n) !== null)

/**
 * The owner's browser over a store with an Amazon Fresh cart. A product's page has the Fresh row
 * unless `without` names it; the Fresh row's button puts one in `cart`.
 */
function freshStore(without: readonly string[] = []) {
  const cart = new Map<string, number>()
  const pageOf = (url: string): string | undefined => {
    const u = new URL(url)
    const asin = PRODUCT.exec(u.pathname)?.[1]
    if (asin !== undefined) {
      return fixture(without.includes(asin) ? 'product-local-none.html' : 'product-local.html')
    }
    const file = MAIN_PAGES[`${u.origin}${u.pathname}`]
    return file === undefined ? undefined : fixture(file)
  }
  const act = (steps: readonly ActStep[], opts: ActOptions): Partial<ActResult> => {
    let url = ''
    let ran = 0
    let page: ActResult['page'] = null
    const stop = (code: NonNullable<ActResult['stop']>): Partial<ActResult> => ({
      ran,
      stop: code,
      end: 'closed',
      ticket: null,
      page: null,
    })
    for (const step of steps) {
      if (step.kind === 'open') url = step.url
      const html = pageOf(url)
      if (html === undefined) return stop('control-not-found')
      const doc = domOf(html)
      if (step.kind === 'wait' && doc.querySelector(step.selector) === null) {
        return stop('control-not-found')
      }
      if (step.kind === 'click') {
        const el = doc.querySelector(step.selector)
        if (el === null) return stop('control-not-found')
        if (refused(el, opts.never ?? [])) return stop('buy-control')
        if (step.selector === LOCAL_SELECTORS.addButton) {
          const asin = PRODUCT.exec(new URL(url).pathname)?.[1] ?? ''
          cart.set(asin, (cart.get(asin) ?? 0) + 1)
        }
        url = CLICKS[step.selector] ?? url
      }
      if (step.kind === 'type') return stop('refused-field')
      if (step.kind === 'read') page = { status: 200, url, html }
      ran += 1
    }
    const held = opts.end === 'hold'
    return {
      ran,
      end: held ? 'held' : 'closed',
      ticket: held ? 'ticket-1' : null,
      page,
      stop: null,
    }
  }
  return { cart, act }
}

type Browser = NonNullable<FakeContextOptions['browser']>

/** A home with the products bought, the Fresh ones from Amazon Fresh, and acting on. */
async function home(store = freshStore(), browser: Partial<Browser> = {}) {
  const fake = fakeContext({
    now: NOW,
    db: testDb(plugin.migrations),
    browser: {
      state: { linked: true, allowed: [HOST], drawn: [HOST], acting: [HOST] },
      act: store.act,
      page: (url) => ({ url, status: 404 }),
      ...browser,
    },
  })
  await run(importOrders, { csv: CSV }, fake.ctx)
  await fake.ctx.db.update(lines).set({ almBrand: FRESH }).where(inArray(lines.asin, FRESH_ASINS))
  return fake
}

const set = async (ctx: PluginContext, amounts: Record<string, number>) => {
  for (const [asin, quantity] of Object.entries(amounts)) {
    await run(basketSet, { asin, quantity }, ctx)
  }
}

const opened = (acts: readonly { steps: readonly ActStep[] }[]) =>
  acts.map((a) => a.steps.flatMap((s) => (s.kind === 'open' ? [s.url] : [])))

describe('the local-market acts (#1134)', () => {
  it('puts 2 Fresh lines, one of 3, in the Fresh cart: one act of 4 units, only its own button', async () => {
    const store = freshStore()
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH1: 3, B0EXFRESH2: 1 })
    const sent = await run(basketConfirm, { via: 'widget' }, fake.ctx)
    expect(fake.acts).toHaveLength(1)
    const [act] = fake.acts
    expect(act?.opts).toEqual({ never: LOCAL_NEVER, end: 'close', onStop: 'close' })
    expect(opened(fake.acts)).toEqual([
      ['B0EXFRESH1', 'B0EXFRESH1', 'B0EXFRESH1', 'B0EXFRESH2'].map((a) =>
        localProductUrl(HOST, a, FRESH),
      ),
    ])
    const clicks = act?.steps.flatMap((s) => (s.kind === 'click' ? [s.selector] : []))
    expect(clicks).toEqual(Array.from({ length: 4 }, () => '#add-to-cart-button-grocery'))
    expect(act?.steps.some((s) => s.kind === 'type')).toBe(false)
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 3, B0EXFRESH2: 1 })
    expect(sent.missing).toEqual([])
    // No main-store line: no checkout.
    expect([sent.cartUrl, sent.checkout]).toEqual([null, undefined])
  })

  it(`runs 9 units in 3 acts, and stops 45 at ${String(LOCAL_UNIT_LIMIT)}, reporting the rest as not added`, async () => {
    const nine = await home()
    await set(nine.ctx, { B0EXFRESH1: 9 })
    await run(basketConfirm, { via: 'widget' }, nine.ctx)
    expect(opened(nine.acts).map((o) => o.length)).toEqual([4, 4, 1])

    const store = freshStore()
    const many = await home(store)
    await set(many.ctx, { B0EXFRESH1: 20, B0EXFRESH2: 20, B0EXFRESH3: 5 })
    const sent = await run(basketConfirm, { via: 'widget' }, many.ctx)
    expect(many.acts).toHaveLength(10)
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 20, B0EXFRESH2: 20 })
    expect(sent.missing).toEqual([
      { asin: 'B0EXFRESH3', name: 'Example Bananas', why: 'over-limit' },
    ])
    expect(sent.lines.find((l) => l.asin === 'B0EXFRESH3')?.quantity).toBe(5)
  })

  it('stops a unit whose page has no Fresh button, and the other products still go in', async () => {
    const store = freshStore(['B0EXFRESH0'])
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH0: 1, B0EXFRESH1: 2, B0EXFRESH2: 1 })
    const sent = await run(basketConfirm, { via: 'widget' }, fake.ctx)
    // The first act (4 units) stopped at the water's button wait; the next took the 3 it didn't reach.
    expect(opened(fake.acts)).toEqual([
      ['B0EXFRESH0', 'B0EXFRESH1', 'B0EXFRESH1', 'B0EXFRESH2'].map((a) =>
        localProductUrl(HOST, a, FRESH),
      ),
      ['B0EXFRESH1', 'B0EXFRESH1', 'B0EXFRESH2'].map((a) => localProductUrl(HOST, a, FRESH)),
    ])
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 2, B0EXFRESH2: 1 })
    expect(sent.missing).toEqual([
      { asin: 'B0EXFRESH0', name: 'Example Sparkling Water', why: 'not-on-store' },
    ])
    expect(sent.note).toBeUndefined()
  })

  it('keeps every local step and the never list off buy-now, checkout, delivery-time, main-row add and recommendation controls', () => {
    expect(LOCAL_NEVER.length).toBeLessThanOrEqual(MAX_ACT_NEVER)
    for (const n of NEVER) expect(LOCAL_NEVER).toContain(n)
    const product = domOf(fixture('product-local.html'))
    const cart = domOf(fixture('cart-local-checkout.html'))
    const fresh = product.querySelector('#add-to-cart-button-grocery')
    if (fresh === null) throw new Error('the fixture has the Fresh button')
    // The store's own add is in a form that posts to /cart/add-to-cart/local-market/…: allowed.
    expect(fresh.closest('form#groceryAxAddToCart')?.getAttribute('action')).toMatch(
      /^\/cart\/add-to-cart\/local-market\/[^/]+\/ref=/,
    )
    expect(LOCAL_NEVER.filter((n) => refused(fresh, [n]))).toEqual([])
    const forbidden: [string, Element | null][] = [
      ['main-row add', product.querySelector('#add-to-cart-button')],
      ['buy now', product.querySelector('#buy-now-button')],
      ['a recommendation on the product page', product.querySelector('[name="submit.addToCart"]')],
      ['a recommendation on the cart', cart.querySelector('[name="submit.addToCart"]')],
      ['the Fresh checkout', cart.querySelector('[name^=proceedToALMCheckout]')],
      ['the Fresh checkout link', cart.querySelector('a[href^="/alm/checkout"]')],
      ['the delivery time', cart.querySelector('[value="Reserve a time"]')],
    ]
    for (const [what, el] of forbidden) {
      expect(el, what).not.toBeNull()
      if (el !== null) expect(refused(el, LOCAL_NEVER), what).toBe(true)
    }
    // Every wait and click of an act finds the store's own button, and nothing on a cart.
    for (const s of localSteps(HOST, FRESH, ['B0EXFRESH1', 'B0EXFRESH2'])) {
      if (s.kind !== 'wait' && s.kind !== 'click') continue
      expect(product.querySelector(s.selector)).toBe(fresh)
      expect(cart.querySelector(s.selector)).toBeNull()
    }
  })

  it('still takes the main-store lines of the same confirm to checkout, as before', async () => {
    const store = freshStore()
    const fake = await home(store)
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    await set(fake.ctx, { B0EXFRESH1: 1 })
    const sent = await run(basketConfirm, { via: 'widget' }, fake.ctx)
    expect(sent.cartUrl).toBe(at('/gp/aws/cart/add.html?ASIN.1=B0EXAMPLE1&Quantity.1=2'))
    expect(fake.acts.map((a) => a.opts.never)).toEqual([NEVER, LOCAL_NEVER])
    expect(fake.acts[0]?.steps).toEqual(cartSteps(HOST, sent.cartUrl ?? ''))
    expect(fake.acts[0]?.opts).toMatchObject({ end: 'hold', onStop: 'hand-over' })
    expect(sent.checkout).toMatchObject({ state: 'ready', units: 2 })
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 1 })
  })
})
