// The checkout (ADR-0054, #1048, #1049) on the server, with the fake context playing the owner's
// browser: an act walks the hand-written add, cart and review pages as the extension would (each
// selector must be on its page, a click on a `never` selector is refused), so the portal's
// selectors are checked against its own pages. Invented products, address and card only; no test
// places an order anywhere.
import type { ActionContract, ActOptions, ActResult, ActStep, PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  basket,
  basketAdd,
  basketConfirm,
  checkoutBuy,
  checkoutCancel,
  checkoutEdit,
  checkoutUsual,
  importOrders,
} from '../contract.ts'
import {
  cartSteps,
  checkoutReady,
  lastFourOf,
  NEVER,
  parseCheckout,
  SELECTORS,
} from '../server/checkout.ts'
import { has, parseHtml } from '../server/html.ts'
import { amazonPlugin } from '../server/index.ts'
import { basket as basketRows } from '../server/schema.ts'
import { fixture } from './fixtures.ts'

const NOW = new Date('2026-04-02T12:00:00.000Z')
const HOST = 'www.amazon.com'
const at = (path: string) => `https://${HOST}${path}`
const plugin = amazonPlugin({ fetchPicture: () => Promise.reject(new Error('no pictures here')) })

const run = async <I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const CSV = [
  'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
  'Amazon.com,111-0000001-0000001,2026-03-01T15:00:00Z,USD,4.99,B0EXAMPLE1,2,Closed,Example Oat Drink 1 L',
  '',
].join('\n')

const PAGES: Record<string, string> = {
  [at('/gp/aws/cart/add.html')]: fixture('checkout-add.html'),
  [at('/gp/cart/view.html')]: fixture('checkout-cart.html'),
  [at('/checkout')]: fixture('checkout-review.html'),
  [at('/thanks')]: fixture('checkout-placed.html'),
}
const CLICKS: Record<string, string> = {
  [SELECTORS.add]: at('/gp/cart/view.html'),
  [SELECTORS.proceed]: at('/checkout'),
}

/** Walks an act over hand-written pages, as the extension would stop it. */
function walker(pages: Record<string, string>) {
  return (steps: readonly ActStep[], opts: ActOptions): Partial<ActResult> => {
    let url = ''
    let ran = 0
    let page: ActResult['page'] = null
    const stop = (code: NonNullable<ActResult['stop']>): Partial<ActResult> => ({
      ran,
      stop: code,
      end: opts.onStop === 'hand-over' ? 'handed-over' : 'closed',
      ticket: null,
      page: null,
    })
    for (const step of steps) {
      if (step.kind === 'open') url = step.url.split('?')[0] ?? step.url
      const html = pages[url]
      if (html === undefined) return stop('control-not-found')
      const doc = parseHtml(html)
      if (step.kind === 'wait' && !has(doc, step.selector)) return stop('control-not-found')
      if (step.kind === 'click') {
        if ((opts.never ?? []).includes(step.selector)) return stop('buy-control')
        if (!has(doc, step.selector)) return stop('control-not-found')
        url = CLICKS[step.selector] ?? url
      }
      if (step.kind === 'type') return stop('refused-field')
      if (step.kind === 'read') page = { status: 200, url, html }
      ran += 1
    }
    return {
      ran,
      end: opts.end === 'hold' ? 'held' : 'closed',
      ticket: 'ticket-1',
      page,
      stop: null,
    }
  }
}

const lines: string[] = []
const log = {
  info: (fields: object, msg?: string) => lines.push(JSON.stringify([fields, msg])),
  warn: (fields: object, msg?: string) => lines.push(JSON.stringify([fields, msg])),
  error: (fields: object, msg?: string) => lines.push(JSON.stringify([fields, msg])),
  debug: () => undefined,
  child: () => log,
} as unknown as NonNullable<FakeContextOptions['log']>

/** A home with an order, the owner's browser linked, the store allowed and acting on there. */
async function home(browser: FakeContextOptions['browser'] = {}, pages = PAGES) {
  const fake = fakeContext({
    now: NOW,
    log,
    db: testDb(plugin.migrations),
    browser: {
      state: { linked: true, allowed: [HOST], drawn: [HOST], acting: [HOST] },
      page: (url) => ({ url, html: '<html></html>' }),
      act: walker(pages),
      place: () => ({
        page: { status: 200, url: at('/thanks'), html: fixture('checkout-placed.html') },
      }),
      ...browser,
    },
  })
  await run(importOrders, { csv: CSV }, fake.ctx)
  await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
  return fake
}

