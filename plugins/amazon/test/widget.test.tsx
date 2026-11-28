// @vitest-environment jsdom
// The Amazon body against MockCore, with synthetic orders only (invented products and order
// ids): Set-up while nothing is in, Arriving soonest first with a delivered order's tick, an order
// opening its lines, Orders by chip and by word, the cart's estimate and its link, a line whose
// links were sent (Send again) and one a cart holds (its cart's Open), Add from Buy again, the
// state line, the console tile's line, and the CSV splitter.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  arriving,
  basketAdd,
  basketConfirm,
  basketSet,
  cart,
  checkoutBuy,
  checkoutUsual,
  checkoutUsualView,
  importOrders,
  orderList,
  overview,
  refresh,
  updated,
  wishes,
  wishPick,
  type Basket,
  type Checkout,
  type Order,
  type Source,
  type Usual,
  type Wish,
} from '../contract.ts'
import { splitCsv } from '../ui/format.ts'
import Widget, { compactLine } from '../ui/index.tsx'
import { stateText } from '../ui/state.tsx'
import { changeText } from '../ui/usual.tsx'

type Overview = z.input<(typeof overview)['output']>

const NOW = new Date('2026-06-15T12:00:00.000Z')
const usd = (minor: number) => ({ minor, currency: 'USD' })
const CART = 'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B0TEST0001&Quantity.1=2'

const broccoli: Usual = {
  asin: 'B0TEST0001',
  name: 'Synthetic broccoli crowns',
  times: 6,
  units: 9,
  lastAt: '2026-06-01T15:00:00.000Z',
  lastPrice: { minor: 349, currency: 'USD' },
  url: 'https://www.amazon.com/dp/B0TEST0001',
  image: null,
  priceNow: { minor: 307, currency: 'USD', seenAt: '2026-06-15T07:20:00.000Z' },
  lowest: { minor: 307, currency: 'USD' },
  store: null,
}
const oatMilk: Usual = {
  asin: 'B0TEST0002',
  name: 'Synthetic oat milk',
  times: 3,
  units: 3,
  lastAt: '2026-05-20T15:00:00.000Z',
  lastPrice: null,
  url: 'https://www.amazon.com/dp/B0TEST0002',
  image: null,
  priceNow: null,
  lowest: null,
  store: null,
}

const emptyBasket: Basket = { lines: [], units: 0, cartUrl: null, estimate: null, sentAt: null }
const fullBasket: Basket = {
  lines: [
    {
      ...broccoli,
      store: { brand: 'QW1hem9uIEZyZXNo', name: 'Amazon Fresh' },
      quantity: 2,
      query: 'broccoli',
      price: broccoli.lastPrice,
      state: 'proposed',
      why: 'usual',
      from: null,
    },
    {
      ...oatMilk,
      quantity: 1,
      query: null,
      price: null,
      state: 'added',
      why: 'owner',
      from: null,
    },
  ],
  units: 3,
  cartUrl: null,
  estimate: { minor: 698, currency: 'USD' },
  sentAt: null,
}

const linked: Source = {
  linked: true,
  away: false,
  allowed: true,
  drawn: true,
  acting: false,
  extensionOld: false,
  paused: false,
  readAt: NOW.toISOString(),
  ordersAt: NOW.toISOString(),
  attention: null,
}
const unlinked: Source = {
  ...linked,
  linked: false,
  allowed: false,
  drawn: false,
  readAt: null,
  ordersAt: null,
}

function overviewOf(basket: Basket, source: Source = linked): Overview {
  return {
    orders: 12,
    lines: 20,
    firstAt: '2025-03-02T10:00:00.000Z',
    lastAt: '2026-06-11T12:00:00.000Z',
    importedAt: '2026-06-12T12:00:00.000Z',
    top: [broccoli, oatMilk],
    basket,
    arriving: 2,
    arrivingToday: 0,
    source,
    store: 'www.amazon.com',
  }
}

const empty: Overview = {
  ...overviewOf(emptyBasket, unlinked),
  orders: 0,
  lines: 0,
  firstAt: null,
  lastAt: null,
  importedAt: null,
  top: [],
  arriving: 0,
  store: null,
}

const order = (id: string, status: Order['status'], day: string | null, name: string): Order => ({
  orderId: id,
  orderedAt: '2026-06-10T15:00:00.000Z',
  day: '2026-06-10',
  total: { minor: 698, currency: 'USD' },
  status,
  expectedDay: status === 'delivered' ? null : day,
  deliveredDay: status === 'delivered' ? day : null,
  url: `https://www.amazon.com/gp/your-account/order-details?orderID=${id}`,
  items: [
    {
      asin: 'B0TEST0003',
      name,
      quantity: 2,
      unitPrice: { minor: 349, currency: 'USD' },
      image: null,
      url: 'https://www.amazon.com/dp/B0TEST0003',
    },
  ],
})

const ARRIVING = [
  order('111-0000002-0000002', 'out-for-delivery', '2026-06-15', 'Synthetic phone stand'),
  order('111-0000001-0000001', 'shipped', '2026-06-16', 'Synthetic dish soap'),
  order('111-0000003-0000003', 'delivered', '2026-06-15', 'Synthetic paper towels'),
]

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  // The tab last chosen is kept for the window (#1041): each test starts on Shop.
  localStorage.clear()
})

/** Chooses one of the body's tabs (#1041): its sections show one tab at a time. */
async function openTab(name: RegExp) {
  fireEvent.click(await screen.findByRole('tab', { name }))
}

function show(mock: MockCore, page = false) {
  client = mock.client({ plugin: 'amazon' })
  const widget = createElement(
    WidgetPageContext.Provider,
    { value: { page, popIn: () => undefined } },
    createElement(Widget),
  )
  return render(createElement(CoreProvider, { client, children: widget }))
}

/** A core whose overview is `start`, or what `start()` gives at each read. */
function core(start: Overview | (() => Overview)): MockCore {
  const now = typeof start === 'function' ? start : () => start
  return new MockCore()
    .handle(overview, () => now())
    .handle(arriving, () => ({ orders: ARRIVING }))
    .handle(wishes, () => ({ wishes: [] }))
    .handle(orderList, (input) => ({
      orders: input.status === 'cancelled' ? [] : ARRIVING.slice(2, 3),
      more: false,
    }))
}

