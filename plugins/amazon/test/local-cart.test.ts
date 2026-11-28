// The local-market acts (#1134, ADR-0054) on the server, with the fake context playing the owner's
// browser over a store with an Amazon Fresh cart: each act walks the hand-written pages as the
// extension would (a wait or a click needs its control on the page, and a click inside or holding
// a `never` selector is refused, matched by jsdom as the browser matches it), and a press of the
// Fresh row's Add to cart puts one of that product in the fake cart, whose page the read-back
// (#1136) then reads. Invented products, ids and prices only; nothing is bought and no act
// reaches a checkout.
import {
  MAX_ACT_NEVER,
  type ActionContract,
  type ActOptions,
  type ActResult,
  type ActStep,
  type BrowserPage,
  type PluginContext,
} from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { readFileSync } from 'node:fs'
import { inArray } from 'drizzle-orm'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { basket, basketAdd, basketConfirm, basketSet, importOrders, overview } from '../contract.ts'
import { localProductUrl } from '../server/cart.ts'
import { cartSteps, NEVER, SELECTORS } from '../server/checkout.ts'
import { amazonPlugin } from '../server/index.ts'
import {
  LOCAL_NEVER,
  LOCAL_PACE_MS,
  LOCAL_SELECTORS,
  LOCAL_UNIT_LIMIT,
  localSteps,
  MAIN_SELECTORS,
} from '../server/local-cart.ts'
import { fills, lines } from '../server/schema.ts'
import { unconfirmedFor } from '../server/state.ts'
import type { SkeletonKind } from '../server/skeleton.ts'
import { fillUnderWay } from './fill-held.ts'
import { fixture } from './fixtures.ts'