describe('the cart taken to checkout (#1048)', () => {
  it('runs the steps in order after a confirm, holds the checkout, and Edit hands the tab over', async () => {
    const fake = await home()
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(fake.acts).toHaveLength(1)
    const act = fake.acts[0]
    expect(act?.steps.map((s) => s.kind)).toEqual([
      'open',
      'wait',
      'click',
      'open',
      'wait',
      'click',
      'wait',
      'read',
    ])
    expect(act?.steps[0]).toEqual({ kind: 'open', url: sent.cartUrl })
    expect(act?.opts).toMatchObject({ end: 'hold', onStop: 'hand-over', never: NEVER })
    expect(sent.checkout).toMatchObject({ state: 'ready', units: 2, count: 2 })
    // Nothing is typed anywhere in this act.
    expect(act?.steps.some((s) => s.kind === 'type')).toBe(false)
    const edited = await run(checkoutEdit, { id: sent.checkout?.id ?? 0 }, fake.ctx)
    expect(fake.releases).toEqual([{ ticket: 'ticket-1', how: 'hand-over' }])
    expect(edited.state).toBe('edited')
    expect((await run(basket, {}, fake.ctx)).checkout?.line).toBe(
      'At checkout in your browser: finish it on Amazon, or leave it.',
    )
  })

  it('declares place-order, buy-now and one-click as never, and an act pressing one is refused', async () => {
    for (const s of ['input[name=placeYourOrder1]', '#buy-now-button', '#one-click-button']) {
      expect(NEVER).toContain(s)
    }
    // The cart act never clicks a never control.
    const clicks = cartSteps(HOST, at('/gp/aws/cart/add.html')).flatMap((s) =>
      s.kind === 'click' ? [s.selector] : [],
    )
    expect(clicks.filter((c) => NEVER.includes(c))).toEqual([])
    // A page whose proceed control is the place-order one: the walker refuses, the act stops.
    const fake = await home({
      act: (steps, opts) => walker(PAGES)(steps, { ...opts, never: [...NEVER, SELECTORS.proceed] }),
    })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(sent.checkout).toMatchObject({ state: 'stopped' })
    expect(fake.places).toEqual([])
  })

  it('stops with how far it got when a control is missing, and the confirm keeps its link', async () => {
    const fake = await home(
      {},
      { ...PAGES, [at('/gp/cart/view.html')]: fixture('checkout-cart-moved.html') },
    )
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(sent.checkout).toMatchObject({
      state: 'stopped',
      line: 'The cart is filled; the cart page did not show Proceed to checkout. The tab is in front of you in the browser.',
    })
    expect(new URL(sent.cartUrl ?? '').pathname).toBe('/gp/aws/cart/add.html')
    // The add went in before the stop: the cart holds the line, so it is sent (#1331).
    expect((await run(basket, {}, fake.ctx)).lines.map((l) => l.state)).toEqual(['sent'])
  })

  it('fills without a checkout unless asked, and on the ask takes a cart a fill filled straight to checkout (#1332)', async () => {
    const fake = await home()
    // No ask for checkout: the fill goes after the call, and nothing here opens a checkout.
    const fill = await run(basketConfirm, { via: 'widget' }, fake.ctx)
    expect([fill.checkout, fake.acts.length, fake.handed.length]).toEqual([undefined, 0, 1])
    await fake.runAfter()
    const filling = fake.acts.length
    expect(filling).toBeGreaterThan(0)
    expect(fake.acts.every((a) => a.opts.end === 'close')).toBe(true)
    // Say the fill put both in the main cart; then "take it to checkout": no add, only the cart.
    await fake.ctx.db.update(basketRows).set({ state: 'sent', sentAt: NOW.toISOString() })
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(fake.acts[filling]?.steps).toEqual(cartSteps(HOST, at('/gp/aws/cart/add.html')).slice(3))
    expect(fake.acts[filling]?.opts).toMatchObject({
      end: 'hold',
      onStop: 'hand-over',
      never: NEVER,
    })
    expect(sent.checkout).toMatchObject({ state: 'ready', units: 2, count: 2 })
    expect(fake.places).toEqual([])
  })

  it('leaves the main lines waiting when the act stops before the cart (#1331)', async () => {
    const fake = await home(
      {},
      { ...PAGES, [at('/gp/aws/cart/add.html')]: fixture('changed.html') },
    )
    const sent = await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(sent.checkout).toMatchObject({
      state: 'stopped',
      line: "Amazon's add page didn't show its button: the cart is not filled. The tab is in front of you in the browser.",
    })
    expect(sent.lines.map((l) => l.state)).toEqual(['added'])
    expect((await run(basket, {}, fake.ctx)).lines.map((l) => [l.state, l.quantity])).toEqual([
      ['added', 2],
    ])
  })

  it('with acting off, goes to no checkout: refused acting_off, with no act and no message (#1334)', async () => {
    const fake = await home({ state: { linked: true, allowed: [HOST], drawn: [HOST] } })
    await expect(run(basketConfirm, { checkout: true }, fake.ctx)).rejects.toMatchObject({
      code: 'acting_off',
    })
    expect(fake.acts).toEqual([])
    expect(fake.raised).toEqual([])
  })
})

