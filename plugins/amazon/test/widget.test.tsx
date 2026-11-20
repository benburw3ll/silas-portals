// @vitest-environment jsdom
// The Amazon widget against MockCore, with synthetic orders only: the setup state and an import,
// the basket and its "Open on Amazon to confirm" link, Add from the usual products, and the CSV
// splitter that sends a big export in pieces.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  basketAdd,
  basketSet,
  importOrders,
  mail,
  mailConnect,
  orders,
  overview,
  type Basket,
  type MailState,
  type Usual,
} from '../contract.ts'
import { splitCsv } from '../ui/format.ts'
import Widget from '../ui/index.tsx'

type Overview = z.input<(typeof overview)['output']>

const NOW = new Date('2026-06-15T12:00:00.000Z')
const CART = 'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B0TEST0001&Quantity.1=2'

const broccoli: Usual = {
  asin: 'B0TEST0001',
  name: 'Synthetic broccoli crowns',
  times: 6,
  units: 9,
  lastAt: '2026-06-01T15:00:00.000Z',
  lastPrice: { minor: 349, currency: 'USD' },
  url: 'https://www.amazon.com/dp/B0TEST0001',
}
const oatMilk: Usual = {
  asin: 'B0TEST0002',
  name: 'Synthetic oat milk',
  times: 3,
  units: 3,
  lastAt: '2026-05-20T15:00:00.000Z',
  lastPrice: null,
  url: 'https://www.amazon.com/dp/B0TEST0002',
}

const emptyBasket: Basket = { lines: [], units: 0, cartUrl: null }
const fullBasket: Basket = {
  lines: [{ ...broccoli, quantity: 2, query: 'broccoli' }],
  units: 2,
  cartUrl: CART,
}

function overviewOf(basket: Basket): Overview {
  return {
    orders: 12,
    lines: 20,
    firstAt: '2025-03-02T10:00:00.000Z',
    lastAt: '2026-06-01T15:00:00.000Z',
    importedAt: '2026-06-12T12:00:00.000Z',
    top: [broccoli, oatMilk],
    basket,
  }
}

const empty: Overview = {
  orders: 0,
  lines: 0,
  firstAt: null,
  lastAt: null,
  importedAt: null,
  top: [],
  basket: emptyBasket,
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
})

function show(mock: MockCore, page = false) {
  client = mock.client({ plugin: 'amazon' })
  const widget = createElement(
    WidgetPageContext.Provider,
    { value: { page, popIn: () => undefined } },
    createElement(Widget),
  )
  return render(createElement(CoreProvider, { client, children: widget }))
}

function core(start: Overview): MockCore {
  return new MockCore()
    .handle(overview, () => start)
    .handle(orders, () => ({
      lines: [
        {
          orderId: '111-0000001-0000001',
          orderedAt: '2026-06-01T15:00:00.000Z',
          day: '2026-06-01',
          asin: broccoli.asin,
          name: broccoli.name,
          quantity: 2,
          unitPrice: { minor: 349, currency: 'USD' },
          status: 'Closed',
        },
      ],
      total: 20,
    }))
}

describe('the Amazon widget', () => {
  it('shows the setup state when nothing is imported, and imports a picked CSV', async () => {
    const mock = core(empty).handle(importOrders, () => ({
      added: 2,
      updated: 1,
      skipped: 0,
      orders: 2,
    }))
    show(mock)
    await screen.findByText('Import your orders')
    expect(screen.getByRole('button', { name: 'Import orders' })).toBeTruthy()
    const csv = 'Order ID,ASIN\n111-0000001-0000001,B0TEST0001\n'
    fireEvent.change(screen.getByLabelText('Choose the orders CSV'), {
      target: { files: [new File([csv], 'Retail.OrderHistory.1.csv', { type: 'text/csv' })] },
    })
    await screen.findByText('Added 2, updated 1.')
    expect(mock.calls.filter((c) => c.action === 'amazon.import')).toEqual([
      { action: 'amazon.import', input: { csv } },
    ])
  })

  it('lists the basket and opens its cart link on Amazon, and steps a line', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const mock = core(overviewOf(fullBasket)).handle(basketSet, () => emptyBasket)
    const { container } = show(mock, true)
    const basket = await screen.findByRole('list', { name: 'Basket' })
    expect(basket.textContent).toContain('Synthetic broccoli crowns')
    expect(basket.textContent).toContain('Bought 6 times · $3.49 last')
    expect(container.querySelector('[data-testid="amazon-columns"]')).not.toBeNull()
    const list = await screen.findByRole('list', { name: 'Orders' })
    expect(list.textContent).toContain('Jun 1, 2026 · Closed')
    expect(list.textContent).toContain('2 × $3.49')
    fireEvent.click(screen.getByRole('button', { name: 'Open on Amazon to confirm' }))
    expect(open).toHaveBeenCalledWith(CART, '_blank', 'noopener')
    fireEvent.click(screen.getByRole('button', { name: 'One more Synthetic broccoli crowns' }))
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'amazon.basketSet')?.input).toEqual({
        asin: 'B0TEST0001',
        quantity: 3,
      })
    })
  })

  it('adds a usual product to the basket by its ASIN', async () => {
    const mock = core(overviewOf(emptyBasket)).handle(basketAdd, () => ({
      lines: [{ ...oatMilk, quantity: 1, query: oatMilk.asin }],
      unmatched: [],
      basket: {
        lines: [{ ...oatMilk, quantity: 1, query: oatMilk.asin }],
        units: 1,
        cartUrl: CART,
      },
    }))
    show(mock)
    await screen.findByText('The basket is empty. Ask Silas: I need 5 broccoli.')
    fireEvent.click(await screen.findByRole('button', { name: 'Add Synthetic oat milk' }))
    await waitFor(() => {
      expect(mock.calls.find((c) => c.action === 'amazon.basketAdd')?.input).toEqual({
        items: [{ query: 'B0TEST0002', quantity: 1 }],
      })
    })
  })

  it('connects Gmail, then says when it checked and what it added (ADR-0045)', async () => {
    const off: MailState = {
      connected: false,
      client: true,
      step: 'Open Amazon in the console and press Connect Gmail to sign in.',
      checkedAt: null,
      added: 0,
      error: null,
      emails: 0,
    }
    let state = off
    const mock = core(overviewOf(emptyBasket))
      .handle(mail, () => state)
      .handle(mailConnect, () => {
        state = { ...off, connected: true, step: null, checkedAt: NOW.toISOString(), added: 3 }
        return { connected: true, message: 'Gmail is connected.' }
      })
    show(mock)
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Gmail' }))
    await screen.findByText('Checked just now, added 3 order lines. Checks every hour.')
    expect(screen.getByRole('button', { name: 'Check now' })).toBeTruthy()
    expect(mock.calls.filter((c) => c.action === 'amazon.mailConnect')).toHaveLength(1)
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
