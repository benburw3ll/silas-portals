// @vitest-environment jsdom
// Every product in the Amazon body opens its page on Amazon (#1036): a candidate, a Buy again row,
// a cart line and an order's line, each through its picture and name, one link the keyboard
// reaches. Pick, Add and the steppers stay their own buttons, and opening changes nothing in the
// cart. Synthetic products and order ids only, against MockCore.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  arriving,
  basketAdd,
  orderList,
  overview,
  wishes,
  wishPick,
  type Basket,
  type Order,
  type Usual,
  type Wish,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

type Overview = z.input<(typeof overview)['output']>

const NOW = new Date('2026-06-15T12:00:00.000Z')
const page = (asin: string) => `https://www.amazon.com/dp/${asin}`

const kettle: Usual = {
  asin: 'B0TESTKET1',
  name: 'Synthetic kettle descaler',
  times: 4,
  units: 4,
  lastAt: '2026-06-01T15:00:00.000Z',
  lastPrice: { minor: 599, currency: 'USD' },
  url: page('B0TESTKET1'),
  image: null,
  priceNow: null,
  lowest: null,
  store: null,
}

const cart: Basket = {
  lines: [
    {
      ...kettle,
      asin: 'B0TESTCRT1',
      name: 'Synthetic rice crackers',
      url: page('B0TESTCRT1'),
      quantity: 2,
      query: null,
      price: { minor: 299, currency: 'USD' },
      state: 'added',
      why: 'owner',
      from: null,
    },
  ],
  units: 2,
  cartUrl: null,
  estimate: { minor: 598, currency: 'USD' },
  sentAt: null,
}

const wish = (url: string | null): Wish => ({
  id: 3,
  words: 'desk lamp',
  quantity: 1,
  maxPrice: null,
  note: null,
  state: 'pick',
  waiting: null,
  candidates: [
    {
      asin: 'B0TESTLMP1',
      name: 'Example Clamp Desk Lamp',
      price: { minor: 2499, currency: 'USD' },
      listPrice: null,
      deal: null,
      rating: 4.4,
      ratings: 210,
      delivery: null,
      image: null,
      url,
    },
  ],
  askedAt: NOW.toISOString(),
})

const shipped: Order = {
  orderId: '111-0000007-0000007',
  orderedAt: '2026-06-12T15:00:00.000Z',
  day: '2026-06-12',
  total: { minor: 899, currency: 'USD' },
  status: 'shipped',
  expectedDay: '2026-06-16',
  deliveredDay: null,
  url: 'https://www.amazon.com/gp/your-account/order-details?orderID=111-0000007-0000007',
  items: [
    {
      asin: 'B0TESTSOK1',
      name: 'Synthetic wool socks',
      quantity: 1,
      unitPrice: { minor: 899, currency: 'USD' },
      image: null,
      url: page('B0TESTSOK1'),
    },
  ],
}

const view: Overview = {
  orders: 3,
  lines: 4,
  firstAt: '2026-01-02T10:00:00.000Z',
  lastAt: '2026-06-12T15:00:00.000Z',
  importedAt: '2026-06-12T15:00:00.000Z',
  top: [kettle],
  basket: cart,
  arriving: 1,
  arrivingToday: 0,
  source: {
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
  },
  store: 'www.amazon.com',
}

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

function show(open: Wish) {
  const mock = new MockCore()
    .handle(overview, () => view)
    .handle(arriving, () => ({ orders: [shipped] }))
    .handle(wishes, () => ({ wishes: [open] }))
    .handle(orderList, () => ({ orders: [], more: false }))
    .handle(wishPick, () => ({ basket: cart }))
    .handle(basketAdd, () => ({ lines: [], unmatched: [], basket: cart }))
  client = mock.client({ plugin: 'amazon' })
  const widget = createElement(
    WidgetPageContext.Provider,
    { value: { page: false, popIn: () => undefined } },
    createElement(Widget),
  )
  render(createElement(CoreProvider, { client, children: widget }))
  return mock
}

