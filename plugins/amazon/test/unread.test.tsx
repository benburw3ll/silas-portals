// @vitest-environment jsdom
// The body's Orders with an order Silas could not read from Amazon's page (#1034): a row with its
// day and "Not read" that opens the order on Amazon. Synthetic order ids and products only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { orderList, type Order } from '../contract.ts'
import { OrdersCard } from '../ui/orders.tsx'

const URL_OF = (id: string) => `https://www.amazon.com/gp/your-account/order-details?orderID=${id}`

const read: Order = {
  orderId: '111-0000021-0000021',
  orderedAt: '2026-06-12T15:00:00.000Z',
  day: '2026-06-12',
  total: { minor: 349, currency: 'USD' },
  status: 'delivered',
  read: true,
  expectedDay: null,
  deliveredDay: '2026-06-13',
  url: URL_OF('111-0000021-0000021'),
  items: [
    {
      asin: 'B0TEST0021',
      name: 'Synthetic tea',
      quantity: 1,
      unitPrice: { minor: 349, currency: 'USD' },
      image: null,
      url: null,
    },
  ],
}
const notRead: Order = {
  orderId: '111-0000022-0000022',
  orderedAt: '2026-06-10T15:00:00.000Z',
  day: '2026-06-10',
  total: null,
  status: 'unknown',
  read: false,
  expectedDay: null,
  deliveredDay: null,
  url: URL_OF('111-0000022-0000022'),
  items: [],
}

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
  vi.restoreAllMocks()
})

describe('Orders with an order not read', () => {
  it('lists it with its day and "Not read", and opens it on Amazon', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const mock = new MockCore().handle(orderList, () => ({ orders: [read, notRead], more: false }))
    client = mock.client({ plugin: 'amazon' })
    render(createElement(CoreProvider, { client, children: createElement(OrdersCard) }))
    const list = await screen.findByRole('list', { name: 'Orders' })
    const row = await within(list).findByRole('button', { name: /not read: open on Amazon/ })
    expect(row.textContent).toContain('Not read')
    expect(row.querySelector('time')?.getAttribute('dateTime')).toBe(notRead.orderedAt)
    // The order that was read still opens its lines here.
    expect(within(list).getByRole('button', { expanded: false }).textContent).toContain('$3.49')
    fireEvent.click(row)
    expect(open).toHaveBeenCalledWith(URL_OF('111-0000022-0000022'), '_blank', 'noopener')
  })
})
