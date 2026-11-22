// @vitest-environment jsdom
// The body's Prices list (#1039), under Buy again: the moves amazon.prices answers, rises first,
// "paid $9.99 on Mar 1, today $11.99, +20%", each row opening its product on Amazon by the row's
// own link. Nothing shows while nothing moved. Synthetic products only, against MockCore.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { arriving, orderList, overview, prices, wishes, type PriceMove } from '../contract.ts'
import Widget from '../ui/index.tsx'

type Overview = z.input<(typeof overview)['output']>

const page = (asin: string) => `https://www.amazon.com/dp/${asin}`

const view: Overview = {
  orders: 2,
  lines: 3,
  firstAt: '2026-03-01T15:00:00.000Z',
  lastAt: '2026-03-05T15:00:00.000Z',
  importedAt: '2026-03-05T15:00:00.000Z',
  top: [],
  basket: { lines: [], units: 0, cartUrl: null, estimate: null, sentAt: null },
  arriving: 0,
  arrivingToday: 0,
  source: {
    linked: true,
    away: false,
    allowed: true,
    drawn: true,
    acting: false,
    extensionOld: false,
    paused: false,
    readAt: '2026-04-02T07:20:00.000Z',
    ordersAt: '2026-04-02T07:20:00.000Z',
    attention: null,
  },
  store: 'www.amazon.com',
}

const move = (over: Partial<PriceMove>): PriceMove => ({
  asin: 'B0TESTSTD1',
  name: 'Synthetic phone stand',
  paid: { minor: 999, currency: 'USD' },
  paidDay: '2026-03-01',
  now: { minor: 1199, currency: 'USD' },
  nowDay: '2026-04-02',
  pct: 20,
  direction: 'up',
  times: 2,
  url: page('B0TESTSTD1'),
  image: null,
  ...over,
})

const MOVES: PriceMove[] = [
  move({}),
  move({
    asin: 'B0TESTOAT1',
    name: 'Synthetic oat drink',
    paid: { minor: 249, currency: 'USD' },
    now: { minor: 219, currency: 'USD' },
    nowDay: '2026-03-30',
    pct: -12,
    direction: 'down',
    url: page('B0TESTOAT1'),
  }),
]

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
  vi.restoreAllMocks()
  // The tab last chosen is kept for the window (#1041): each test starts on Shop.
  localStorage.clear()
})

function show(moves: PriceMove[]) {
  const mock = new MockCore()
    .handle(overview, () => view)
    .handle(arriving, () => ({ orders: [] }))
    .handle(wishes, () => ({ wishes: [] }))
    .handle(orderList, () => ({ orders: [], more: false }))
    .handle(prices, () => ({ today: '2026-04-02', moves }))
  client = mock.client({ plugin: 'amazon' })
  const widget = createElement(
    WidgetPageContext.Provider,
    { value: { page: false, popIn: () => undefined } },
    createElement(Widget),
  )
  render(createElement(CoreProvider, { client, children: widget }))
  return mock
}

describe('the Prices list', () => {
  it('lists the moves rises first, and each row opens its product', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    show(MOVES)
    fireEvent.click(await screen.findByRole('tab', { name: 'Buy again' }))
    const list = await screen.findByRole('list', { name: 'Prices' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      'Synthetic phone standpaid $9.99 on Mar 1, today $11.99, +20%',
      'Synthetic oat drinkpaid $2.49 on Mar 1, $2.19 on Mar 30, −12%',
    ])
    const link = within(list).getByRole('link', { name: 'Open Synthetic oat drink on Amazon' })
    expect(link.getAttribute('href')).toBe(page('B0TESTOAT1'))
    fireEvent.click(link)
    expect(open).toHaveBeenCalledWith(page('B0TESTOAT1'), '_blank', 'noopener')
  })

  it('shows nothing while nothing moved', async () => {
    const mock = show([])
    await screen.findByText('Nothing to show yet.')
    await vi.waitFor(() => {
      expect(mock.calls.some((c) => c.action === 'amazon.prices')).toBe(true)
    })
    expect(screen.queryByRole('list', { name: 'Prices' })).toBeNull()
  })
})
