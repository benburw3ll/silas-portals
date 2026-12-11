// @vitest-environment jsdom
// The Products section of a Quit That habit's settings (#1359) against a mock core, with
// synthetic habits and products.
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  addProduct,
  archiveProduct,
  catalog,
  dashboard,
  restoreProduct,
  updated,
  updateHabit,
  updateProduct,
  type CatalogProduct,
  type Habit,
} from '../contract.ts'
import Widget from '../ui/index.tsx'
import { openRow } from './open-row.ts'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const TODAY = '2026-03-03'
const HABIT: z.input<typeof Habit> = {
  id: 'aaaa0001',
  name: 'Habit A',
  aliases: [],
  plan: { startLimit: 5, goal: 0, stepBy: 1, stepEveryDays: 7 },
  planStart: TODAY,
  benefits: [],
  freshAi: false,
  wakeStart: 420,
  wakeEnd: 1380,
  amountUnit: 'mg',
  presets: [],
  limitBy: 'uses',
}
const status = {
  habitId: HABIT.id,
  name: HABIT.name,
  today: TODAY,
  count: 1,
  waited: 0,
  plan: {
    phase: 'stepping' as const,
    limit: 5,
    nextLimit: 4,
    measuringDay: null,
    held: false,
    nextStepOn: '2026-03-08',
  },
  lastAt: null,
  minutesSinceLast: null,
  usualGapMinutes: null,
  sameTimeYesterday: 0,
  avg7: 2,
  prevAvg7: 3,
  verdict: 'cutting-down' as const,
  reason: 'Down.',
  pacing: null,
  total: 1,
  limitBy: 'uses' as const,
  amountUnit: 'mg',
  benefits: { earned: [], ahead: [] },
  streakDays: 2,
}

type Item = z.input<typeof CatalogProduct>
const item = (id: number, name: string, over: Partial<Item>): Item => ({
  id,
  habitId: HABIT.id,
  name,
  aliases: [],
  sizeUnit: 'oz',
  concentration: 10,
  potencyPercent: null,
  sizes: [],
  basis: 'owner',
  effects: null,
  effectsBy: null,
  source: null,
  uses30: 0,
  lastAt: null,
  sort: id,
  archivedAt: null,
  ...over,
})

/** Product A sourced and most used, Product B typed by the owner, Product C with its potency. */
const products = (): Item[] => [
  item(2, 'Product B', {
    sort: 0,
    uses30: 5,
    sizes: [{ size: 8, name: null, dose: 80, ownDose: false }],
  }),
  item(1, 'Product A', {
    sort: 1,
    uses30: 20,
    sizes: [
      { size: 12, name: null, dose: 120, ownDose: false },
      { size: 20, name: null, dose: 200, ownDose: false },
    ],
    basis: 'sourced',
    source: { title: 'A source', year: 2025, url: 'https://example.com/a' },
  }),
  item(3, 'Product C', {
    sort: 2,
    uses30: 2,
    sizeUnit: 'g',
    concentration: 780,
    potencyPercent: 78,
    sizes: [{ size: 0.1, name: 'session', dose: 78, ownDose: false }],
    basis: 'sourced',
    effects: 'calm, slow',
    effectsBy: 'owner',
    source: { title: null, year: null, url: 'https://example.org/c' },
  }),
]