describe('the checkout check (#1049)', () => {
  it('reads the address, the last four, the total and the count, and never more than four digits', () => {
    const seen = parseCheckout(fixture('checkout-review.html'), 'USD')
    expect(seen).toMatchObject({
      lastFour: '4242',
      total: { minor: 1234, currency: 'USD' },
      count: 2,
    })
    expect(seen.address).toContain('12 Example Lane')
    const long = parseCheckout(fixture('checkout-review-long.html'), 'USD')
    expect(long.lastFour).toBe('4242')
    // The card's text goes nowhere when it shows a longer number: only the total is expected.
    expect(long.expect.map((e) => e.selector)).toEqual(['td.grand-total-price', 'div#shipaddress'])
    expect(JSON.stringify(long.expect)).not.toContain('4111')
    expect(lastFourOf('Visa •••• 1234')).toBe('1234')
    expect(lastFourOf('Karte endet mit 9876')).toBe('9876')
  })

  it('offers "These are my usual ones" first, then says as usual, or exactly what differs', async () => {
    const fake = await home()
    const first = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    expect(first).toMatchObject({ learn: true, passed: false, canBuy: false })
    expect(first?.checks[0]).toMatch(
      /^First checkout: the card ending in 4242, delivering to the address on Amazon’s checkout/,
    )
    await run(checkoutUsual, { learn: first?.id ?? 0 }, fake.ctx)
    await run(checkoutCancel, { id: first?.id ?? 0 }, fake.ctx)

    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    const usual = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    expect(usual).toMatchObject({ passed: true, canBuy: true, learn: false })
    expect(usual?.checks).toEqual([
      'Address and card as usual (the card ends in 4242).',
      'It holds 2 items, as you confirmed.',
      'Total $12.34; the cart you confirmed came to about $9.98 before tax and delivery.',
    ])
    await run(checkoutCancel, { id: usual?.id ?? 0 }, fake.ctx)

    // Another card, then another address.
    await run(checkoutUsual, { card: '1234' }, fake.ctx)
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    const card = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    expect(card?.checks[0]).toBe('The card ends in 4242, not your usual 1234.')
    expect(card?.canBuy).toBe(false)
    await run(checkoutCancel, { id: card?.id ?? 0 }, fake.ctx)
    await run(checkoutUsual, { card: '4242' }, fake.ctx)
    fake.secrets.set(
      'usual-address',
      JSON.stringify({ label: 'Elsewhere', fingerprint: '0'.repeat(64) }),
    )
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    const away = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    expect(away?.checks).toContain('The address is not your usual one.')
    // The address's label never goes into the check's lines.
    expect(JSON.stringify(away?.checks)).not.toContain('Example Lane')
    expect(away?.canBuy).toBe(false)
  })

  it('places only on the owner’s Buy now, once, within the ceilings', async () => {
    const fake = await home()
    const first = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    await run(checkoutUsual, { learn: first?.id ?? 0 }, fake.ctx)
    await run(checkoutCancel, { id: first?.id ?? 0 }, fake.ctx)
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    const ready = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    const placed = await run(checkoutBuy, { id: ready?.id ?? 0 }, fake.ctx)
    expect(placed).toMatchObject({
      state: 'placed',
      line: 'Ordered: Amazon order 113-0000009-0000009.',
    })
    expect(fake.places).toEqual([
      {
        ticket: 'ticket-1',
        opts: {
          control: SELECTORS.place,
          expect: [
            { selector: 'td.grand-total-price', text: '$12.34' },
            { selector: 'span.pmts-instrument-number-tail', text: 'Example Card ending in 4242' },
            {
              selector: 'div#shipaddress',
              text: 'Sam Example 12 Example Lane Sampletown, EX 00000',
            },
          ],
        },
      },
    ])
    // Once per checkout.
    await expect(run(checkoutBuy, { id: ready?.id ?? 0 }, fake.ctx)).rejects.toMatchObject({
      code: 'not_ready',
    })
    expect(checkoutBuy.tool).toBe(false)
    expect(checkoutBuy.automatable).toBe(false)

    // Over the owner's ceiling per order: Buy now is off, and pressing it places nothing.
    const low = await home({}, PAGES)
    const one = (await run(basketConfirm, { via: 'widget', checkout: true }, low.ctx)).checkout
    await run(checkoutUsual, { learn: one?.id ?? 0 }, low.ctx)
    await run(checkoutCancel, { id: one?.id ?? 0 }, low.ctx)
    const wants = { buyCeiling: 10 }
    const ctx = { ...low.ctx, wants: () => Promise.resolve(wants) }
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, ctx)
    const dear = (await run(basketConfirm, { via: 'widget', checkout: true }, ctx)).checkout
    expect(dear?.canBuy).toBe(false)
    expect(dear?.whyNot).toMatch(/over your ceiling of \$10\.00 an order/)
    await expect(run(checkoutBuy, { id: dear?.id ?? 0 }, ctx)).rejects.toMatchObject({
      code: 'not_buyable',
    })
    expect(low.places).toEqual([])
  })

  it('marks a press with no answer back as maybe placed: never pressed again, counted for the day', async () => {
    const fake = await home({ place: () => 'timeout' })
    const first = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    await run(checkoutUsual, { learn: first?.id ?? 0 }, fake.ctx)
    await run(checkoutCancel, { id: first?.id ?? 0 }, fake.ctx)
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    const ready = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    await expect(run(checkoutBuy, { id: ready?.id ?? 0 }, fake.ctx)).rejects.toMatchObject({
      code: 'not_placed',
      message: expect.stringMatching(/may have been placed: check Your Orders/) as unknown,
    })
    expect((await run(basket, {}, fake.ctx)).checkout).toMatchObject({
      state: 'unsure',
      canBuy: false,
    })
    await expect(run(checkoutBuy, { id: ready?.id ?? 0 }, fake.ctx)).rejects.toMatchObject({
      code: 'not_ready',
    })
    expect(fake.places).toHaveLength(1)
    // It counts toward the day: with a ceiling of 20 a day, the next $12.34 is over it.
    const ctx = { ...fake.ctx, wants: () => Promise.resolve({ buyDayCeiling: 20 }) }
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, ctx)
    const next = (await run(basketConfirm, { via: 'widget', checkout: true }, ctx)).checkout
    expect(next?.whyNot).toMatch(/over your ceiling of \$20\.00 a day/)
  })

  it('places nothing for a press that is not the owner’s', async () => {
    const fake = await home({ pressed: false })
    const first = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    await run(checkoutUsual, { learn: first?.id ?? 0 }, fake.ctx)
    await run(checkoutCancel, { id: first?.id ?? 0 }, fake.ctx)
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    const ready = (await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)).checkout
    await expect(run(checkoutBuy, { id: ready?.id ?? 0 }, fake.ctx)).rejects.toMatchObject({
      code: 'not_placed',
      message: 'Only your own Buy now press places an order.',
    })
    expect(fake.places).toEqual([])
  })

  it('answers a chat confirm with the Telegram message and its buttons, never a body’s', async () => {
    const fake = await home()
    const chat = (await run(basketConfirm, { checkout: true }, fake.ctx)).checkout
    expect(fake.raised).toHaveLength(1)
    expect(fake.raised[0]).toMatchObject({ alert: 'amazon.checkoutReady', key: String(chat?.id) })
    // Not learned yet: no Buy now, only Edit and Cancel.
    expect(fake.raised[0]?.message.buttons).toEqual([
      [
        { text: 'Edit', id: 'edit' },
        { text: 'Cancel', id: 'cancel' },
      ],
    ])
    const answer = await checkoutReady.onButton(
      { key: String(chat?.id), button: 'cancel' },
      fake.ctx,
    )
    expect(answer).toMatchObject({
      resolve: true,
      text: '**Amazon:** Not placed. What Silas added stays in your Amazon cart.',
    })
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 1 }] }, fake.ctx)
    await run(basketConfirm, { via: 'widget', checkout: true }, fake.ctx)
    expect(fake.raised).toHaveLength(1)
  })

  it('keeps the address and the digits out of every event, log line and daily line', async () => {
    lines.length = 0
    const fake = await home()
    const first = (await run(basketConfirm, { checkout: true }, fake.ctx)).checkout
    await run(checkoutUsual, { learn: first?.id ?? 0 }, fake.ctx)
    await run(checkoutCancel, { id: first?.id ?? 0 }, fake.ctx)
    await run(basketAdd, { items: [{ query: 'oat drink', quantity: 2 }] }, fake.ctx)
    const ready = (await run(basketConfirm, { checkout: true }, fake.ctx)).checkout
    await run(checkoutBuy, { id: ready?.id ?? 0 }, fake.ctx)
    const daily = await plugin.knows?.dailyLine('2026-04-02', fake.ctx)
    const out = JSON.stringify([fake.emitted, lines, daily ?? null])
    for (const secret of ['4242', 'Example Lane', 'Sampletown', 'Sam Example']) {
      expect(out, secret).not.toContain(secret)
    }
    // Kept only encrypted, and only the last four and a fingerprint.
    expect(fake.secrets.get('usual-card')).toBe('4242')
    expect(Object.keys(JSON.parse(fake.secrets.get('usual-address') ?? '{}') as object)).toEqual([
      'label',
      'fingerprint',
    ])
    expect(fake.secrets.get('usual-address')).toMatch(/"fingerprint":"[0-9a-f]{64}"/)
  })
})