describe('the Amazon body', () => {
  it('shows only Set-up, open, while nothing is in, and imports a picked CSV', async () => {
    const mock = core(empty).handle(importOrders, () => ({
      added: 2,
      updated: 1,
      skipped: 0,
      orders: 2,
    }))
    show(mock)
    const setup = await screen.findByTestId('amazon-setup')
    expect((setup as HTMLDetailsElement).open).toBe(true)
    expect(setup.textContent).toContain('Connect your browser')
    expect(screen.queryByRole('list', { name: 'Arriving' })).toBeNull()
    expect(screen.queryByText('Nothing on the way')).toBeNull()
    const csv = 'Order ID,ASIN\n111-0000001-0000001,B0TEST0001\n'
    fireEvent.change(screen.getByLabelText('Choose the orders CSV'), {
      target: { files: [new File([csv], 'Retail.OrderHistory.1.csv', { type: 'text/csv' })] },
    })
    await screen.findByText('Added 2, updated 1.')
    expect(mock.calls.filter((c) => c.action === 'amazon.import')).toEqual([
      { action: 'amazon.import', input: { csv } },
    ])
  })

  it('says at the top of the body why orders are not read while drawn reading is off, with the way to the switch', async () => {
    show(core({ ...overviewOf(emptyBasket), source: { ...linked, drawn: false } }))
    const note = await screen.findByTestId('amazon-drawn-step')
    expect(note.textContent).toContain('Your orders are not read yet')
    expect(note.textContent).toContain(
      '“Read pages after the browser draws them” is on for your store',
    )
    expect(note.textContent).toContain("Buy again, search and today's prices work without it")
    expect(within(note).getByRole('button', { name: 'Open the extension’s page' })).toBeTruthy()
    // Above the tabs, not inside Connection.
    const tabs = screen.getByRole('tablist')
    expect(note.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('lists what is arriving soonest first, ticks a delivered order, and opens one', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    show(core(overviewOf(emptyBasket)))
    await openTab(/^Orders/)
    const list = await screen.findByRole('list', { name: 'Arriving' })
    const rows = within(list).getAllByRole('button')
    expect(rows.map((r) => r.textContent)).toEqual([
      'Synthetic phone standToday',
      'Synthetic dish soapTomorrow',
      'Synthetic paper towels✓ Delivered',
    ])
    expect((rows[0]?.lastElementChild as HTMLElement).style.color).toBe('var(--wb-tone-good)')
    fireEvent.click(within(list).getByText('Synthetic dish soap'))
    const lines = await screen.findByRole('list', { name: 'Order 111-0000001-0000001' })
    expect(lines.textContent).toContain('2 × $3.49')
    expect(screen.getByText('Total $6.98')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open on Amazon' }))
    expect(open).toHaveBeenCalledWith(
      'https://www.amazon.com/gp/your-account/order-details?orderID=111-0000001-0000001',
      '_blank',
      'noopener',
    )
  })

  it('filters Orders by chip and by a word', async () => {
    const mock = core(overviewOf(emptyBasket))
    show(mock, true)
    await screen.findByRole('list', { name: 'Orders' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelled' }))
    await screen.findByText('No orders here.')
    fireEvent.change(screen.getByLabelText('Search orders by product'), {
      target: { value: 'towels' },
    })
    fireEvent.click(within(screen.getByRole('region', { name: 'Orders' })).getByText('Search'))
    await waitFor(() => {
      const asked = mock.calls.filter((c) => c.action === 'amazon.orderList').map((c) => c.input)
      expect(asked).toContainEqual({ status: 'cancelled', limit: 20 })
      expect(asked).toContainEqual({ status: 'cancelled', limit: 20, query: 'towels' })
    })
  })

  it('shows the cart with its reasons and estimate, confirms it, and steps a line', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const mock = core(overviewOf(fullBasket))
      .handle(basketSet, () => emptyBasket)
      .handle(basketConfirm, () => ({
        cartUrl: CART,
        localLinks: [],
        acting: false,
        lines: fullBasket.lines,
        units: 3,
        estimate: { minor: 698, currency: 'USD' },
      }))
    const { container } = show(mock, true)
    const cart = await screen.findByRole('list', { name: 'Cart' })
    expect(cart.textContent).toContain('Synthetic broccoli crowns')
    expect(cart.textContent).toContain('$3.49 each · your usual')
    // A local-market store's product says whose cart it goes in (#1131).
    expect(cart.textContent).toContain('Amazon Fresh · $3.49 each')
    expect(screen.getByTestId('amazon-estimate').textContent).toBe('about $6.98')
    expect(container.querySelector('[data-testid="amazon-columns"]')).not.toBeNull()
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm and open on Amazon · 3 items · about $6.98' }),
    )
    await waitFor(() => {
      expect(open).toHaveBeenCalledWith(CART, '_blank', 'noopener')
    })
    fireEvent.click(screen.getByRole('button', { name: 'One more Synthetic broccoli crowns' }))
    // The press shows at once.
    expect(screen.getByLabelText('Synthetic broccoli crowns: 3')).toBeTruthy()
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'amazon.basketSet')?.input).toEqual({
        asin: 'B0TEST0001',
        quantity: 3,
      })
    })
  })

  it('says the links were sent, with Open again, and no confirm while nothing new waits', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const handed: Basket = {
      ...fullBasket,
      lines: fullBasket.lines.map((l) => ({ ...l, state: 'linked' as const })),
      cartUrl: CART,
      sentAt: new Date(NOW.getTime() - 120_000).toISOString(),
    }
    show(core(overviewOf(handed)))
    const note = await screen.findByTestId('amazon-sent')
    expect(note.textContent).toContain(
      'press Add to cart on Amazon’s page, then finish the order there.',
    )
    expect(note.textContent).toMatch(/^Links sent 2 ?min ago/)
    expect(screen.getByRole('list', { name: 'Cart' }).textContent).toContain('link sent')
    expect(screen.queryByRole('button', { name: /^Confirm and open/ })).toBeNull()
    expect(within(note).getByRole('button', { name: 'Send again' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open again' }))
    expect(open).toHaveBeenCalledWith(CART, '_blank', 'noopener')
  })

  it('says which Amazon cart holds each sent line and opens the cart, never the add page', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const sent: Basket = {
      ...fullBasket,
      lines: fullBasket.lines.map((l) => ({ ...l, state: 'sent' as const })),
      cartUrl: CART,
      estimate: null,
      sentAt: new Date(NOW.getTime() - 120_000).toISOString(),
    }
    show(core(overviewOf(sent, { ...linked, acting: true })))
    const note = await screen.findByTestId('amazon-sent')
    expect(note.textContent).toContain('In your Amazon cart: 1 item')
    // The basket gives no Fresh cart's link here: its words alone.
    expect(note.textContent).toContain('In your Amazon Fresh cart: 2 items')
    expect(within(note).queryByRole('button', { name: 'Open your Amazon Fresh cart' })).toBeNull()
    expect(note.textContent).not.toMatch(/press Add to cart|Links sent/)
    expect(within(note).queryByRole('button', { name: /^(Send again|Open again)$/ })).toBeNull()
    fireEvent.click(within(note).getByRole('button', { name: 'Open your Amazon cart' }))
    expect(open).toHaveBeenCalledWith(
      'https://www.amazon.com/gp/cart/view.html',
      '_blank',
      'noopener',
    )
  })

  it('runs the confirm again on Send again, shows its words, and draws a cart only once the basket holds it (#1333)', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const FRESH = 'QW1hem9uIEZyZXNo'
    const freshCart = `https://www.amazon.com/cart/localmarket?almBrandId=${FRESH}`
    const handed = (state: 'linked' | 'sent'): Basket => ({
      ...fullBasket,
      lines: fullBasket.lines.map((l) => ({ ...l, state })),
      localLinks: [
        {
          store: { brand: FRESH, name: 'Amazon Fresh' },
          cartUrl: freshCart,
          products: [
            {
              asin: 'B0TEST0001',
              name: 'Synthetic broccoli crowns',
              quantity: 2,
              url: `https://www.amazon.com/dp/B0TEST0001?almBrandId=${FRESH}&fpw=alm`,
            },
          ],
        },
      ],
      sentAt: new Date(NOW.getTime() - 3 * 3_600_000).toISOString(),
    })
    let current = overviewOf(handed('linked'), { ...linked, acting: true })
    const gate = Promise.withResolvers<null>()
    let presses = 0
    const mock = core(() => current).handle(basketConfirm, async () => {
      presses += 1
      if (presses === 1) {
        throw new MockActionError(
          'browser_away',
          'Your browser is closed: open it, then Send again.',
        )
      }
      await gate.promise
      return {
        cartUrl: null,
        localLinks: [],
        acting: true,
        lines: handed('linked').lines,
        units: 3,
        estimate: usd(698),
        note: 'Filling your Amazon Fresh cart…',
      }
    })
    show(mock)
    const block = await screen.findByTestId('amazon-sent')
    expect(block.textContent).toMatch(/^Links sent 3 h ago\./)
    const again = within(block).getByRole('button', { name: 'Send again' })
    // A refusal says its words in the body, and the lines still wait.
    fireEvent.click(again)
    expect(
      await screen.findByText('Your browser is closed: open it, then Send again.'),
    ).toBeTruthy()
    fireEvent.click(again)
    await waitFor(() => {
      expect((again as HTMLButtonElement).disabled).toBe(true)
    })
    gate.resolve(null)
    expect(await screen.findByText('Filling your Amazon Fresh cart…')).toBeTruthy()
    expect(mock.calls.filter((c) => c.action === 'amazon.basketConfirm')).toEqual([
      // The body never asks for the checkout: its confirm only fills the cart (ADR-0079).
      { action: 'amazon.basketConfirm', input: { via: 'widget', checkout: false } },
      { action: 'amazon.basketConfirm', input: { via: 'widget', checkout: false } },
    ])
    // The answer puts nothing in a cart: the basket does, once the fill wrote it.
    expect(screen.queryByText(/^In your Amazon Fresh cart/)).toBeNull()
    expect(open).not.toHaveBeenCalled()
    current = overviewOf(handed('sent'), { ...linked, acting: true })
    await waitFor(() => {
      expect(mock.openSockets).toBeGreaterThan(0)
    })
    act(() => {
      mock.emit(updated, { orders: 12, lines: 20, basketUnits: 3, at: NOW.toISOString() })
    })
    expect(await screen.findByText('In your Amazon Fresh cart: 2 items')).toBeTruthy()
    expect(screen.queryByText('Filling your Amazon Fresh cart…')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open your Amazon Fresh cart' }))
    expect(open).toHaveBeenCalledWith(freshCart, '_blank', 'noopener')
    fireEvent.click(screen.getByRole('button', { name: 'Open your Amazon cart' }))
    expect(open).toHaveBeenCalledWith(
      'https://www.amazon.com/gp/cart/view.html',
      '_blank',
      'noopener',
    )
  })

  it("gives a linked Fresh line its store's own pages, and never says a link adds it (#1135)", async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const FRESH = 'QW1hem9uIEZyZXNo'
    const product = `https://www.amazon.com/dp/B0TEST0001?almBrandId=${FRESH}&fpw=alm`
    const fresh = `https://www.amazon.com/cart/localmarket?almBrandId=${FRESH}`
    const sent: Basket = {
      ...fullBasket,
      lines: fullBasket.lines.map((l) => ({ ...l, state: 'linked' as const })),
      cartUrl: 'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B0TEST0002&Quantity.1=1',
      localLinks: [
        {
          store: { brand: FRESH, name: 'Amazon Fresh' },
          cartUrl: fresh,
          products: [
            { asin: 'B0TEST0001', name: 'Synthetic broccoli crowns', quantity: 2, url: product },
          ],
        },
      ],
      estimate: null,
      sentAt: new Date(NOW.getTime() - 120_000).toISOString(),
    }
    show(core(overviewOf(sent)))
    const local = await screen.findByTestId('amazon-local-links')
    expect(local.textContent).toContain(
      'Amazon Fresh: on each product’s page, press Add to cart in its Amazon Fresh box.',
    )
    fireEvent.click(
      within(local).getByRole('link', { name: 'Open Synthetic broccoli crowns on Amazon' }),
    )
    expect(open).toHaveBeenCalledWith(product, '_blank', 'noopener')
    fireEvent.click(within(local).getByRole('button', { name: 'Open the Amazon Fresh cart' }))
    expect(open).toHaveBeenCalledWith(fresh, '_blank', 'noopener')
    expect(screen.getByRole('region', { name: 'Cart' }).textContent).not.toMatch(/will add/i)
  })

  it('says what the Fresh cart holds once Silas filled it, one line with its Open (#1136)', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const FRESH = 'QW1hem9uIEZyZXNo'
    const fresh = `https://www.amazon.com/cart/localmarket?almBrandId=${FRESH}`
    const store = { brand: FRESH, name: 'Amazon Fresh' }
    const mock = core(overviewOf(fullBasket, { ...linked, acting: true })).handle(
      basketConfirm,
      () => ({
        cartUrl: null,
        localLinks: [
          {
            store,
            cartUrl: fresh,
            products: [
              {
                asin: 'B0TEST0001',
                name: 'Synthetic broccoli crowns',
                quantity: 2,
                url: `https://www.amazon.com/dp/B0TEST0001?almBrandId=${FRESH}&fpw=alm`,
              },
            ],
          },
        ],
        acting: true,
        lines: fullBasket.lines,
        units: 3,
        estimate: { minor: 698, currency: 'USD' },
        inCart: [
          {
            store,
            lines: [
              { asin: 'B0TEST0009', name: 'Synthetic bread', quantity: 2, price: usd(250) },
              {
                asin: 'B0TEST0001',
                name: 'Synthetic broccoli crowns',
                quantity: 1,
                price: usd(329),
              },
            ],
            subtotal: usd(829),
            link: fresh,
          },
        ],
        missing: [
          {
            asin: 'B0TEST0001',
            name: 'Synthetic broccoli crowns',
            why: 'fewer' as const,
            inCart: 1,
          },
        ],
      }),
    )
    show(mock, true)
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Confirm and get it ready · 3 items · about $6.98',
      }),
    )
    const said = await screen.findByTestId('amazon-in-cart')
    expect(said.textContent).toContain(
      'In your Amazon Fresh cart: 3 items, $8.29 · 1 not added: Synthetic broccoli crowns (1 of 2)',
    )
    expect(said.textContent).toContain('Nothing was ordered')
    fireEvent.click(
      within(said).getByRole('button', { name: 'Open your Amazon Fresh cart on Amazon' }),
    )
    expect(open).toHaveBeenCalledWith(fresh, '_blank', 'noopener')
  })

  it("shows a wish's candidates and picks one", async () => {
    const wish: Wish = {
      id: 7,
      words: 'phone stand',
      quantity: 1,
      maxPrice: { minor: 2000, currency: 'USD' },
      note: null,
      state: 'pick',
      waiting: null,
      candidates: [
        {
          asin: 'B0EXSTAND1',
          name: 'Example Aluminium Phone Stand',
          price: { minor: 1299, currency: 'USD' },
          listPrice: null,
          deal: null,
          rating: 4.6,
          ratings: 1234,
          delivery: null,
          image: null,
          url: 'https://www.amazon.com/dp/B0EXSTAND1',
        },
      ],
      askedAt: NOW.toISOString(),
    }
    const mock = core(overviewOf(emptyBasket))
      .handle(wishes, () => ({ wishes: [wish] }))
      .handle(wishPick, () => ({ basket: emptyBasket }))
    show(mock)
    const found = await screen.findByRole('list', { name: 'Found for phone stand' })
    expect(found.textContent).toContain('Example Aluminium Phone Stand')
    expect(found.textContent).toContain('$12.99 · ★ 4.6 · 1234 ratings')
    fireEvent.click(screen.getByRole('button', { name: 'Pick Example Aluminium Phone Stand' }))
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'amazon.wishPick')?.input).toEqual({
        id: 7,
        asin: 'B0EXSTAND1',
      })
    })
  })

  it('adds a product from Buy again by its ASIN', async () => {
    const mock = core(overviewOf(emptyBasket)).handle(basketAdd, () => ({
      lines: [
        {
          ...oatMilk,
          quantity: 1,
          query: oatMilk.asin,
          price: null,
          state: 'added' as const,
          why: 'owner' as const,
          from: null,
        },
      ],
      unmatched: [],
      basket: emptyBasket,
    }))
    show(mock)
    await screen.findByText('Your cart is empty. Add from Buy again, or ask Silas.')
    await openTab(/^Buy again/)
    const most = screen.getByRole('list', { name: 'Bought most' })
    expect(most.textContent).toContain('bought 6 times · $3.49 · $3.07 now')
    // Lower than last time is green; the oat milk has no price now and says nothing.
    const less = within(most).getByText('12% less than last time')
    expect(less.style.color).toBe('var(--wb-tone-good)')
    expect(within(most).getAllByText(/less than last time/)).toHaveLength(1)
    fireEvent.click(await screen.findByRole('button', { name: 'Add Synthetic oat milk' }))
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'amazon.basketAdd')?.input).toEqual({
        items: [{ query: 'B0TEST0002', quantity: 1 }],
      })
    })
  })

  it('says in Buy again when a price rose 5% or more, in the warn tone, and a drop as before (#1138)', async () => {
    const priced = (asin: string, name: string, was: number, now: number): Usual => ({
      ...oatMilk,
      asin,
      name,
      lastPrice: { minor: was, currency: 'USD' },
      priceNow: { minor: now, currency: 'USD', seenAt: NOW.toISOString() },
    })
    const rose = priced('B0TEST0004', 'Synthetic dish soap', 200, 236)
    const little = priced('B0TEST0005', 'Synthetic paper towels', 200, 208)
    show(core({ ...overviewOf(emptyBasket), top: [broccoli, rose, little] }))
    await openTab(/^Buy again/)
    const most = await screen.findByRole('list', { name: 'Bought most' })
    const more = within(most).getByText('18% more than last time')
    expect(more.style.color).toBe('var(--wb-tone-warn)')
    // 4% over shows no line; the drop is still green.
    expect(within(most).getAllByText(/more than last time/)).toHaveLength(1)
    expect(within(most).getByText('12% less than last time').style.color).toBe(
      'var(--wb-tone-good)',
    )
  })

  it("reads the owner's carts on Amazon only on Look, with each one's count, subtotal and Open (#1133)", async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const MAIN = 'https://www.amazon.com/gp/cart/view.html'
    const mock = core(overviewOf(emptyBasket)).handle(cart, () => ({
      carts: [
        {
          store: { brand: 'QW1hem9uIEZyZXNo', name: 'Amazon Fresh' },
          state: 'items' as const,
          lines: [
            {
              asin: 'B0TEST0001',
              name: 'Synthetic broccoli crowns',
              quantity: 3,
              price: { minor: 411, currency: 'USD' },
              inStock: true,
            },
          ],
          subtotal: { minor: 1234, currency: 'USD' },
          link: 'https://www.amazon.com/cart/localmarket?almBrandId=QW1hem9uIEZyZXNo',
        },
        { store: null, state: 'empty' as const, lines: [], subtotal: null, link: MAIN },
      ],
      readAt: NOW.toISOString(),
      note: null,
    }))
    show(mock)
    const line = await screen.findByTestId('amazon-carts')
    // Nothing goes to Amazon until the owner's Look.
    expect(mock.calls.some((c) => c.action === 'amazon.cart')).toBe(false)
    fireEvent.click(within(line).getByRole('button', { name: 'Look' }))
    await waitFor(() => {
      expect(line.textContent).toContain(
        'In your Amazon carts: Amazon Fresh 3 items, $12.34 · Amazon 0',
      )
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open your Amazon cart on Amazon' }))
    expect(open).toHaveBeenCalledWith(MAIN, '_blank', 'noopener')
  })

  it('says when it read, what Amazon wants, and that the browser is closed', async () => {
    const now = NOW.getTime()
    expect(stateText(linked, 'UTC', now)).toEqual({ text: 'Read just now', amber: false })
    expect(
      stateText({ ...linked, attention: 'Sign in to Amazon in your browser' }, 'UTC', now),
    ).toEqual({ text: 'Sign in to Amazon in your browser', amber: true })
    expect(
      stateText({ ...linked, away: true, readAt: '2026-06-15T09:40:00.000Z' }, 'UTC', now),
    ).toEqual({ text: 'Browser closed, showing what was read at 09:40', amber: false })
    show(core(overviewOf(emptyBasket, { ...linked, attention: 'Amazon changed its pages' })))
    const line = await screen.findByTestId('amazon-state')
    expect((line.firstElementChild as HTMLElement).style.color).toBe('var(--wb-tone-warn)')
  })
})

