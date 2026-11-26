// @vitest-environment jsdom
// Amazon's body in the console's pane (#1270, ADR-0069 decision 6): with long made-up product
// names, nothing in it holds the body wider than the pane. The pane hears the body's narrowest
// width (its min-content), so one product name that never wrapped set it at over 1000 px. jsdom
// has no layout, so this holds the styles that let every name wrap; apps/ui/e2e/amazon.spec.ts
// measures the widths in a browser. Every tab's panel stays mounted, so one render holds them all.
// Synthetic data only.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext, type WidgetPage } from '@silas/ui'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  arriving,
  checkoutUsualView,
  orderList,
  overview,
  prices,
  wishes,
  type Basket,
  type BasketLine,
  type Order,
  type PriceMove,
  type Usual,
  type Wish,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const AT = '2026-01-05T10:00:00.000Z'
const usd = (minor: number) => ({ minor, currency: 'USD' })
/** 111 characters, with spaces. */
const LONG =
  'Zorbulon ultra-concentrated lavender and cedarwood laundry detergent pods, family size refill pouch, 150 count'
/** 72 characters, with spaces. */
const MID = 'Quillet stainless steel insulated travel mug with leakproof lid, 20 ounce'
/** 40 characters with no space: a model code, or a word no line can break. */
const BARE = 'ZORBULONFAMILYSIZEREFILLSAVINGSCODE20261'
const NAMES = [LONG, MID, BARE]
const FRESH = { brand: 'U3ludGhldGlj', name: 'Synthetic Neighbourhood Grocery Market Express' }
const dp = (asin: string) => `https://www.amazon.com/dp/${asin}`

const product = (asin: string, name: string): Usual => ({
  asin,
  name,
  times: 6,
  units: 9,
  lastAt: AT,
  lastPrice: usd(1299),
  url: dp(asin),
  image: null,
  priceNow: { minor: 1549, currency: 'USD', seenAt: AT },
  lowest: usd(1199),
  store: null,
})
const top = [product('B0ZORB0001', LONG), product('B0ZORB0002', BARE), product('B0ZORB0003', MID)]
const line = (p: Usual, over: Partial<BasketLine> = {}): BasketLine => ({
  ...p,
  quantity: 2,
  query: null,
  price: p.lastPrice,
  state: 'proposed',
  why: 'usual',
  from: null,
  ...over,
})
const basket: Basket = {
  lines: top.map((p, i) => line(p, i === 0 ? { store: FRESH, state: 'sent' } : {})),
  units: 6,
  cartUrl: 'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B0ZORB0001&Quantity.1=2',
  localLinks: [
    {
      store: FRESH,
      cartUrl: 'https://www.amazon.com/cart/localmarket',
      products: [
        { asin: 'B0ZORB0001', name: LONG, quantity: 2, url: dp('B0ZORB0001') },
        { asin: 'B0ZORB0002', name: BARE, quantity: 1, url: dp('B0ZORB0002') },
      ],
    },
  ],
  estimate: usd(5196),
  sentAt: AT,
}

const wish = (id: number, words: string, state: Wish['state'], over: Partial<Wish> = {}): Wish => ({
  id,
  words,
  quantity: 2,
  maxPrice: usd(2000),
  note: null,
  state,
  waiting: null,
  candidates: [],
  askedAt: AT,
  ...over,
})
const open: Wish[] = [
  wish(1, LONG, 'pick', {
    candidates: NAMES.map((name, i) => ({
      asin: `B0CAND000${String(i)}`,
      name,
      price: usd(1899),
      listPrice: usd(2499),
      deal: 'Limited time deal',
      rating: 4.6,
      ratings: 12873,
      delivery: 'FREE delivery Tomorrow by 10pm',
      image: null,
      url: dp(`B0CAND000${String(i)}`),
    })),
  }),
  wish(2, BARE, 'looking', { waiting: `Waits for the browser to open the search for ${BARE}` }),
  wish(3, MID, 'none'),
]

const order = (id: string, status: Order['status'], names: string[]): Order => ({
  orderId: id,
  orderedAt: AT,
  day: '2026-01-05',
  total: usd(5196),
  status,
  expectedDay: '2026-01-06',
  deliveredDay: null,
  url: `https://www.amazon.com/gp/your-account/order-details?orderID=${id}`,
  items: names.map((name, i) => ({
    asin: `B0ORDR000${String(i)}`,
    name,
    quantity: 2,
    unitPrice: usd(1299),
    image: null,
    url: dp(`B0ORDR000${String(i)}`),
  })),
})
const orders = [
  order('111-0000001-0000001', 'out-for-delivery', [LONG, BARE, MID, LONG]),
  order('111-0000002-0000002', 'shipped', [BARE]),
]

const move = (asin: string, name: string, direction: PriceMove['direction']): PriceMove => ({
  asin,
  name,
  paid: usd(1299),
  paidDay: '2025-12-05',
  now: usd(direction === 'up' ? 1549 : 1099),
  nowDay: '2026-01-05',
  pct: direction === 'up' ? 19 : -15,
  direction,
  times: 6,
  url: dp(asin),
  image: null,
})

