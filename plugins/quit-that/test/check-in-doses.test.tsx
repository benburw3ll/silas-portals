// @vitest-environment jsdom
// Quit That's check-in with products and what waits on the card (#1365), against a mock core with
// synthetic habits, products and lookups.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  catalog,
  checkIn,
  dashboard,
  log,
  logDose,
  settleDose,
  type CatalogProduct,
  type DashboardWaiting,
  type DashboardProduct,
} from '../contract.ts'
import Widget from '../ui/index.tsx'
import { openRow } from './open-row.ts'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const TODAY = '2026-03-03'
const ID = 'aaaa0001'
const HABIT = {
  id: ID,
  name: 'Habit A',
  aliases: [],
  plan: { mode: 'track' as const, startLimit: 5, goal: 0, stepBy: 1, stepEveryDays: 7 },
  planStart: TODAY,
  benefits: [],
  freshAi: false,
  wakeStart: 420,
  wakeEnd: 1380,
  amountUnit: 'mg',
  presets: [],
  limitBy: 'uses' as const,
}
const STATUS = {
  habitId: ID,
  name: 'Habit A',
  today: TODAY,
  count: 3,
  waited: 0,
  plan: {
    phase: 'tracking' as const,
    limit: null,
    measuringDay: null,
    nextStepOn: null,
    nextLimit: null,
    held: false,
  },
  lastAt: null,
  minutesSinceLast: null,
  usualGapMinutes: null,
  sameTimeYesterday: 0,
  avg7: 3,
  prevAvg7: 3,
  avg7Amount: 380,
  verdict: null,
  reason: 'Tracking only: 415 mg today; 380 mg a day this week.',
  pacing: null,
  total: 3,
  amount: 415,
  limitBy: 'uses' as const,
  amountUnit: 'mg',
  benefits: { earned: [], ahead: [] },
}

type Offered = z.input<typeof DashboardProduct>
/** In the owner's order; Product A is the most used. */
const PRODUCTS: Offered[] = [
  { id: 2, name: 'Product B', sizeUnit: 'oz', size: 8, sizeName: null, dose: 80, uses30: 5 },
  { id: 1, name: 'Product A', sizeUnit: 'oz', size: 12, sizeName: null, dose: 120, uses30: 20 },
  { id: 3, name: 'Product C', sizeUnit: 'ml', size: 30, sizeName: null, dose: 90, uses30: 1 },
]

const CATALOG: z.input<typeof CatalogProduct>[] = [
  {
    id: 1,
    habitId: ID,
    name: 'Product A',
    aliases: [],
    sizeUnit: 'oz',
    concentration: 10,
    potencyPercent: null,
    sizes: [
      { size: 12, name: null, dose: 120, ownDose: false },
      { size: 16, name: null, dose: 160, ownDose: false },
    ],
    basis: 'owner',
    effects: null,
    effectsBy: null,
    source: null,
    uses30: 20,
    lastAt: null,
    sort: 1,
    archivedAt: null,
  },
]

type Waiting = z.input<typeof DashboardWaiting>
const waiting = (id: number, product: string, over: Partial<Waiting> = {}): Waiting => ({
  id,
  product,
  size: 16,
  sizeUnit: 'oz',
  sizeName: null,
  at: new Date(Date.now() - 30 * 60_000).toISOString(),
  uses: 1,
  dose: 150,
  potencyPercent: null,
  source: { site: 'example.com', url: `https://example.com/${product.slice(-1).toLowerCase()}` },
  status: 'found',
  reason: null,
  scaled: false,
  scaledFrom: null,
  ...over,
})

/** The day after a log of one more, at `dose` mg. */
const after = (dose: number) => ({
  habitId: ID,
  count: 4,
  amount: 415 + dose,
  total: 4,
  limit: null,
  verdict: null,
})