describe('a paused extension, and the orders read by themselves (#1031)', () => {
  /** How often the body read by itself: MockCore counts only a handled action. */
  const reads = (mock: MockCore) => mock.calls.filter((c) => c.action === 'amazon.refresh').length
  const answering = (mock: MockCore, source: Source) =>
    mock.handle(refresh, () => ({ pages: 0, source, note: null }))

  it('says so at the top with the way to its page, and drops the note once reading is on again', async () => {
    let current: Overview = overviewOf(emptyBasket, { ...linked, drawn: false, paused: true })
    const { mock, writes } = setupCore(() => current, linkView({ linked: true, connected: true }))
    answering(mock, current.source)
    show(mock)
    const note = await screen.findByTestId('amazon-paused')
    expect(note.textContent).toContain('The Silas extension is paused')
    expect(note.textContent).toContain(
      'Nothing is read from Amazon until you press Resume reading on its page.',
    )
    // Above the state line, and the one note: the switch's waits until reading is on.
    const state = screen.getByTestId('amazon-state')
    expect(note.compareDocumentPosition(state) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByTestId('amazon-drawn-step')).toBeNull()
    fireEvent.click(within(note).getByRole('button', { name: 'Open the extension’s page' }))
    await waitFor(() => {
      expect(writes()).toEqual([
        { method: 'POST', path: '/v1/browser-link/extension', body: { host: 'www.amazon.com' } },
      ])
    })
    // The owner pressed Resume reading there: the overview, read again every 2 s, says so.
    current = overviewOf(emptyBasket, { ...linked, drawn: false })
    await waitFor(
      () => {
        expect(screen.queryByTestId('amazon-paused')).toBeNull()
      },
      { timeout: 5_000 },
    )
    expect(screen.getByTestId('amazon-drawn-step')).toBeTruthy()
    expect(reads(mock)).toBe(0)
  })

  it('reads the orders once by itself with drawn reading on and the list never read', async () => {
    const source = { ...linked, ordersAt: null }
    const gate = Promise.withResolvers<null>()
    const mock = core(overviewOf(emptyBasket, source)).handle(refresh, async () => {
      await gate.promise
      return { pages: 1, source, note: 'The browser gave no answer in time.' }
    })
    show(mock)
    expect(await screen.findByText('Reading your orders for the first time…')).toBeTruthy()
    gate.resolve(null)
    expect(await screen.findByText('The browser gave no answer in time.')).toBeTruthy()
    // Back from the browser, the overview is read again; a stop is never a loop.
    const overviews = () => mock.calls.filter((c) => c.action === 'amazon.overview').length
    const before = overviews()
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => {
      expect(overviews()).toBeGreaterThan(before)
    })
    expect(reads(mock)).toBe(1)
  })

  it('reads nothing by itself while paused, in Set-up too, or once the list was read', async () => {
    const paused = { ...linked, ordersAt: null, paused: true }
    for (const source of [paused, linked]) {
      const mock = answering(core(overviewOf(emptyBasket, source)), source)
      show(mock)
      await openTab(/^Orders/)
      await screen.findByRole('list', { name: 'Arriving' })
      expect(reads(mock)).toBe(0)
      cleanup()
      client?.close()
    }
    // Set-up's first read waits too, under the paused note at its top.
    const inSetup = { ...unlinked, linked: true, allowed: true, paused: true }
    const { mock } = setupCore({ ...stored, source: inSetup }, linkView({ linked: true }))
    answering(mock, inSetup)
    show(mock)
    const note = await screen.findByTestId('amazon-paused')
    expect(screen.getByTestId('amazon-setup').contains(note)).toBe(true)
    expect(screen.queryByText('Reading your store for the first time…')).toBeNull()
    expect(reads(mock)).toBe(0)
  })
})