/** A mock core whose catalog is `list`, changed in place by the product actions. */
function show(list: Item[]) {
  const mock = new MockCore()
    .handle(dashboard, () => ({
      today: TODAY,
      habits: [{ habit: HABIT, status, last14: Array.from({ length: 14 }, () => 1) }],
      updatedAt: new Date().toISOString(),
    }))
    .handle(updateHabit, () => HABIT)
    .handle(catalog, () => ({
      habitId: HABIT.id,
      amountUnit: 'mg',
      byPotency: false,
      products: list,
    }))
    .handle(updateProduct, ({ product, dose }) => {
      const p = list.find((x) => String(x.id) === product)
      if (p === undefined) throw new Error('no product')
      // The owner's figure: the sizes scale, and the source stays for reference.
      if (dose !== undefined) {
        const first = p.sizes[0]?.size ?? 1
        p.sizes = p.sizes.map((s) => ({ ...s, dose: (dose / first) * s.size }))
        Object.assign(p, { basis: 'owner' })
      }
      return p
    })
    .handle(addProduct, (input) => item(9, input.name, { sizeUnit: input.sizeUnit }))
    .handle(archiveProduct, ({ product }) => {
      const p = list.find((x) => String(x.id) === product)
      if (p !== undefined) p.archivedAt = '2026-03-03T12:00:00.000Z'
      return { productId: Number(product) }
    })
    .handle(restoreProduct, ({ product }) => {
      const p = list.find((x) => String(x.id) === product)
      if (p === undefined) throw new Error('no product')
      p.archivedAt = null
      return p
    })
  client = mock.client({ plugin: 'quit-that' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
  return mock
}

/** Opens Habit A's settings and gives its Products section. */
async function openProducts() {
  await openRow('Habit A')
  await userEvent.click(await screen.findByRole('button', { name: 'Settings for Habit A' }))
  const section = await screen.findByRole('region', { name: 'Products' })
  await within(section).findByRole('list', { name: 'Your products' })
  return section
}

const callsOf = (mock: MockCore, action: string) => mock.calls.filter((c) => c.action === action)

describe('the products in a habit’s settings', () => {
  it('lists them most used first: sizes and figures, where each came from, the notes, and how many', async () => {
    show(products())
    const section = await openProducts()
    expect(within(section).getByText('3 of 40')).toBeTruthy()
    const rows = within(within(section).getByRole('list', { name: 'Your products' })).getAllByRole(
      'listitem',
    )
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([
      'Product A',
      'Product B',
      'Product C',
    ])
    const [a, b, c] = rows.map((r) => within(r))
    expect(a?.getByText('12 oz 120 mg · 20 oz 200 mg')).toBeTruthy()
    expect(a?.getByRole('link', { name: 'source ↗' }).getAttribute('href')).toBe(
      'https://example.com/a',
    )
    expect(b?.getByText('8 oz 80 mg')).toBeTruthy()
    expect(b?.getByText('typed by you')).toBeTruthy()
    expect(b?.queryByRole('link')).toBeNull()
    expect(c?.getByText('1 session 78 mg')).toBeTruthy()
    expect(c?.getByText('potency 78% · calm, slow')).toBeTruthy()
    // Amounts above it has no preset rows.
    expect(screen.queryByRole('button', { name: '+ Preset' })).toBeNull()
  })

  it('saves a changed figure for that product alone, which is then the owner’s', async () => {
    const mock = show(products())
    const section = await openProducts()
    await userEvent.click(within(section).getByRole('button', { name: /^Product A:/ }))
    const form = within(section).getByRole('group', { name: 'Change Product A' })
    // The second size has no figure of its own; the source shows for reference.
    expect(within(form).getByText('scaled')).toBeTruthy()
    expect(within(form).getByRole('link', { name: 'example.com ↗' })).toBeTruthy()
    await userEvent.clear(within(form).getByLabelText('Size 1 figure'))
    await userEvent.type(within(form).getByLabelText('Size 1 figure'), '130')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => {
      expect(within(section).queryByRole('group', { name: 'Change Product A' })).toBeNull()
    })
    expect(callsOf(mock, 'quit-that.updateProduct')).toEqual([
      { action: 'quit-that.updateProduct', input: { product: '1', dose: 130 } },
    ])
    expect(callsOf(mock, 'quit-that.updateHabit')).toEqual([])
    const a = within(section).getByRole('listitem', { name: 'Product A' })
    expect(await within(a).findByText('typed by you')).toBeTruthy()
    expect(within(a).getByText('12 oz 130 mg · 20 oz 216.667 mg')).toBeTruthy()
    // The source it had stays beside it, for reference.
    expect(within(a).getByRole('link', { name: 'source ↗' }).getAttribute('href')).toBe(
      'https://example.com/a',
    )
  })

  it('refuses a potency of 0 or over 100 in one line, and saves nothing', async () => {
    const mock = show(products())
    const section = await openProducts()
    await userEvent.click(within(section).getByRole('button', { name: /^Product C:/ }))
    const form = within(section).getByRole('group', { name: 'Change Product C' })
    for (const potency of ['0', '101']) {
      await userEvent.clear(within(form).getByLabelText('Potency %'))
      await userEvent.type(within(form).getByLabelText('Potency %'), potency)
      expect(
        within(form)
          .getAllByRole('alert')
          .map((a) => a.textContent),
      ).toEqual(['Potency is a number over 0 and at most 100.'])
      await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    }
    expect(callsOf(mock, 'quit-that.updateProduct')).toEqual([])
  })

  it('adds a product with a size and its figure, and at 40 says to archive one first', async () => {
    const mock = show(products())
    const section = await openProducts()
    await userEvent.click(within(section).getByRole('button', { name: '+ Add a product' }))
    const form = within(section).getByRole('group', { name: 'New product' })
    await userEvent.type(within(form).getByLabelText('Product name'), 'Product D')
    await userEvent.type(within(form).getByLabelText('Size 1'), '16 oz')
    await userEvent.type(within(form).getByLabelText('Size 1 figure'), '160')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => {
      expect(callsOf(mock, 'quit-that.addProduct')).toEqual([
        {
          action: 'quit-that.addProduct',
          input: {
            habit: HABIT.id,
            name: 'Product D',
            sizeUnit: 'oz',
            sizes: [{ size: 16 }],
            dose: 160,
          },
        },
      ])
    })
    cleanup()
    client?.close()

    const full = Array.from({ length: 40 }, (_, i) =>
      item(i + 1, `Product ${String(i + 1)}`, {
        sizes: [{ size: 1, name: null, dose: 10, ownDose: false }],
      }),
    )
    show(full)
    const all = await openProducts()
    expect(within(all).getByText('40 of 40')).toBeTruthy()
    expect(within(all).getByText('40 products at most: archive one first.')).toBeTruthy()
    expect(within(all).queryByRole('button', { name: '+ Add a product' })).toBeNull()
  })

  it('archives a product under Archived (n), and Restore brings it back', async () => {
    const mock = show(products())
    const section = await openProducts()
    await userEvent.click(within(section).getByRole('button', { name: /^Product B:/ }))
    const form = within(section).getByRole('group', { name: 'Change Product B' })
    await userEvent.click(within(form).getByRole('button', { name: 'Archive' }))
    expect(await within(section).findByText('Archived (1)')).toBeTruthy()
    const archived = within(section).getByRole('list', { name: 'Archived products' })
    expect(within(archived).getByRole('listitem', { name: 'Product B' })).toBeTruthy()
    const active = within(section).getByRole('list', { name: 'Your products' })
    expect(within(active).queryByRole('listitem', { name: 'Product B' })).toBeNull()
    expect(within(section).getByText('2 of 40')).toBeTruthy()

    await userEvent.click(within(archived).getByRole('button', { name: 'Restore Product B' }))
    await vi.waitFor(() => {
      expect(within(section).queryByText('Archived (1)')).toBeNull()
    })
    expect(within(active).getByRole('listitem', { name: 'Product B' })).toBeTruthy()
    expect(callsOf(mock, 'quit-that.archiveProduct')).toEqual([
      { action: 'quit-that.archiveProduct', input: { product: '2' } },
    ])
    expect(callsOf(mock, 'quit-that.restoreProduct')).toEqual([
      { action: 'quit-that.restoreProduct', input: { product: '2' } },
    ])
  })

  it('saves only what the owner changed, though Silas changed the product while it was open', async () => {
    const list = products()
    const mock = show(list)
    const section = await openProducts()
    await userEvent.click(within(section).getByRole('button', { name: /^Product C:/ }))
    const form = within(section).getByRole('group', { name: 'Change Product C' })
    // Silas changes its effects while the form is open.
    const c = list.find((p) => p.id === 3)
    if (c !== undefined) c.effects = 'calm, sleepy'
    act(() => {
      mock.emit(updated, { at: new Date().toISOString(), habitId: HABIT.id })
    })
    await vi.waitFor(() => {
      expect(callsOf(mock, 'quit-that.catalog')).toHaveLength(2)
    })
    await userEvent.type(within(form).getByLabelText('Product name'), ' new')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => {
      expect(callsOf(mock, 'quit-that.updateProduct')).toEqual([
        { action: 'quit-that.updateProduct', input: { product: '3', name: 'Product C new' } },
      ])
    })
  })

  it('never resends a size or a figure finer than a thousandth that the owner left alone', async () => {
    const fine = item(4, 'Product D', {
      sizeUnit: 'g',
      sizes: [
        { size: 1, name: null, dose: 10, ownDose: false },
        { size: 0.0125, name: null, dose: 0.0375, ownDose: true },
      ],
    })
    const mock = show([...products(), fine])
    const section = await openProducts()
    await userEvent.click(within(section).getByRole('button', { name: /^Product D:/ }))
    const form = within(section).getByRole('group', { name: 'Change Product D' })
    await userEvent.type(within(form).getByLabelText('Effects'), 'calm')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => {
      expect(callsOf(mock, 'quit-that.updateProduct')).toEqual([
        { action: 'quit-that.updateProduct', input: { product: '4', effects: 'calm' } },
      ])
    })
  })
})