function show(products: Offered[], items: Waiting[] = []) {
  const mock = new MockCore()
    .handle(dashboard, () => ({
      today: TODAY,
      habits: [
        {
          habit: HABIT,
          status: { ...STATUS, streakDays: 0 },
          last14: Array.from({ length: 14 }, () => 3),
          products,
          waiting: items,
        },
      ],
      updatedAt: new Date().toISOString(),
    }))
    .handle(checkIn, () => ({ ...STATUS, checkInId: 'ci-1', freshAi: false }))
    .handle(catalog, () => ({ habitId: ID, amountUnit: 'mg', byPotency: false, products: CATALOG }))
    .handle(log, ({ kind }) => ({
      entryId: 11,
      habitId: ID,
      kind,
      at: new Date().toISOString(),
      alreadyLogged: false,
      count: 4,
      waited: 0,
      limit: null,
      verdict: null,
      total: 4,
      amount: 495,
    }))
    .handle(logDose, ({ product, size }) => {
      if (product === 'Product A' && size === 12) {
        return {
          status: 'logged' as const,
          ...after(120),
          productId: 1,
          product: 'Product A',
          size: 12,
          sizeUnit: 'oz',
          sizeName: null,
          dose: 120,
          uses: 1,
          entryIds: [12],
          at: new Date().toISOString(),
        }
      }
      if (product === 'Product A') {
        return {
          status: 'confirm' as const,
          habitId: ID,
          lookupId: 7,
          product: 'Product A',
          size: 20,
          sizeUnit: 'oz',
          dose: 200,
          scaledFrom: 12,
          uses: 1,
        }
      }
      return {
        status: 'looking' as const,
        habitId: ID,
        lookupId: 8,
        product,
        size: 16,
        sizeUnit: 'oz',
        uses: 1,
      }
    })
    .handle(settleDose, ({ lookup, answer, dose }) => ({
      ...after(dose ?? 200),
      lookupId: lookup,
      outcome: answer === 'log' ? ('logged' as const) : ('cancelled' as const),
      message: answer === 'log' ? 'Logged.' : 'Cancelled: nothing logged.',
      product: 'Product A',
      size: 20,
      sizeUnit: 'oz',
      dose: dose ?? 200,
      entryIds: [13],
    }))
  client = mock.client({ plugin: 'quit-that' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
  return mock
}

const callsOf = (mock: MockCore, action: string) =>
  mock.calls.filter((c) => c.action === action).map((c) => c.input)

/** Opens Habit A's check-in. */
async function checkInPanel() {
  await openRow('Habit A')
  await userEvent.click(screen.getByRole('button', { name: 'I want one' }))
  const panel = await screen.findByRole('region', { name: 'Check-in for Habit A' })
  await within(panel).findByText(/^Tracking only:/)
  return panel
}

/** Opens "Something else…" in the check-in and fills it in. */
async function somethingElse(panel: HTMLElement, name: string, size: string) {
  await userEvent.click(within(panel).getByRole('button', { name: 'Something else…' }))
  const form = within(panel).getByRole('group', { name: 'Something else' })
  await userEvent.type(within(form).getByLabelText('Product'), name)
  await userEvent.type(within(form).getByLabelText('Size'), size)
  return form
}

describe('the check-in of a habit with products', () => {
  it('offers its products most used first, and a tap logs one once; with none, "Having one"', async () => {
    const mock = show(PRODUCTS)
    const panel = await checkInPanel()
    const offered = within(within(panel).getByRole('group', { name: 'Having one' }))
      .getAllByRole('button')
      .map((b) => b.textContent)
    expect(offered).toEqual([
      'Product A 12 oz · 120 mg',
      'Product B 8 oz · 80 mg',
      'Product C 30 ml · 90 mg',
    ])
    expect(
      within(panel)
        .getAllByRole('button')
        .map((b) => b.textContent)
        .slice(3),
    ).toEqual(['Something else…', "I'll wait", '✨ Fresh take', 'Close'])
    await userEvent.click(within(panel).getByRole('button', { name: 'Product B 8 oz · 80 mg' }))
    // Tracked only: the day's count and dose, never a limit or a measuring week.
    await within(panel).findByText('✅ Logged Product B 8 oz: 80 mg. Today 4 · 495 mg.')
    expect(callsOf(mock, 'quit-that.log')).toEqual([
      { habit: ID, kind: 'had', checkInId: 'ci-1', method: 'Product B' },
    ])
    cleanup()
    client?.close()

    show([])
    const plain = await checkInPanel()
    expect(within(plain).getByRole('button', { name: 'Having one' })).toBeTruthy()
    expect(within(plain).queryByRole('group', { name: 'Having one' })).toBeNull()
  })

  it('logs a known product and size from "Something else…" at once, with no lookup', async () => {
    const mock = show(PRODUCTS)
    const panel = await checkInPanel()
    await userEvent.click(within(panel).getByRole('button', { name: 'Something else…' }))
    const form = within(panel).getByRole('group', { name: 'Something else' })
    await userEvent.type(within(form).getByLabelText('Product'), 'duct a')
    await userEvent.click(
      within(await within(form).findByRole('group', { name: 'Matching products' })).getByRole(
        'button',
        { name: 'Product A' },
      ),
    )
    const sizes = within(form).getByRole('group', { name: 'Sizes of Product A' })
    expect(
      within(sizes)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['12 oz', '16 oz'])
    await userEvent.click(within(sizes).getByRole('button', { name: '12 oz' }))
    await userEvent.click(within(form).getByRole('button', { name: 'Log it' }))
    await within(panel).findByText('✅ Logged Product A 12 oz: 120 mg. Today 4 · 535 mg.')
    expect(callsOf(mock, 'quit-that.logDose')).toEqual([
      { product: 'Product A', habit: ID, size: 12, sizeUnit: 'oz', uses: 1 },
    ])
    expect(callsOf(mock, 'quit-that.settleDose')).toEqual([])
  })

  it('shows a new size’s scaled figure, and logs it only after ✅', async () => {
    const mock = show(PRODUCTS)
    const panel = await checkInPanel()
    const form = await somethingElse(panel, 'Product A', '20 oz')
    await userEvent.click(within(form).getByRole('button', { name: 'Log it' }))
    await within(form).findByText('Product A 20 oz: 200 mg, scaled from 12 oz. Log it?')
    expect(callsOf(mock, 'quit-that.settleDose')).toEqual([])
    expect(callsOf(mock, 'quit-that.log')).toEqual([])
    await userEvent.click(within(form).getByRole('button', { name: '✅ Log it' }))
    await within(panel).findByText('✅ Logged Product A 20 oz: 200 mg. Today 4 · 615 mg.')
    expect(callsOf(mock, 'quit-that.settleDose')).toEqual([{ lookup: 7, answer: 'log' }])
  })

  it('says a product not yet known waits on the card, and logs nothing', async () => {
    const mock = show(PRODUCTS)
    const panel = await checkInPanel()
    const form = await somethingElse(panel, 'Product E', '16 oz')
    await userEvent.click(within(form).getByRole('button', { name: 'Log it' }))
    await within(form).findByText('Looking it up. It waits on the card for your OK.')
    expect(callsOf(mock, 'quit-that.logDose')).toEqual([
      { product: 'Product E', habit: ID, size: 16, sizeUnit: 'oz', uses: 1 },
    ])
    expect(callsOf(mock, 'quit-that.log')).toEqual([])
    expect(callsOf(mock, 'quit-that.settleDose')).toEqual([])
  })
})

describe('what waits on the card', () => {
  it('shows a figure found with its source, "1 to confirm" on the row, and ✅ answers once', async () => {
    const mock = show(PRODUCTS, [waiting(1, 'Product E')])
    const rowButton = await openRow('Habit A')
    expect(rowButton.getAttribute('aria-label')).toMatch(/· 1 to confirm$/)
    expect(within(rowButton).getByText('1 to confirm').dataset.tone).toBe('warn')
    const block = screen.getByRole('group', { name: 'Waiting: Product E' })
    expect(within(block).getByText(/^Product E 16 oz, at .+: 150 mg$/)).toBeTruthy()
    expect(within(block).getByRole('link', { name: 'source ↗' }).getAttribute('href')).toBe(
      'https://example.com/e',
    )
    await userEvent.click(within(block).getByRole('button', { name: '✅ Log it' }))
    await vi.waitFor(() => {
      expect(callsOf(mock, 'quit-that.settleDose')).toEqual([{ lookup: 1, answer: 'log' }])
    })
  })

  it('takes the owner’s figure with ✏ and cancels with ✖, each once; a running lookup says so', async () => {
    const mock = show(PRODUCTS, [
      waiting(2, 'Product G', { dose: 90 }),
      waiting(3, 'Product F', { status: 'failed', dose: null, source: null, reason: 'not_found' }),
      waiting(4, 'Product H', { status: 'running', dose: null, source: null }),
    ])
    const row = await openRow('Habit A')
    expect(row.getAttribute('aria-label')).toMatch(/2 to confirm$/)
    expect(screen.getByText('Looking up Product H…')).toBeTruthy()
    const g = screen.getByRole('group', { name: 'Waiting: Product G' })
    await userEvent.click(within(g).getByRole('button', { name: '✏ Change' }))
    const figure = within(g).getByLabelText('Figure for Product G')
    await userEvent.type(figure, '140')
    // The ✅ beside the owner's figure, not the one for the figure found.
    const line = figure.parentElement ?? g
    await userEvent.click(within(line).getByRole('button', { name: '✅ Log it' }))
    const f = screen.getByRole('group', { name: 'Waiting: Product F' })
    expect(within(f).getByText('No figure found for Product F.')).toBeTruthy()
    expect(within(f).queryByRole('button', { name: '✅ Log it' })).toBeNull()
    await userEvent.click(within(f).getByRole('button', { name: '✖ Cancel' }))
    await vi.waitFor(() => {
      expect(callsOf(mock, 'quit-that.settleDose')).toEqual([
        { lookup: 2, answer: 'log', dose: 140 },
        { lookup: 3, answer: 'cancel' },
      ])
    })
  })

  it('asks for the size, and offers no ✅ Log it, for a figure found with no size known', async () => {
    show(PRODUCTS, [
      waiting(5, 'Product D', { size: null, sizeUnit: null, sizeName: 'session', dose: 80 }),
    ])
    await openRow('Habit A')
    const d = screen.getByRole('group', { name: 'Waiting: Product D' })
    expect(within(d).queryByRole('button', { name: '✅ Log it' })).toBeNull()
    await userEvent.click(within(d).getByRole('button', { name: '✏ Change' }))
    expect(within(d).getByLabelText('Size of Product D')).toBeTruthy()
    // A figure alone can't log it: the hub would refuse it for want of the size.
    await userEvent.type(within(d).getByLabelText('Figure for Product D'), '80')
    const logIt = within(d).getByRole<HTMLButtonElement>('button', { name: '✅ Log it' })
    expect(logIt.disabled).toBe(true)
    await userEvent.type(within(d).getByLabelText('Size of Product D'), '12')
    expect(logIt.disabled).toBe(false)
  })

  it('looks a failed one up again, and offers that for no other', async () => {
    const mock = show(PRODUCTS, [
      waiting(2, 'Product G', { dose: 90 }),
      waiting(3, 'Product F', { status: 'failed', dose: null, source: null, reason: 'bad_reply' }),
    ])
    await openRow('Habit A')
    expect(screen.getByText('The lookup for Product F stopped.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Look again' }))
    await vi.waitFor(() => {
      expect(callsOf(mock, 'quit-that.settleDose')).toEqual([{ lookup: 3, answer: 'again' }])
    })
  })
})