/** GET /v1/browser-link's answer, as core gives a portal's window (synthetic folder). */
function linkView(over: { linked?: boolean; connected?: boolean | null; protocol?: number }) {
  const live =
    over.connected === null || over.connected === undefined
      ? null
      : {
          connected: over.connected,
          paused: false,
          lastSeenAt: null,
          version: '0.3.0',
          protocol: over.protocol ?? 3,
          allowed: [],
          drawn: [],
          drawnSites: [],
          opening: null,
        }
  return {
    linked: over.linked ?? false,
    registered: { chrome: true, edge: true },
    extensionFolder: 'C:\\Example\\home\\browser\\extension',
    extensionId: 'a'.repeat(32),
    shippedVersion: '0.3.0',
    browsers: { chrome: true, edge: true, default: 'chrome' as 'chrome' | 'edge' | null },
    live,
  }
}

/** A core for Set-up: the overview, the link's routes, the store's want and the first read. */
function setupCore(start: Overview | (() => Overview), link: ReturnType<typeof linkView>) {
  let view = link
  const mock = core(start)
    .route('GET', '/v1/browser-link', () => view)
    .route('POST', '/v1/browser-link', () => {
      view = { ...view, linked: true }
      return view
    })
    .route('POST', '/v1/browser-link/guide', (body) => ({
      opened: (body as { browser?: string }).browser ?? 'chrome',
    }))
    .route('POST', '/v1/browser-link/extension', () => ({ open: 'waiting' }))
    .route('PATCH', '/v1/masters/amazon', (body) => body)
  const writes = () => mock.requests.filter((r) => r.method !== 'GET')
  return { mock, writes }
}

