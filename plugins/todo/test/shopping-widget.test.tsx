// @vitest-environment jsdom
// The body's Shopping section against a mock core (#980): Enter adds the line, its tick box moves
// it into the Bought fold, and Put back brings it back. Synthetic data only.
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { shopAdd, shopBought, shopping, type ShopItem, type Shopping } from '../contract.ts'
import { ShoppingSection } from '../ui/shopping.tsx'

const AT = '2026-03-02T14:20:00.000Z'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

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
      return moved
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
