// @vitest-environment jsdom
// The body's Shopping section against a mock core (#980): Enter adds the line, its tick box moves
// it into the Bought fold, and Put back brings it back; with prices (#983), each line's store and
// price, Where to buy, Look up prices within the budget, and the Deals-off line. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  shopAdd,
  shopBought,
  shopping,
  shopPrices,
  type ShopItem,
  type ShopPrices,
  type Shopping,
} from '../contract.ts'
import { seenAgo } from '../money.ts'
import { ShoppingSection } from '../ui/shopping.tsx'

const AT = '2026-03-02T14:20:00.000Z'

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse(AT))
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

const line = (id: string, name: string, quantity = 1): ShopItem => ({
  id,
  name,
  quantity,
  note: '',
  status: 'open',
  createdAt: AT,
  boughtAt: null,
})
const show = (core: MockCore) => {
  client = core.client({ plugin: 'todo' })
  return render(createElement(CoreProvider, { client, children: createElement(ShoppingSection) }))
}

/** A mock core holding one shopping list, changed by the add and tick actions. */
function listCore() {
  let list: Shopping = { items: [], bought: [] }
  let n = 0
  const core = new MockCore()
    .handle(shopping, () => list)
    .handle(shopAdd, ({ items }) => {
      const added: ShopItem[] = items.map((i) => ({
        id: `line-${String(++n)}`,
        name: i.name,
        quantity: i.quantity ?? 1,
        note: '',
        status: 'open',
        createdAt: AT,
        boughtAt: null,
      }))
      list = { ...list, items: [...list.items, ...added] }
      return { added }
    })
    .handle(shopBought, ({ id, bought }) => {
      const all = [...list.items, ...list.bought]
      const line = all.find((l) => l.id === id)
      if (line === undefined) throw new Error('no such line')
      const moved: ShopItem = bought
        ? { ...line, status: 'bought', boughtAt: AT }
        : { ...line, status: 'open', boughtAt: null }
      const rest = all.filter((l) => l.id !== id)
      list = {
        items: [...rest.filter((l) => l.status === 'open'), ...(bought ? [] : [moved])],
        bought: [...(bought ? [moved] : []), ...rest.filter((l) => l.status === 'bought')],
      }
      return { ...moved, left: list.items.length }
    })
  return core
}