const NOW = new Date('2026-04-02T12:00:00.000Z')
const HOST = 'www.amazon.com'
const FRESH = 'QW1hem9uIEZyZXNo'
const at = (path: string) => `https://${HOST}${path}`
const usd = (minor: number) => ({ minor, currency: 'USD' })
const skeletons: { kind: SkeletonKind; text: string }[] = []
const plugin = amazonPlugin({
  fetchPicture: () => Promise.reject(new Error('no pictures here')),
  writeSkeleton: (_ctx, kind, text) => {
    skeletons.push({ kind, text })
    return Promise.resolve()
  },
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

/** The Fresh cart's prices now: none is a price the owner paid before. */
const NOW_PRICES: Record<string, string> = {
  B0EXFRESH0: '5.99',
  B0EXFRESH1: '2.29',
  B0EXFRESH2: '2.79',
  B0EXFRESH3: '0.89',
  B0EXFRESH9: '3.00',
  B0EXAMPLE1: '4.79',
}
const NAMES: Record<string, string> = {
  B0EXFRESH0: 'Example Sparkling Water',
  B0EXFRESH1: 'Example Broccoli Crowns',
  B0EXFRESH2: 'Example Frozen Peas',
  B0EXFRESH3: 'Example Bananas',
  B0EXFRESH9: 'Example Oat Bread',
  B0EXAMPLE1: 'Example Oat Drink 1 L',
}

interface StoreOptions {
  /** Products whose own main-store page shows no add control at all. */
  mainMissing?: readonly string[]
  /** Products whose page has no Fresh row. */
  without?: readonly string[]
  /** Products whose Fresh button goes through but the cart doesn't take. */
  drops?: readonly string[]
  /** The most of a product the cart takes. */
  most?: Readonly<Record<string, number>>
  /** What the main cart held before the confirm. */
  mainBefore?: Readonly<Record<string, number>>
  /** What the Fresh cart held before the confirm. */
  before?: Readonly<Record<string, number>>
  /** The Fresh cart's address answers with the main cart, as a redirect there would. */
  moved?: boolean
  /** Products whose add goes in but whose page never shows Amazon's sign that it did. */
  quiet?: readonly string[]
}

/**
 * The owner's browser over a store with an Amazon Fresh cart. A product's page has the Fresh row
 * unless `without` names it; the Fresh row's button puts one in `cart`, the main row's one in
 * `main`, and each cart's page shows what it holds at today's prices, with its subtotal.
 */
function freshStore(o: StoreOptions = {}) {
  const without = o.without ?? []
  const cart = new Map<string, number>(Object.entries(o.before ?? {}))
  const main = new Map<string, number>(Object.entries(o.mainBefore ?? {}))
  const cartPage = (held: ReadonlyMap<string, number>) => {
    // An empty cart is the store's own empty page.
    if (held.size === 0) return fixture('cart-local-empty.html')
    const rows = [...held].map(
      ([asin, q]) =>
        `<div class="a-row sc-list-item" data-asin="${asin}" data-itemtype="active" data-price="${NOW_PRICES[asin] ?? ''}" data-quantity="${String(q)}" data-producttitle="${NAMES[asin] ?? ''}" data-outofstock="0"></div>`,
    )
    const cents = [...held].reduce(
      (n, [asin, q]) => n + Math.round(Number(NOW_PRICES[asin]) * 100) * q,
      0,
    )
    const subtotal = `<div id="sc-subtotal-amount-activecart"><span class="a-price"><span class="a-offscreen">$${(cents / 100).toFixed(2)}</span></span></div>`
    return fixture('cart-local-checkout.html').replace('<!-- ROWS -->', rows.join('') + subtotal)
  }
  const page = (url: string): Partial<BrowserPage> => {
    const path = new URL(url).pathname
    if (path === '/gp/cart/view.html') return { url, html: cartPage(main) }
    if (PRODUCT.test(path)) return { url, html: pageOf(url) ?? '' }
    if (path !== '/cart/localmarket') return { url, status: 404 }
    return o.moved === true
      ? { url: at('/gp/cart/view.html'), html: fixture('cart-main.html') }
      : { url, html: cartPage(cart) }
  }
  const pageOf = (url: string): string | undefined => {
    const u = new URL(url)
    const asin = PRODUCT.exec(u.pathname)?.[1]
    if (asin !== undefined) {
      if (!u.searchParams.has('almBrandId') && (o.mainMissing ?? []).includes(asin)) {
        return fixture('changed.html')
      }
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
          const next = Math.min((cart.get(asin) ?? 0) + 1, o.most?.[asin] ?? Infinity)
          if (!(o.drops ?? []).includes(asin)) cart.set(asin, next)
          // Pressed, but the page never says so.
          if (step.expect !== undefined && (o.quiet ?? []).includes(asin)) {
            return stop('not-confirmed')
          }
        }
        if (step.selector === MAIN_SELECTORS.addButton) {
          const asin = PRODUCT.exec(new URL(url).pathname)?.[1] ?? ''
          main.set(asin, (main.get(asin) ?? 0) + 1)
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
  return { cart, main, act, page }
}

/** A fake store, whose act a test may wrap to answer a refusal code instead. */
type Store = Omit<ReturnType<typeof freshStore>, 'act'> & {
  act: NonNullable<NonNullable<FakeContextOptions['browser']>['act']>
}

/**
 * A home with the products bought, the Fresh ones from Amazon Fresh, and acting on. `signal` is
 * the call's, so a test can run its time out.
 */
async function home(store: Store = freshStore(), signal?: AbortSignal, closed = false) {
  const fake = fakeContext({
    now: NOW,
    ...(signal === undefined ? {} : { signal }),
    db: testDb(plugin.migrations),
    browser: {
      state: { linked: true, allowed: [HOST], drawn: [HOST], acting: [HOST], away: closed },
      act: store.act,
      page: store.page,
      // Started, it says hello with what the owner allows.
      wake: () => ({}),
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
  it('answers "Filling…" at once, then after the call puts 2 Fresh lines, one of 3, in the Fresh cart: one act of 4 units, only its own button (#1332)', async () => {
    const store = freshStore()
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH1: 3, B0EXFRESH2: 1 })
    const answer = await run(basketConfirm, { via: 'widget' }, fake.ctx)
    // The confirm answered before any act: the fill was handed to core, with its own time.
    expect(answer.note).toBe(
      'Filling your Amazon Fresh cart… A message says what went in once it’s done; nothing is ordered.',
    )
    expect(answer.lines.map((l) => l.state)).toEqual(['added', 'added'])
    expect([fake.acts.length, fake.handed.map((h) => h.timeoutMs)]).toEqual([0, [600_000]])
    await fake.runAfter()
    expect(await waitingIn(fake.ctx)).toEqual({})
    expect(fake.raised.map((r) => [r.alert, r.key])).toEqual([['amazon.cartFilled', '1']])
    const sent = { missing: [], lines: (await run(basket, {}, fake.ctx)).lines }
    expect(fake.acts).toHaveLength(1)
    const [act] = fake.acts
    expect(act?.opts).toEqual({
      never: LOCAL_NEVER,
      end: 'close',
      onStop: 'close',
      pace: LOCAL_PACE_MS,
      signal: expect.any(AbortSignal) as unknown,
    })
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
    expect(sent.lines.map((l) => l.state)).toEqual(['sent', 'sent'])
    // No main-store line: nothing went to the main cart, and nothing to a checkout.
    expect([store.main.size, fake.places.length]).toEqual([0, 0])
  })

  it(`runs 9 units in 3 acts at the pace, and stops 45 at ${String(LOCAL_UNIT_LIMIT)}, reporting the rest as not added`, async () => {
    const nine = await home()
    await set(nine.ctx, { B0EXFRESH1: 9 })
    await run(basketConfirm, { via: 'widget' }, nine.ctx)
    await nine.runAfter()
    expect(opened(nine.acts).map((o) => o.length)).toEqual([4, 4, 1])
    // The steady pace is on every act, never random.
    expect(nine.acts.map((a) => a.opts.pace)).toEqual([LOCAL_PACE_MS, LOCAL_PACE_MS, LOCAL_PACE_MS])

    const store = freshStore()
    const many = await home(store)
    await set(many.ctx, { B0EXFRESH1: 20, B0EXFRESH2: 20, B0EXFRESH3: 5 })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, many.ctx)
    expect(many.acts).toHaveLength(10)
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 20, B0EXFRESH2: 20 })
    expect(sent.missing).toEqual([
      { asin: 'B0EXFRESH3', name: 'Example Bananas', why: 'over-limit' },
    ])
    expect(sent.lines.find((l) => l.asin === 'B0EXFRESH3')?.quantity).toBe(5)
  })

  it('stops a unit whose page has no Fresh button, writes that page’s skeleton once, and the other products still go in', async () => {
    skeletons.length = 0
    const store = freshStore({ without: ['B0EXFRESH0'] })
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH0: 1, B0EXFRESH1: 2, B0EXFRESH2: 1 })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    // The stopped page, read once more after the act, gives its shape for the next fix (#1336):
    // structure only, never its words.
    expect(fake.drawnReads).toEqual([localProductUrl(HOST, 'B0EXFRESH0', FRESH)])
    expect(skeletons.map((k) => k.kind)).toEqual(['product-missing-local'])
    expect(skeletons[0]?.text).toContain('form')
    expect(skeletons[0]?.text).not.toMatch(/Example|\$/)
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

  it('counts a press Amazon never confirmed, goes on after it, and after two asks no confirmation; the cart read decides (#1336)', async () => {
    skeletons.length = 0
    const store = freshStore({ quiet: ['B0EXFRESH1'] })
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH1: 6 })
    await run(basketConfirm, {}, fake.ctx)
    await fake.runAfter()
    // Each unconfirmed press stopped its act; the next took the units after it, never that one.
    // The first act that asked for none took three and read the page its last press left (#1340).
    expect(opened(fake.acts).map((o) => o.length)).toEqual([4, 4, 3, 1])
    expect(fake.acts.map((a) => a.steps.at(-1)?.kind)).toEqual(['click', 'click', 'read', 'click'])
    const expects = fake.acts.map((a) =>
      a.steps.flatMap((s) => (s.kind === 'click' ? [s.expect !== undefined] : [])),
    )
    expect(expects).toEqual([
      [true, true, true, true],
      [true, true, true, true],
      [false, false, false],
      [false],
    ])
    // Six presses, six in the cart: all of it went in, and the cart's read says so.
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 6 })
    expect(await waitingIn(fake.ctx)).toEqual({})
    // One skeleton for the fill: the page the press left, read by the act itself.
    expect(skeletons.map((k) => k.kind)).toEqual(['product-not-confirmed-local'])
    expect(fake.drawnReads).toEqual([])
  })

  it('remembers a store kind that shows no confirmation: the next fill asks that kind for none, and the other still (#1340)', async () => {
    const store = freshStore({ quiet: ['B0EXFRESH1'] })
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH1: 6 })
    await run(basketConfirm, {}, fake.ctx)
    await fake.runAfter()
    const first = fake.acts.length
    // The next fill: a Fresh line and a main-store one.
    await set(fake.ctx, { B0EXFRESH2: 1 })
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 1 }] }, fake.ctx)
    await run(basketConfirm, {}, fake.ctx)
    await fake.runAfter()
    const clicks = fake.acts
      .slice(first)
      .map((a) => [
        a.steps[0]?.kind === 'open' && a.steps[0].url.includes('almBrandId') ? 'local' : 'main',
        a.steps.some((x) => x.kind === 'click' && x.expect !== undefined),
      ])
    expect(clicks).toEqual([
      ['local', false],
      ['main', true],
    ])
    // A new confirmation list is tried again once: the flag holds the list it was learned with.
    expect(await unconfirmedFor(fake.ctx, 'local', LOCAL_SELECTORS.added)).toBe(true)
    expect(await unconfirmedFor(fake.ctx, 'local', '#a-new-confirmation')).toBe(false)
    expect(await unconfirmedFor(fake.ctx, 'main', MAIN_SELECTORS.added)).toBe(false)
  })

  it('writes one skeleton per stop code and store kind in a fill (#1340)', async () => {
    skeletons.length = 0
    const store = freshStore({
      quiet: ['B0EXFRESH1'],
      without: ['B0EXFRESH0', 'B0EXFRESH3'],
      mainMissing: ['B0EXAMPLE1'],
    })
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH0: 1, B0EXFRESH3: 1, B0EXFRESH1: 3 })
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 1 }] }, fake.ctx)
    await run(basketConfirm, {}, fake.ctx)
    await fake.runAfter()
    expect(skeletons.map((k) => k.kind).sort()).toEqual([
      'product-missing-local',
      'product-missing-main',
      'product-not-confirmed-local',
    ])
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
    // Every wait finds the store's own form or button, every click and each of its fallbacks the
    // button itself or nothing, and none of them anything on a cart.
    for (const s of localSteps(HOST, FRESH, ['B0EXFRESH1', 'B0EXFRESH2'])) {
      if (s.kind === 'wait') expect(product.querySelector(s.selector)?.contains(fresh)).toBe(true)
      if (s.kind !== 'wait' && s.kind !== 'click') continue
      const tried = s.kind === 'click' ? [s.selector, ...(s.or ?? [])] : [s.selector]
      if (s.kind === 'click') expect(product.querySelector(s.selector) === fresh).toBe(true)
      for (const sel of tried) {
        const el = product.querySelector(sel)
        if (s.kind === 'click') expect(el === fresh || el === null, sel).toBe(true)
        expect(cart.querySelector(sel) === null, sel).toBe(true)
      }
    }
  })

  it('keeps fixtures/acts/local-fill.json as localSteps(), LOCAL_NEVER and LOCAL_PACE_MS build it', () => {
    const file = JSON.parse(
      readFileSync(new URL('../fixtures/acts/local-fill.json', import.meta.url), 'utf8'),
    ) as { host: string; brand: string; units: string[]; pace: number; never: string[] }
    expect(file).toMatchObject({
      pace: LOCAL_PACE_MS,
      never: [...LOCAL_NEVER],
      steps: localSteps(file.host, file.brand, file.units),
    })
  })

  it('still takes the main-store lines of the same confirm to checkout, as before', async () => {
    const store = freshStore()
    const fake = await home(store)
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    await set(fake.ctx, { B0EXFRESH1: 1 })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(sent.cartUrl).toBe(at('/gp/aws/cart/add.html?ASIN.1=B0EXAMPLE1&Quantity.1=2'))
    expect(fake.acts.map((a) => a.opts.never)).toEqual([NEVER, LOCAL_NEVER])
    expect(fake.acts[0]?.steps).toEqual(cartSteps(HOST, sent.cartUrl ?? ''))
    expect(fake.acts[0]?.opts).toMatchObject({ end: 'hold', onStop: 'hand-over' })
    expect(sent.checkout).toMatchObject({ state: 'ready', units: 2 })
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 1 })
  })
})