const stored = { ...empty, store: 'www.amazon.com' }

describe('the Amazon Set-up (ADR-0053)', () => {
  it('starts at the store, guessed from the language, and Connect does every step in order', async () => {
    const { mock, writes } = setupCore(empty, linkView({}))
    show(mock)
    expect(await screen.findByText('Step 1 of 4: choose your store')).toBeTruthy()
    // jsdom's language is en-US: a starting value only.
    expect(screen.getByLabelText<HTMLSelectElement>('Amazon store').value).toBe('amazon.com')
    await waitFor(() => {
      expect(mock.requests.some((r) => r.path === '/v1/browser-link')).toBe(true)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect with the extension' }))
    await waitFor(() => {
      expect(writes()).toEqual([
        { method: 'PATCH', path: '/v1/masters/amazon', body: { wants: { store: 'amazon.com' } } },
        { method: 'POST', path: '/v1/browser-link', body: undefined },
        { method: 'POST', path: '/v1/browser-link/guide', body: {} },
        { method: 'POST', path: '/v1/browser-link/extension', body: { host: 'www.amazon.com' } },
      ])
    })
  })

  it('lists the four clicks with the folder and the address to copy, and opens the guide in Edge', async () => {
    const { mock, writes } = setupCore(stored, linkView({ linked: true, connected: false }))
    show(mock)
    expect(await screen.findByText('Step 2 of 4: connect your browser')).toBeTruthy()
    expect(await screen.findByText('Press Load unpacked.')).toBeTruthy()
    expect(screen.getByLabelText('Extension folder').textContent).toBe(
      'C:\\Example\\home\\browser\\extension',
    )
    expect(screen.getByLabelText('Extensions page').textContent).toBe('chrome://extensions')
    expect(screen.getByText(/no program add an extension by itself/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use Edge instead' }))
    await waitFor(() => {
      expect(writes()).toContainEqual({
        method: 'POST',
        path: '/v1/browser-link/guide',
        body: { browser: 'edge' },
      })
    })
    expect(await screen.findByLabelText('Extensions page')).toHaveProperty(
      'textContent',
      'edge://extensions',
    )
  })

  it('says so with neither browser installed, and offers no Connect', async () => {
    const view = { ...linkView({}), browsers: { chrome: false, edge: false, default: null } }
    show(setupCore(stored, view).mock)
    expect(await screen.findByText(/neither is on this PC/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Connect with the extension' })).toBeNull()
  })

  it('asks for Allow on the extension’s page once it connected, and opens it again', async () => {
    const source = { ...unlinked, linked: true }
    const { mock, writes } = setupCore(
      { ...stored, source },
      linkView({ linked: true, connected: true }),
    )
    show(mock)
    expect(await screen.findByText('Step 3 of 4: allow your store')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open it again' }))
    await waitFor(() => {
      expect(writes()).toEqual([
        { method: 'POST', path: '/v1/browser-link/extension', body: { host: 'www.amazon.com' } },
      ])
    })
  })

  it('reads once by itself when the store is allowed, and after a stop waits for Read again', async () => {
    const source = { ...unlinked, linked: true, allowed: true }
    const { mock } = setupCore({ ...stored, source }, linkView({ linked: true, connected: true }))
    mock.handle(refresh, () => ({ pages: 0, source, note: 'Amazon’s page did not load.' }))
    show(mock)
    expect(await screen.findByText('Amazon’s page did not load.')).toBeTruthy()
    const reads = () => mock.calls.filter((c) => c.action === 'amazon.refresh').length
    expect(reads()).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Read again' }))
    await waitFor(() => {
      expect(reads()).toBe(2)
    })
  })

  it('reads Amazon once when Set-up’s first read ends Set-up with the orders still unread (#1031)', async () => {
    // Drawn reading is on in Set-up. The first read stops on the orders list, but its prices
    // read set readAt: Set-up ends and the body mounts with the list never read.
    const inSetup: Source = {
      ...unlinked,
      linked: true,
      allowed: true,
      drawn: true,
      ordersAt: null,
    }
    const after: Source = { ...inSetup, readAt: '2026-06-12T09:00:00.000Z' }
    let current: Overview = { ...stored, source: inSetup }
    const { mock } = setupCore(() => current, linkView({ linked: true, connected: true }))
    mock.handle(refresh, () => {
      current = { ...stored, source: after }
      return { pages: 1, source: after, note: 'The browser gave no answer in time.' }
    })
    show(mock)
    // The body is up, past Set-up; give its own read the time it would take to start.
    await screen.findByTestId('amazon-state')
    await new Promise((done) => setTimeout(done, 100))
    expect(mock.calls.filter((c) => c.action === 'amazon.refresh').length).toBe(1)
  })

  it('offers Open Amazon when Amazon wants a sign-in, and reads nothing by itself', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const source = {
      ...unlinked,
      linked: true,
      allowed: true,
      attention: 'Sign in to Amazon in your browser' as const,
    }
    const { mock } = setupCore({ ...stored, source }, linkView({ linked: true, connected: true }))
    show(mock)
    fireEvent.click(await screen.findByRole('button', { name: 'Open Amazon' }))
    expect(open).toHaveBeenCalledWith('https://www.amazon.com/', '_blank', 'noopener')
    expect(mock.calls.some((c) => c.action === 'amazon.refresh')).toBe(false)
  })
})

describe('the tabs and Connection (#1041)', () => {
  const pickWaits: Wish = {
    id: 9,
    words: 'desk lamp',
    quantity: 1,
    maxPrice: null,
    note: null,
    state: 'pick',
    waiting: null,
    candidates: [],
    askedAt: NOW.toISOString(),
  }
  const names = () => screen.getAllByRole('tab').map((t) => t.getAttribute('aria-label'))

  it('shows four tabs with their counts, one panel at a time, and Shop beside Orders on the page', async () => {
    const mock = core(overviewOf(fullBasket)).handle(wishes, () => ({ wishes: [pickWaits] }))
    show(mock)
    await screen.findByRole('tab', { name: 'Shop, 3 in the cart, a pick waits for you' })
    expect(names()).toEqual([
      'Shop, 3 in the cart, a pick waits for you',
      'Orders, 2 on the way',
      'Buy again',
      'Connection',
    ])
    expect(screen.getByTestId('amazon-tab-mark')).toBeTruthy()
    // One panel shows; the others are hidden, the paused note, state line and orders note above.
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
    expect(screen.getByRole('list', { name: 'Cart' })).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Arriving' })).toBeNull()
    await openTab(/^Orders/)
    expect(await screen.findByRole('list', { name: 'Arriving' })).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Cart' })).toBeNull()
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
    cleanup()
    client?.close()
    show(core(overviewOf(fullBasket)), true)
    await screen.findByRole('list', { name: 'Arriving' })
    expect(names()).toEqual([
      'Shop and orders, 3 in the cart, 2 on the way',
      'Buy again',
      'Connection',
    ])
    expect(screen.getByRole('list', { name: 'Cart' })).toBeTruthy()
    expect(screen.getByTestId('amazon-columns')).toBeTruthy()
  })

  it('shows the store, the browser, order reading, the last read and Import in Connection, with no steps', async () => {
    const { mock } = setupCore(overviewOf(emptyBasket), linkView({ linked: true, connected: true }))
    mock.handle(refresh, () => ({ pages: 1, source: linked, note: null }))
    show(mock)
    await openTab(/^Connection/)
    const panel = await screen.findByTestId('amazon-connection')
    expect(within(panel).getByLabelText<HTMLSelectElement>('Amazon store').value).toBe('amazon.com')
    expect(within(panel).getByTestId('amazon-connection-browser').textContent).toContain(
      'Connected',
    )
    expect(within(panel).getByTestId('amazon-connection-orders').textContent).toMatch(
      /^Order reading\s*On/,
    )
    expect(within(panel).getByTestId('amazon-connection-read').textContent).toContain('Just now')
    expect(within(panel).getByRole('button', { name: 'Import a newer export' })).toBeTruthy()
    expect(panel.textContent).not.toContain('✓')
    expect(screen.queryByTestId('amazon-setup')).toBeNull()
    expect(screen.queryByTestId('amazon-step-1')).toBeNull()
    fireEvent.click(within(panel).getByRole('button', { name: 'Refresh' }))
    await waitFor(() => {
      expect(mock.calls.some((c) => c.action === 'amazon.refresh')).toBe(true)
    })
  })

  it('says a closed browser and order reading off, with the way to the extension’s page', async () => {
    const source = { ...linked, away: true, drawn: false }
    const { mock, writes } = setupCore(
      overviewOf(emptyBasket, source),
      linkView({ linked: true, connected: false }),
    )
    show(mock)
    await openTab(/^Connection/)
    const browser = await screen.findByTestId('amazon-connection-browser')
    expect(browser.textContent).toContain('Closed')
    expect(within(browser).getByText('Add the extension again')).toBeTruthy()
    expect(screen.getByTestId<HTMLDetailsElement>('amazon-connection-steps').open).toBe(false)
    const orders = screen.getByTestId('amazon-connection-orders')
    expect(orders.textContent).toMatch(/^Order reading\s*Off/)
    fireEvent.click(within(orders).getByRole('button', { name: 'Open the extension’s page' }))
    await waitFor(() => {
      expect(writes()).toEqual([
        { method: 'POST', path: '/v1/browser-link/extension', body: { host: 'www.amazon.com' } },
      ])
    })
  })

  it('shows how to add the extension, open, until it first connects (an export imported first)', async () => {
    const source = { ...linked, away: true, drawn: false, readAt: null, ordersAt: null }
    const { mock } = setupCore(
      overviewOf(emptyBasket, source),
      linkView({ linked: true, connected: false }),
    )
    show(mock)
    await openTab(/^Connection/)
    const browser = await screen.findByTestId('amazon-connection-browser')
    expect(browser.textContent).toContain('Add the extension')
    expect(browser.textContent).not.toContain('Closed')
    expect(browser.textContent).not.toContain('once Chrome or Edge is open')
    expect(screen.getByTestId<HTMLDetailsElement>('amazon-connection-steps').open).toBe(true)
    expect(within(browser).getByText('Press Load unpacked.')).toBeTruthy()
    expect(within(browser).getByLabelText('Extension folder').textContent).toBe(
      'C:\\Example\\home\\browser\\extension',
    )
  })

  it('shows Set-up alone while nothing is in: no tabs', async () => {
    show(core(empty))
    await screen.findByTestId('amazon-setup')
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it('remembers the chosen tab, and the arrow keys move between tabs', async () => {
    show(core(overviewOf(emptyBasket)))
    await openTab(/^Buy again/)
    cleanup()
    client?.close()
    show(core(overviewOf(emptyBasket)))
    const buy = await screen.findByRole('tab', { name: 'Buy again' })
    expect(buy.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('list', { name: 'Bought most' })).toBeTruthy()
    const list = screen.getByRole('tablist')
    fireEvent.keyDown(list, { key: 'ArrowRight' })
    const connection = screen.getByRole('tab', { name: 'Connection' })
    expect(connection.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(connection)
    fireEvent.keyDown(list, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Shop/ }))
    fireEvent.keyDown(list, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(connection)
    expect(localStorage.getItem('silas.amazon.tab')).toBe('connection')
    // A window with no storage still opens, on Shop.
    cleanup()
    client?.close()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('No storage here.')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('No storage here.')
    })
    show(core(overviewOf(emptyBasket)))
    const shop = await screen.findByRole('tab', { name: /^Shop/ })
    expect(shop.getAttribute('aria-selected')).toBe('true')
    await openTab(/^Orders/)
    expect(screen.getByRole('tab', { name: /^Orders/ }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('compactLine', () => {
  it('says the attention text, then arriving today, then the cart, then the last order', () => {
    const base = overviewOf(fullBasket)
    const at = (o: Overview) => compactLine(overview.output.parse(o), false, false, NOW.getTime())
    const changed = { ...linked, attention: 'Amazon changed its pages' as const }
    expect(at({ ...base, arrivingToday: 2, source: changed })).toEqual({
      state: 'Amazon changed its pages',
      tone: 'warn',
    })
    expect(at({ ...base, arrivingToday: 2 })).toEqual({ state: '2 arriving today', tone: 'good' })
    expect(at(base)).toEqual({ state: 'Cart: 2 things', tone: 'info' })
    expect(at(overviewOf(emptyBasket)).state).toMatch(/^Last order 4 ?d(ays?)? ago$/)
  })
})

describe('splitCsv', () => {
  it('cuts only between rows outside quotes, each piece starting with the header', () => {
    const header = 'Order ID,Product Name\n'
    const plain = '1,"Plain"\n'
    const quoted = '2,"Two\nlines, ""quoted"""\n'
    const last = '3,"Last"\n'
    const pieces = splitCsv(header + plain + quoted + last, header.length + 30)
    expect(pieces).toEqual([header + plain, header + quoted, header + last])
    expect(splitCsv(header + plain, 1000)).toEqual([header + plain])
  })

  it('keeps every row of one order in the same piece, even apart', () => {
    const header = 'Website,Order ID,ASIN\n'
    const a1 = 'Amazon.com,111-1,B000000001\n'
    const b = 'Amazon.com,222-2,B000000002\n'
    const a2 = 'Amazon.com,111-1,B000000001\n'
    const pieces = splitCsv(header + a1 + b + a2, header.length + a1.length * 2)
    expect(pieces).toEqual([header + a1 + a2, header + b])
  })
})

describe('the checkout in the body (ADR-0054)', () => {
  const ready: Checkout = {
    id: 3,
    state: 'ready',
    line: 'Your order is ready at Amazon’s checkout: Buy now, Edit or Cancel.',
    checks: [
      'First checkout: delivery to 12 Example Lane, the card ending in 4242. If these are your usual ones, press These are my usual ones.',
      'It holds 3 items, as you confirmed.',
    ],
    passed: false,
    canBuy: false,
    whyNot: 'The check did not pass: press Edit to look at it on Amazon.',
    learn: true,
    total: { minor: 1234, currency: 'USD' },
    units: 3,
    count: 3,
    cartUrl: 'https://www.amazon.com/gp/cart/view.html',
    expiresAt: NOW.toISOString(),
    at: NOW.toISOString(),
  }
  const usualView = (card: string | null) => ({
    card,
    address: card === null ? null : '12 Example Lane',
    ceilings: { order: 150, day: 300, currency: 'USD', own: false },
  })
  const sentWith = (checkout: Checkout): Basket => ({
    ...fullBasket,
    lines: fullBasket.lines.map((l) => ({ ...l, state: 'sent' as const })),
    cartUrl: CART,
    estimate: null,
    sentAt: NOW.toISOString(),
    checkout,
  })

  it('shows the first checkout with its check, offers These are my usual ones, and Buy now waits', async () => {
    const mock = core(overviewOf(sentWith(ready), { ...linked, acting: true }))
      .handle(checkoutUsual, () => usualView('4242'))
      .handle(checkoutUsualView, () => usualView(null))
    show(mock)
    const panel = await screen.findByTestId('amazon-checkout')
    expect(panel.textContent).toContain('Your order is ready at Amazon’s checkout')
    expect(within(panel).getByRole('list', { name: 'Checkout check' }).textContent).toContain(
      'the card ending in 4242',
    )
    const buy = within(panel).getByRole('button', { name: 'Buy now · $12.34' })
    expect((buy as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(panel).getByRole('button', { name: 'These are my usual ones' }))
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'amazon.checkoutUsual')?.input).toEqual({
        learn: 3,
      })
    })
    // A checkout that passed: Buy now is the owner's press.
    cleanup()
    client?.close()
    const passed: Checkout = { ...ready, passed: true, canBuy: true, whyNot: null, learn: false }
    const next = core(overviewOf(sentWith(passed), { ...linked, acting: true }))
      .handle(checkoutBuy, () => ({ ...passed, state: 'placed' as const, line: 'Ordered.' }))
      .handle(checkoutUsualView, () => usualView('4242'))
    show(next)
    fireEvent.click(await screen.findByRole('button', { name: 'Buy now · $12.34' }))
    await waitFor(() => {
      expect(next.calls.find((c) => c.action === 'amazon.checkoutBuy')?.input).toEqual({ id: 3 })
    })
  })

  it('says in Connection whether Silas may take the cart to checkout, and changes the usual ones', async () => {
    const mock = core(overviewOf(emptyBasket))
      .handle(checkoutUsualView, () => usualView('4242'))
      .handle(checkoutUsual, () => usualView('9876'))
      .route('GET', '/v1/browser-link', () => linkView({ linked: true, connected: true }))
    show(mock)
    await openTab(/^Connection/)
    const acting = await screen.findByTestId('amazon-connection-acting')
    expect(acting.textContent).toContain('Off')
    expect(acting.textContent).toContain('Let Silas click and type on Amazon')
    expect(acting.textContent).toContain('a confirmed cart is then a link you open on Amazon')
    const usual = await screen.findByTestId('amazon-usual')
    expect(usual.textContent).toContain('Card ending in 4242 · 12 Example Lane')
    fireEvent.change(within(usual).getByLabelText('Usual card’s last four digits'), {
      target: { value: '9876' },
    })
    fireEvent.click(within(usual).getByRole('button', { name: 'Change the card' }))
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'amazon.checkoutUsual')?.input).toEqual({
        card: '9876',
      })
    })
  })
})

describe('changeText (#1138)', () => {
  const at = (was: number, now: number, currency = 'USD'): Usual => ({
    ...broccoli,
    lastPrice: { minor: was, currency: 'USD' },
    priceNow: { minor: now, currency, seenAt: NOW.toISOString() },
  })

  it('says a rise from exactly 5%, never at 4.9%, a drop as before, and nothing across currencies', () => {
    expect(changeText(at(200, 210))).toEqual({ text: '5% more than last time', tone: 'warn' })
    expect(changeText(at(1000, 1049))).toBeNull()
    expect(changeText(at(200, 236))).toEqual({ text: '18% more than last time', tone: 'warn' })
    expect(changeText(at(349, 307))).toEqual({ text: '12% less than last time', tone: 'good' })
    expect(changeText(at(200, 200))).toBeNull()
    expect(changeText(at(200, 300, 'EUR'))).toBeNull()
  })
})