const source = {
  linked: true,
  away: false,
  allowed: true,
  drawn: true,
  acting: false,
  extensionOld: false,
  paused: false,
  readAt: AT,
  ordersAt: AT,
  attention: null,
} as const

function show(page: WidgetPage) {
  const core = new MockCore()
    .handle(overview, (): z.input<(typeof overview)['output']> => ({
      orders: 40,
      lines: 120,
      firstAt: AT,
      lastAt: AT,
      importedAt: AT,
      top,
      basket,
      arriving: 2,
      arrivingToday: 0,
      source,
      store: 'www.amazon.com',
    }))
    .handle(wishes, () => ({ wishes: open }))
    .handle(arriving, () => ({ orders }))
    .handle(orderList, () => ({ orders, more: false }))
    .handle(prices, () => ({
      today: '2026-01-05',
      moves: [move('B0ZORB0001', LONG, 'up'), move('B0ZORB0002', BARE, 'down')],
    }))
    .handle(checkoutUsualView, () => ({
      card: null,
      address: null,
      ceilings: { order: 150, day: 300, currency: 'USD', own: false },
    }))
  const widget = createElement(WidgetPageContext.Provider, { value: page }, createElement(Widget))
  const client = core.client({ plugin: 'amazon' })
  return render(createElement(CoreProvider, { client, children: widget }))
}

/** The element and its parents up to the body's frame, nearest first. */
function upFrom(el: HTMLElement, root: HTMLElement): HTMLElement[] {
  const chain: HTMLElement[] = []
  for (let at: HTMLElement | null = el; at !== null && at !== root; at = at.parentElement) {
    chain.push(at)
  }
  return chain
}

/**
 * Every element whose own text holds a long name: its words wrap (none of it or its parents keeps
 * one line), a word longer than the line breaks anywhere (overflow-wrap is inherited, so the
 * nearest that sets it says anywhere), a name cut after its lines carries the whole name on hover,
 * and in a row beside a picture or a button it may shrink below its words.
 */
function expectEveryLongNameWraps(root: HTMLElement) {
  const holders = [...root.querySelectorAll<HTMLElement>('*')].filter((el) =>
    [...el.childNodes].some(
      (n) => n.nodeType === n.TEXT_NODE && NAMES.some((s) => (n.textContent ?? '').includes(s)),
    ),
  )
  expect(holders.length).toBeGreaterThan(15)
  for (const el of holders) {
    const chain = upFrom(el, root)
    const text = el.textContent
    expect(
      chain.every((at) => at.style.whiteSpace !== 'nowrap'),
      text,
    ).toBe(true)
    expect(chain.find((at) => at.style.overflowWrap !== '')?.style.overflowWrap, text).toBe(
      'anywhere',
    )
    if (el.style.getPropertyValue('-webkit-line-clamp') !== '') {
      expect(el.style.overflow, text).toBe('hidden')
      for (const s of NAMES) {
        if (text.includes(s)) expect(el.getAttribute('title'), text).toContain(s)
      }
    }
    if (el.parentElement?.style.display === 'flex') expect(el.style.minWidth, text).toBe('0px')
  }
}

describe("Amazon's body with long names (#1270)", () => {
  for (const [where, page] of [
    ['in the pane', { page: false }],
    ['in the grown console', { page: true, popIn: () => undefined }],
  ] as const) {
    it(`wraps or cuts every long name, and keeps no line whole, ${where}`, async () => {
      const { container } = show(page)
      // Every panel is mounted, the ones not chosen hidden: Orders' arriving row opens its order.
      const shown = { hidden: true }
      const coming = await screen.findByRole('list', { name: 'Arriving', ...shown })
      const [soonest] = within(coming).getAllByRole('button', shown)
      if (soonest === undefined) throw new Error('nothing arriving')
      fireEvent.click(soonest)
      await screen.findByRole('list', { name: 'Order 111-0000001-0000001', ...shown })
      await screen.findByRole('list', { name: `Found for ${LONG}`, ...shown })
      await screen.findByRole('list', { name: 'Orders', ...shown })
      await screen.findByRole('list', { name: 'Prices', ...shown })
      await screen.findByRole('list', { name: `${FRESH.name} products`, ...shown })
      const body = container.querySelector<HTMLElement>('[role="tablist"]')?.parentElement
      if (body === null || body === undefined) throw new Error('no body')

      // Nothing keeps a long name on one line.
      expectEveryLongNameWraps(body)
      // The names cut after their lines keep the whole name on hover: the cart, the candidates,
      // the opened order, Buy again and Prices.
      expect(within(body).getAllByTitle(LONG).length).toBeGreaterThanOrEqual(5)
      expect(within(body).getAllByTitle(BARE).length).toBeGreaterThanOrEqual(5)
      // A field fills its row and may shrink in it, or is a short one (the card's four digits).
      for (const field of within(body).getAllByRole('textbox', shown)) {
        if (field.style.minWidth !== '0px') expect(parseFloat(field.style.width)).toBeLessThan(200)
      }
    })
  }
})