const waitingIn = async (ctx: PluginContext) =>
  Object.fromEntries(
    (await run(basket, {}, ctx)).lines
      .filter((l) => l.state !== 'sent')
      .map((l) => [l.asin, l.quantity]),
  )

describe("the confirm's read-back (#1136)", () => {
  it("quotes the Fresh cart as read, at Amazon's prices, and names the line it doesn't hold", async () => {
    const store = freshStore({ drops: ['B0EXFRESH3'], before: { B0EXFRESH9: 1 } })
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH1: 2, B0EXFRESH2: 1, B0EXFRESH3: 1 })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    // Read once before the adds (#1331) and once after.
    expect(fake.fetched).toEqual(
      Array.from({ length: 2 }, () => `https://${HOST}/cart/localmarket?almBrandId=${FRESH}`),
    )
    // What the cart holds now, the owner's own bread too, at the cart's prices: never last paid.
    expect(sent.inCart).toEqual([
      {
        store: { brand: FRESH, name: 'Amazon Fresh' },
        lines: [
          { asin: 'B0EXFRESH9', name: 'Example Oat Bread', quantity: 1, price: usd(300) },
          { asin: 'B0EXFRESH1', name: 'Example Broccoli Crowns', quantity: 2, price: usd(229) },
          { asin: 'B0EXFRESH2', name: 'Example Frozen Peas', quantity: 1, price: usd(279) },
        ],
        subtotal: usd(300 + 2 * 229 + 279),
        link: `https://${HOST}/cart/localmarket?almBrandId=${FRESH}`,
      },
    ])
    expect(sent.missing).toEqual([
      { asin: 'B0EXFRESH3', name: 'Example Bananas', why: 'not-added' },
    ])
    // The lines the cart holds in full are sent; the bananas wait for the next confirm.
    expect(sent.lines.map((l) => [l.asin, l.state])).toEqual([
      ['B0EXFRESH1', 'sent'],
      ['B0EXFRESH2', 'sent'],
      ['B0EXFRESH3', 'added'],
    ])
    expect(await waitingIn(fake.ctx)).toEqual({ B0EXFRESH3: 1 })
  })

  it('says a line the cart holds fewer of, with its count, and keeps the rest waiting', async () => {
    const fake = await home(freshStore({ most: { B0EXFRESH1: 2 } }))
    await set(fake.ctx, { B0EXFRESH1: 3 })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(sent.missing).toEqual([
      { asin: 'B0EXFRESH1', name: 'Example Broccoli Crowns', why: 'fewer', inCart: 2 },
    ])
    // Only the one still to go in waits, so the next confirm doesn't double the two.
    expect(await waitingIn(fake.ctx)).toEqual({ B0EXFRESH1: 1 })
  })

  it('never reads the main cart as the Fresh one: a redirect there leaves the lines waiting, not read', async () => {
    const fake = await home(freshStore({ moved: true }))
    await set(fake.ctx, { B0EXFRESH1: 2 })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(sent.inCart).toEqual([])
    expect(sent.missing).toEqual([
      { asin: 'B0EXFRESH1', name: 'Example Broccoli Crowns', why: 'not-read' },
    ])
    // Its two presses count: nothing waits to go in twice.
    expect(await waitingIn(fake.ctx)).toEqual({})
    // A redirect is no changed page: no attention.
    expect((await run(overview, {}, fake.ctx)).source.attention).toBeNull()
  })

  it("tells Silas to quote the cart's subtotal, the missing line and the link, never the estimate, and that nothing was ordered", async () => {
    const words = basketConfirm.description
    for (const w of ['`inCart`', 'subtotal', '`missing`', 'never quote `estimate`']) {
      expect(words).toContain(w)
    }
    expect(words).toMatch(/nothing was ordered/i)
    // A checkout ask's answer holds each of those (an estimate beside the cart read); the owner's
    // Run on a held confirm says them in its words.
    const fake = await home(freshStore({ drops: ['B0EXFRESH3'] }))
    await set(fake.ctx, { B0EXFRESH1: 2, B0EXFRESH3: 1 })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(sent.estimate).not.toBeNull()
    expect(sent.inCart?.map((c) => c.subtotal)).toEqual([usd(2 * 229)])
    const fresh = `https://${HOST}/cart/localmarket?almBrandId=${FRESH}`
    const told = plugin.actions.find((a) => a.contract === basketConfirm)?.told?.(sent) ?? ''
    expect(told.split('\n')).toEqual([
      `In your Amazon Fresh cart: 2 items, $4.58 · 1 not added: Example Bananas. ${fresh}`,
      `Example Bananas (not added): ${localProductUrl(HOST, 'B0EXFRESH3', FRESH)}`,
      'Nothing was ordered: it waits in your cart on Amazon.',
    ])
  })

  it('reports once on Telegram when the fill ends: each cart at Amazon’s prices, what is missing and why, the links, and that nothing was ordered (#1332)', async () => {
    const store = freshStore({ drops: ['B0EXFRESH3'] })
    const fake = await home(store)
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 1 }] }, fake.ctx)
    await set(fake.ctx, { B0EXFRESH1: 2, B0EXFRESH3: 1 })
    // From Telegram: the command hands over the same fill, and answers at once.
    const command = plugin.commands.find((c) => c.command === 'amazon')
    const reply = (await command?.run('confirm', fake.ctx))?.text ?? ''
    expect(reply.split('\n')).toEqual([
      '**Amazon:** Confirmed 4 items.',
      'Filling your Amazon Fresh and Amazon carts… A message says what went in once it’s done; nothing is ordered.',
    ])
    expect(fake.raised).toEqual([])
    await fake.runAfter()
    // The main line went in the main cart the same way, product page and all: never a checkout.
    expect(Object.fromEntries(store.main)).toEqual({ B0EXAMPLE1: 1 })
    expect(fake.places).toEqual([])
    const fresh = `https://${HOST}/cart/localmarket?almBrandId=${FRESH}`
    expect(fake.raised).toHaveLength(1)
    expect(fake.raised[0]?.message.text.split('\n')).toEqual([
      '**Amazon:** Filled your Amazon Fresh and Amazon carts, but not everything went in.',
      `In your Amazon Fresh cart: 2 items, $4.58. ${fresh}`,
      'Not in it: Example Bananas (not added). It waits in the basket.',
      `In your Amazon cart: 1 item, $4.79. https://${HOST}/gp/cart/view.html`,
      'Nothing was ordered: look the cart over on Amazon and buy there.',
    ])
    expect(await waitingIn(fake.ctx)).toEqual({ B0EXFRESH3: 1 })
  })

  it('puts in only what a cart doesn’t hold yet: one of a line of 3 it holds 2 of, none of one it holds in full (#1331)', async () => {
    const store = freshStore({ before: { B0EXFRESH1: 2, B0EXFRESH2: 1 } })
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH1: 3, B0EXFRESH2: 1 })
    await run(basketConfirm, {}, fake.ctx)
    await fake.runAfter()
    // One act of one unit: the broccoli's third; the peas were in already.
    expect(opened(fake.acts)).toEqual([[localProductUrl(HOST, 'B0EXFRESH1', FRESH)]])
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 3, B0EXFRESH2: 1 })
    expect(await waitingIn(fake.ctx)).toEqual({})
    // Asked again after that, nothing goes in twice: every line is in the cart.
    await expect(run(basketConfirm, {}, fake.ctx)).rejects.toMatchObject({ code: 'all_in_cart' })
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 3, B0EXFRESH2: 1 })
  })

  it('presses nothing for a main-store line the main cart holds in full, and sends it (#1331)', async () => {
    const store = freshStore({ mainBefore: { B0EXAMPLE1: 1 } })
    const fake = await home(store)
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 1 }] }, fake.ctx)
    await run(basketConfirm, {}, fake.ctx)
    await fake.runAfter()
    expect(fake.acts).toEqual([])
    expect(Object.fromEntries(store.main)).toEqual({ B0EXAMPLE1: 1 })
    expect((await run(basket, {}, fake.ctx)).lines.map((l) => l.state)).toEqual(['sent'])
    expect(fake.raised[0]?.message.text).toContain(
      `In your Amazon cart: 1 item, $4.79. https://${HOST}/gp/cart/view.html`,
    )
  })

  it('ends the fill at a sign-in on the first read of a cart, pressing nothing (#1331)', async () => {
    const store = freshStore()
    const signIn: Store['page'] = (url) =>
      new URL(url).pathname === '/cart/localmarket'
        ? { url, html: fixture('sign-in.html') }
        : store.page(url)
    const fake = await home({ ...store, page: signIn })
    await set(fake.ctx, { B0EXFRESH1: 2 })
    await run(basketConfirm, {}, fake.ctx)
    await fake.runAfter()
    expect(fake.acts).toEqual([])
    expect(await waitingIn(fake.ctx)).toEqual({ B0EXFRESH1: 2 })
    expect(fake.raised[0]?.message.text).toContain('Amazon wants you to sign in')
  })

  it('starts the closed browser first, then fills the Fresh cart (#1334)', async () => {
    const store = freshStore()
    const fake = await home(store, undefined, true)
    await set(fake.ctx, { B0EXFRESH1: 2 })
    await run(basketConfirm, {}, fake.ctx)
    expect(fake.wakes.count).toBe(0)
    await fake.runAfter()
    expect(fake.wakes.count).toBe(1)
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 2 })
    expect(await waitingIn(fake.ctx)).toEqual({})
  })

  it('refuses a confirm while its fill runs (#1332)', async () => {
    const fake = await home()
    await set(fake.ctx, { B0EXFRESH1: 1 })
    await fillUnderWay(run, fake.ctx)
    await expect(run(basketConfirm, {}, fake.ctx)).rejects.toMatchObject({
      code: 'fill_running',
      status: 409,
      next: 'Wait for its message, then ask again.',
    })
  })

  it('gives two confirms a moment apart one fill and one report (#1332)', async () => {
    const store = freshStore()
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH1: 2 })
    await run(basketConfirm, {}, fake.ctx)
    await run(basketConfirm, {}, fake.ctx)
    expect(fake.handed).toHaveLength(2)
    await fake.runAfter()
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 2 })
    expect((await fake.ctx.db.select().from(fills)).map((f) => f.state)).toEqual(['done'])
    expect(fake.raised.map((r) => r.alert)).toEqual(['amazon.cartFilled'])
    // Every line is in the cart now: the next confirm says so.
    await expect(run(basketConfirm, {}, fake.ctx)).rejects.toMatchObject({ code: 'all_in_cart' })
  })

  it('leaves nothing behind when core drops the hand-over of a confirm that then failed, and the next confirm fills (#1332)', async () => {
    const store = freshStore()
    const fake = await home(store)
    await set(fake.ctx, { B0EXFRESH1: 1 })
    // Core never starts what a call that failed after handing it over gave it.
    const dropped = { ...fake.ctx, after: () => undefined }
    await run(basketConfirm, {}, dropped)
    expect(await fake.ctx.db.select().from(fills)).toEqual([])
    await run(basketConfirm, {}, fake.ctx)
    await fake.runAfter()
    expect(Object.fromEntries(store.cart)).toEqual({ B0EXFRESH1: 1 })
    expect(fake.raised).toHaveLength(1)
  })

  it('reports a fill a core stop cut short once, with what went in, however the next start races (#1332)', async () => {
    const fake = await home()
    await set(fake.ctx, { B0EXFRESH1: 3, B0EXFRESH2: 1 })
    // An earlier core start's fill, stopped after its Fresh read-back settled the broccoli.
    await fake.ctx.db.insert(fills).values({
      state: 'running',
      via: 'telegram',
      lines: JSON.stringify([
        { asin: 'B0EXFRESH1', quantity: 3, brand: FRESH },
        { asin: 'B0EXFRESH2', quantity: 1, brand: FRESH },
      ]),
      settled: JSON.stringify(['B0EXFRESH1']),
      start: 'an-earlier-start',
      startedAt: NOW.toISOString(),
      day: '2026-04-02',
    })
    const again = amazonPlugin({
      fetchPicture: () => Promise.reject(new Error('no pictures here')),
      writeSkeleton: () => Promise.resolve(),
    })
    const action = again.actions.find((a) => a.contract === basketConfirm)
    // The state check and a confirm at once: one closes the row, and only it reports.
    const [status] = await Promise.all([
      again.status?.(fake.ctx),
      action?.run(basketConfirm.input.parse({}), fake.ctx),
    ])
    expect(status).toEqual({ state: 'ready' })
    expect(fake.raised.map((r) => r.message.text.split('\n'))).toEqual([
      [
        '**Amazon:** The cart fill stopped when Silas restarted.',
        `In your Amazon Fresh cart: 3x Example Broccoli Crowns. https://${HOST}/cart/localmarket?almBrandId=${FRESH}`,
        'The rest waits in the basket for your next ask. Nothing was ordered.',
      ],
    ])
    expect((await fake.ctx.db.select().from(fills)).map((f) => [f.state, f.ended])).toEqual([
      ['stopped', 'stopped'],
    ])
  })
})