/** The product's link: one stop for the keyboard, saying where it goes, the server's address. */
async function linkTo(product: string, url: string) {
  const link = await screen.findByRole('link', { name: `Open ${product} on Amazon` })
  expect(link.getAttribute('href')).toBe(url)
  expect(link.tabIndex).toBe(0)
  expect(link.textContent).toContain(product)
  return link
}

describe('a product in the Amazon body', () => {
  it('opens a candidate’s page from its row, and Pick stays its own button', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const mock = show(wish(page('B0TESTLMP1')))
    const link = await linkTo('Example Clamp Desk Lamp', page('B0TESTLMP1'))
    // The picture is inside the link, with the name.
    expect(within(link).getByTestId('picture-empty')).toBeTruthy()
    fireEvent.click(link)
    expect(open).toHaveBeenCalledWith(page('B0TESTLMP1'), '_blank', 'noopener')
    const pick = screen.getByRole('button', { name: 'Pick Example Clamp Desk Lamp' })
    expect(link.contains(pick)).toBe(false)
    // Two keyboard stops: the link and the button each take the focus.
    pick.focus()
    expect(document.activeElement).toBe(pick)
    link.focus()
    expect(document.activeElement).toBe(link)
    expect(mock.calls.some((c) => c.action === 'amazon.wishPick')).toBe(false)
    fireEvent.click(pick)
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'amazon.wishPick')?.input).toEqual({
        id: 3,
        asin: 'B0TESTLMP1',
      })
    })
  })

  it('shows a candidate with no store known as plain words, no link', async () => {
    show(wish(null))
    await screen.findByRole('button', { name: 'Pick Example Clamp Desk Lamp' })
    expect(
      screen.queryByRole('link', { name: 'Open Example Clamp Desk Lamp on Amazon' }),
    ).toBeNull()
  })

  it('opens a Buy again product’s page, and Add stays its own button', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const mock = show(wish(null))
    fireEvent.click(await screen.findByRole('tab', { name: 'Buy again' }))
    const link = await linkTo('Synthetic kettle descaler', page('B0TESTKET1'))
    fireEvent.click(link)
    expect(open).toHaveBeenCalledWith(page('B0TESTKET1'), '_blank', 'noopener')
    const add = screen.getByRole('button', { name: 'Add Synthetic kettle descaler' })
    expect(link.contains(add)).toBe(false)
    add.focus()
    expect(document.activeElement).toBe(add)
    link.focus()
    expect(document.activeElement).toBe(link)
    fireEvent.click(add)
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'amazon.basketAdd')?.input).toEqual({
        items: [{ query: 'B0TESTKET1', quantity: 1 }],
      })
    })
  })

  it('opens a cart line’s page and changes nothing in the cart', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const mock = show(wish(null))
    const link = await linkTo('Synthetic rice crackers', page('B0TESTCRT1'))
    fireEvent.click(link)
    expect(open).toHaveBeenCalledWith(page('B0TESTCRT1'), '_blank', 'noopener')
    expect(
      link.contains(screen.getByRole('button', { name: 'One more Synthetic rice crackers' })),
    ).toBe(false)
    expect(mock.calls.filter((c) => c.action.startsWith('amazon.basket'))).toEqual([])
  })

  it('opens the page of an order’s line, not the order’s', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    show(wish(null))
    fireEvent.click(await screen.findByRole('tab', { name: /^Orders/ }))
    const list = await screen.findByRole('list', { name: 'Arriving' })
    fireEvent.click(within(list).getByRole('button', { expanded: false }))
    const lines = await screen.findByRole('list', { name: 'Order 111-0000007-0000007' })
    const link = within(lines).getByRole('link', { name: 'Open Synthetic wool socks on Amazon' })
    expect(link.getAttribute('href')).toBe(page('B0TESTSOK1'))
    fireEvent.click(link)
    expect(open).toHaveBeenCalledWith(page('B0TESTSOK1'), '_blank', 'noopener')
    expect(open).toHaveBeenCalledTimes(1)
  })
})