describe("the To-do body's Shopping section", () => {
  it('adds a line on Enter, ticks it into the Bought fold and puts it back', async () => {
    const core = listCore()
    client = core.client({ plugin: 'todo' })
    const { container } = render(
      createElement(CoreProvider, { client, children: createElement(ShoppingSection) }),
    )
    const field = await screen.findByRole('textbox', { name: 'Add to the shopping list' })
    await screen.findByText('Nothing to buy.')
    fireEvent.change(field, { target: { value: 'oat milk, eggs x2' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => {
      expect(core.calls.filter((c) => c.action === 'todo.shopAdd').map((c) => c.input)).toEqual([
        {
          items: [
            { name: 'oat milk', quantity: 1 },
            { name: 'eggs', quantity: 2 },
          ],
          via: 'widget',
        },
      ])
    })
    expect((field as HTMLInputElement).value).toBe('')
    await screen.findByRole('checkbox', { name: 'Bought: eggs' })
    expect(container.querySelector('[data-shop="line-2"] [data-quantity]')?.textContent).toBe('×2')
    expect(container.querySelector('[data-shop="line-1"] [data-quantity]')).toBeNull()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Bought: oat milk' }))
    const fold = await screen.findByRole('button', { name: 'Bought (1)' })
    expect(screen.queryByRole('checkbox', { name: 'Bought: oat milk' })).toBeNull()
    fireEvent.click(fold)
    fireEvent.click(screen.getByRole('button', { name: 'Put back oat milk' }))
    await screen.findByRole('checkbox', { name: 'Bought: oat milk' })
    expect(core.calls.filter((c) => c.action === 'todo.shopBought').map((c) => c.input)).toEqual([
      { id: 'line-1', bought: true },
      { id: 'line-1', bought: false },
    ])
  })
})

const usd = (minor: number) => ({ minor, currency: 'USD' })
const LINES = [
  line('l1', 'oat milk', 2),
  line('l2', 'bread'),
  line('l3', 'jam'),
  line('l4', 'rice'),
]
const PRICES: ShopPrices = {
  available: true,
  lines: [
    {
      id: 'l1',
      name: 'oat milk',
      quantity: 2,
      cheapest: {
        store: 'Store B',
        landed: usd(279),
        url: 'https://example.test/store-b',
        source: 'hunt',
        seenAt: '2026-03-01T10:00:00.000Z',
      },
      fresh: true,
      looking: false,
    },
    {
      id: 'l2',
      name: 'bread',
      quantity: 1,
      cheapest: {
        store: 'Store A',
        landed: usd(199),
        url: null,
        source: 'purchase',
        seenAt: '2026-02-20T10:00:00.000Z',
      },
      fresh: false,
      looking: false,
    },
    { id: 'l3', name: 'jam', quantity: 1, cheapest: null, fresh: false, looking: false },
    { id: 'l4', name: 'rice', quantity: 1, cheapest: null, fresh: false, looking: true },
  ],
  stores: [
    { store: 'Store A', count: 1, totals: [usd(199)] },
    { store: 'Store B', count: 1, totals: [usd(558)] },
  ],
  lookUpsLeft: 1,
}

describe("the Shopping section's prices", () => {
  it("shows each line's store and price, where to buy, and how many look-ups fit today", async () => {
    const core = new MockCore()
      .handle(shopping, () => ({ items: LINES, bought: [] }))
      .handle(shopPrices, () => PRICES)
    const { container } = show(core)
    await screen.findByText('Where to buy')
    const price = (id: string) =>
      container.querySelector(`[data-shop="${id}"] [data-price]`)?.textContent
    expect(price('l1')).toMatch(/^Store B .*5\.58 · seen yesterday$/)
    expect(container.querySelector('[data-shop="l1"] a')?.getAttribute('href')).toBe(
      'https://example.test/store-b',
    )
    expect(price('l2')).toMatch(/^Store A .*1\.99 · seen 10 days ago$/)
    expect(price('l3')).toBe('No price yet')
    expect(price('l4')).toBe('Looking…')
    const stores = [...container.querySelectorAll('[data-store]')].map((s) => s.textContent)
    expect(stores).toHaveLength(2)
    expect(stores[0]).toMatch(/^Store A1 thing.*1\.99$/)
    expect(stores[1]).toMatch(/^Store B1 thing.*5\.58$/)
    // bread (not fresh) and jam need a look-up; rice is being looked up. One fits today.
    expect(screen.getByRole('button', { name: 'Look up 1 · 1 wait for tomorrow' })).toBeTruthy()
    // No basket button: Amazon is no source (ADR-0091).
    expect(screen.queryByRole('button', { name: /basket/i })).toBeNull()
  })

  it("counts a price's age in the owner's calendar days, not 24-hour spans (WG-22)", () => {
    const now = Date.parse('2026-03-02T08:00:00.000Z')
    // Ten hours ago, across the owner's midnight: yesterday.
    expect(seenAgo('2026-03-01T22:00:00.000Z', now, 'UTC')).toBe('seen yesterday')
    // The same seven hours are one day in UTC, and yesterday where the day is five hours behind.
    expect(seenAgo('2026-03-02T01:00:00.000Z', now, 'UTC')).toBe('seen today')
    expect(seenAgo('2026-03-02T01:00:00.000Z', now, 'Etc/GMT+5')).toBe('seen yesterday')
  })

  it('says to turn on Deals when its prices are not available, and the list still works', async () => {
    const core = new MockCore()
      .handle(shopping, () => ({ items: LINES, bought: [] }))
      .handle(shopPrices, () => ({ ...PRICES, available: false, stores: [] }))
    const { container } = show(core)
    expect(await screen.findByText('Turn on Deals to see prices')).toBeTruthy()
    expect(container.querySelector('[data-price]')).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'Bought: jam' })).toBeTruthy()
  })
})