describe("the review's fixes (#1134, #1136)", () => {
  it('gives /amazon the confirm’s time, and a call cut short still settles what went in', async () => {
    expect(plugin.commands.find((c) => c.command === 'amazon')?.timeoutMs).toBe(
      basketConfirm.timeoutMs,
    )
    const store = freshStore()
    const call = new AbortController()
    let acts = 0
    const act: Store['act'] = (steps, opts) => {
      acts += 1
      if (acts === 2) {
        // The call's time runs out while the second act is under way.
        call.abort()
        throw new DOMException('The operation was aborted.', 'AbortError')
      }
      return store.act(steps, opts)
    }
    const fake = await home({ ...store, act }, call.signal)
    await set(fake.ctx, { B0EXFRESH1: 6 })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(sent.note).toBe('The browser gave no answer in time.')
    // Read once before the adds (#1331); after the time ran out, never again.
    expect(fake.fetched).toEqual([`https://${HOST}/cart/localmarket?almBrandId=${FRESH}`])
    // The four that went in count; only the two still to press wait.
    expect(sent.missing).toEqual([
      { asin: 'B0EXFRESH1', name: 'Example Broccoli Crowns', why: 'not-read' },
    ])
    expect(await waitingIn(fake.ctx)).toEqual({ B0EXFRESH1: 2 })
  })

  it('still reads the cart when the filling ended early, and only the rest waits', async () => {
    const store = freshStore()
    let acts = 0
    const act: Store['act'] = (steps, opts) => {
      acts += 1
      // The second act gets no answer from the browser.
      return acts === 2 ? 'timeout' : store.act(steps, opts)
    }
    const fake = await home({ ...store, act })
    await set(fake.ctx, { B0EXFRESH1: 6 })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    // Read once before the adds (#1331) and once after.
    expect(fake.fetched).toEqual(
      Array.from({ length: 2 }, () => `https://${HOST}/cart/localmarket?almBrandId=${FRESH}`),
    )
    expect(sent.missing).toEqual([
      { asin: 'B0EXFRESH1', name: 'Example Broccoli Crowns', why: 'fewer', inCart: 4 },
    ])
    expect(await waitingIn(fake.ctx)).toEqual({ B0EXFRESH1: 2 })
  })

  it('with acting on, /amazon points at the carts and never asks for another Add to cart', async () => {
    const fake = await home()
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 1 }] }, fake.ctx)
    await set(fake.ctx, { B0EXFRESH1: 1 })
    await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    const command = plugin.commands.find((c) => c.command === 'amazon')
    const text = (await command?.run('', fake.ctx))?.text ?? ''
    expect(text).toContain(`Sent: in your Amazon cart. https://${HOST}/gp/cart/view.html`)
    expect(text).toContain(
      `In your Amazon Fresh cart: https://${HOST}/cart/localmarket?almBrandId=${FRESH}`,
    )
    expect(text).not.toMatch(/press Add to cart/)
  })
})
