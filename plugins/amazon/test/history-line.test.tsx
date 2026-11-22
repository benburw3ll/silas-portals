// @vitest-environment jsdom
// The body's Orders says how far back the orders go once Silas reads back through older ones
// (#1038). Synthetic overview only: no order, product or person.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { orderList, overview } from '../contract.ts'
import { historyLine, OrdersCard } from '../ui/orders.tsx'
import type { Overview } from '../ui/shared.tsx'

const view: Overview = {
  orders: 0,
  lines: 0,
  firstAt: '2025-03-15T12:00:00.000Z',
  lastAt: null,
  importedAt: null,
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
    readAt: null,
    ordersAt: null,
    attention: null,
    history: { years: 3, backTo: '2025-03-15T12:00:00.000Z', reading: true },
  },
  store: 'www.amazon.com',
}

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

describe('Orders, how far back', () => {
  it('says how far back the orders go while older ones are still read', async () => {
    const mock = new MockCore()
      .handle(overview, () => view)
      .handle(orderList, () => ({ orders: [], more: false }))
    client = mock.client({ plugin: 'amazon' })
    render(createElement(CoreProvider, { client, children: createElement(OrdersCard) }))
    const line = await screen.findByTestId('amazon-history')
    expect(line.textContent).toBe('Orders back to March 2025, still reading older ones')
    // Once the reading ended, only how far back; before it began, nothing.
    const done = { years: 3, backTo: '2025-03-15T12:00:00.000Z', reading: false }
    expect(historyLine(done, undefined)).toBe('Orders back to March 2025')
    expect(historyLine(undefined, undefined)).toBeNull()
  })
})
