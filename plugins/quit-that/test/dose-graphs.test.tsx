// @vitest-environment jsdom
// Quit That's graphs in a habit's unit (#1366): the days, the trend and the range in words in
// mg, the range by product, and the comparison on each habit's own scale. A mock core with
// synthetic habits and series.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext, type WidgetPage } from '@silas/ui'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { dashboard, history, Series, series } from '../contract.ts'
import { addDays } from '../server/days.ts'
import { summary, trendLine } from '../ui/graphs.tsx'
import Widget from '../ui/index.tsx'
import { openRow } from './open-row.ts'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const TODAY = '2026-03-03'
const PLAN = { startLimit: 400, goal: 200, stepBy: 20, stepEveryDays: 7 }
const TRACKING = { phase: 'tracking' as const, limit: null, nextLimit: null, nextStepOn: null }
const STEPPING = { phase: 'stepping' as const, limit: 400, nextLimit: 380, nextStepOn: TODAY }

interface Kind {
  unit: string | null
  limitBy: 'uses' | 'amount'
  track: boolean
}
/** Habit A tracked only in mg; Habit B with a limit of 400 mg; Habits C and D counting uses. */
const KINDS: Record<string, Kind> = {
  'Habit A': { unit: 'mg', limitBy: 'amount', track: true },
  'Habit B': { unit: 'mg', limitBy: 'amount', track: false },
  'Habit C': { unit: null, limitBy: 'uses', track: false },
  'Habit D': { unit: null, limitBy: 'uses', track: false },
}
const USES: Kind = { unit: null, limitBy: 'uses', track: false }
/** "aaaa0001" for Habit A, "bbbb0002" for Habit B… */
const idOf = (name: string) => {
  const letter = name.slice(-1)
  return `${letter.toLowerCase().repeat(4)}000${String(1 + 'ABCD'.indexOf(letter))}`
}

const entry = (name: string) => {
  const k = KINDS[name] ?? USES
  const id = idOf(name)
  return {
    habit: {
      id,
      name,
      aliases: [],
      plan: { mode: k.track ? ('track' as const) : ('step-down' as const), ...PLAN },
      planStart: '2025-12-01',
      benefits: [],
      freshAi: false,
      wakeStart: 420,
      wakeEnd: 1380,
      amountUnit: k.unit,
      presets: [],
      limitBy: k.limitBy,
    },
    status: {
      habitId: id,
      name,
      today: TODAY,
      count: 3,
      waited: 0,
      plan: { ...(k.track ? TRACKING : STEPPING), measuringDay: null, held: false },
      lastAt: null,
      minutesSinceLast: null,
      usualGapMinutes: null,
      sameTimeYesterday: 0,
      avg7: 3,
      prevAvg7: 3,
      verdict: k.track ? null : ('moderation' as const),
      reason: 'Steady.',
      pacing: null,
      total: 3,
      limitBy: k.limitBy,
      amountUnit: k.unit,
      benefits: { earned: [], ahead: [] },
      streakDays: 0,
    },
    last14: Array.from({ length: 14 }, () => 3),
  }
}

type SeriesIn = z.input<typeof Series>
const PRODUCTS: Record<string, SeriesIn['products']> = {
  'Habit A': [
    { productId: 1, name: 'Product A', uses: 51, amount: 6120 },
    { productId: 2, name: 'Product B', uses: 30, amount: 2400 },
    { productId: 4, name: 'Product D', uses: 28, amount: 1680 },
  ],
  'Habit B': [{ productId: 3, name: 'Product C', uses: 60, amount: 6800 }],
}

/**
 * `n` days ending today: 4 uses on 19 days of each 30 and 3 on the rest (109 every 30 days), an
 * urge waited out every 10th day, and 340 mg a day for a habit with a unit; Habits C and D count
 * uses, averaging 2.1 and 3 a day.
 */
function makeSeries(name: string, n: number): SeriesIn {
  const k = KINDS[name] ?? USES
  const flat = name === 'Habit C' ? 2.1 : 3
  const days = Array.from({ length: n }, (_, i) => {
    const had = k.unit === null ? 3 : i % 30 < 19 ? 4 : 3
    const amount = k.unit === null ? null : 340
    return {
      day: addDays(TODAY, i - (n - 1)),
      had,
      waited: i % 10 === 0 ? 1 : 0,
      limit: k.track ? null : k.unit === null ? 4 : 400,
      total: amount ?? had,
      avg7: k.unit === null ? flat : 340,
      amount,
      avg7Amount: amount,
    }
  })
  const trend = k.track
    ? { falling: false, perDay: 6, goal: null, goalOn: null }
    : { falling: false, perDay: 0, goal: k.unit === null ? 0 : 200, goalOn: null }
  return {
    habitId: idOf(name),
    days,
    products: PRODUCTS[name] ?? [],
    trend,
    // The server's trend over the dose, for a habit with a unit.
    amountTrend: k.unit === null ? null : trend,
    hours: {
      had: Array.from({ length: 24 }, () => 0),
      waited: Array.from({ length: 24 }, () => 0),
    },
  }
}

function show(names: string[], page: WidgetPage = { page: false }) {
  const mock = new MockCore()
    .handle(dashboard, () => ({
      today: TODAY,
      habits: names.map(entry),
      updatedAt: new Date().toISOString(),
    }))
    .handle(history, () => ({ from: TODAY, to: TODAY, habits: [] }))
    .handle(series, ({ habit, days }) => {
      const name = names.find((n) => idOf(n) === habit) ?? 'Habit C'
      return makeSeries(name, days)
    })
  client = mock.client({ plugin: 'quit-that' })
  render(
    <CoreProvider client={client}>
      <WidgetPageContext.Provider value={page}>
        <Widget />
      </WidgetPageContext.Provider>
    </CoreProvider>,
  )
}

const openGraphs = async (name: string) => {
  await openRow(name)
  await userEvent.click(await screen.findByRole('button', { name: `Graphs for ${name}` }))
  const view = await screen.findByRole('region', { name: `Graphs for ${name}` })
  await within(view).findByTestId('graph-bars')
  return view
}

const titles = (view: HTMLElement) =>
  [...within(view).getByTestId('graph-bars').querySelectorAll('title')].map((t) => t.textContent)

const productRows = (view: HTMLElement) =>
  within(within(view).getByRole('list', { name: 'By product' }))
    .getAllByRole('listitem')
    .map((li) => li.getAttribute('aria-label'))

describe('the graphs of a habit with a unit', () => {
  it('draw its days in mg: the key, the tooltips with and without a limit, and the panel’s average', async () => {
    show(['Habit A', 'Habit B'])
    const a = await openGraphs('Habit A')
    expect(within(a).getByTestId('graph-key').textContent).toBe('mg a day7-day average')
    expect(within(a).queryByTestId('graph-limit')).toBeNull()
    expect(titles(a).at(-1)).toBe('Tue, Mar 3: 340 mg')
    expect(within(a).getByText('340 mg')).toBeTruthy()
    await userEvent.click(within(a).getByRole('button', { name: 'Back to the card' }))

    const b = await openGraphs('Habit B')
    expect(within(b).getByTestId('graph-key').textContent).toBe('mg a daylimit7-day average')
    expect(titles(b).at(-2)).toBe('Mon, Mar 2: 340 of 400 mg')
    cleanup()
    client?.close()

    // The grown console's panel says the average in the unit.
    show(['Habit A'], { page: true, popIn: () => undefined })
    // The habit's card stands open too (#1438): the panel is the one in the graphs board.
    const board = await screen.findByTestId('graphs-board')
    const panel = await within(board).findByRole('region', { name: 'Habit A' })
    expect((await within(panel).findByTestId('graph-average-words')).textContent).toBe(
      '7-day average 340 mg a day',
    )
  })

  it('says the trend and the range in the unit, by product, and groups thousands over 90 days', async () => {
    show(['Habit A', 'Habit B', 'Habit C'])
    const a = await openGraphs('Habit A')
    expect(within(a).getByTestId('graph-trend').textContent).toBe('Rising about 6 mg a day.')
    expect(
      within(a).getByText(
        '30 days tracked: 10,200 mg from 109 uses (340 mg a day), 3 urges waited out.',
      ),
    ).toBeTruthy()
    expect(productRows(a)).toEqual([
      'Product A: 6,120 mg, 51 uses, 60%',
      'Product B: 2,400 mg, 30 uses, 24%',
      'Product D: 1,680 mg, 28 uses, 16%',
    ])
    await userEvent.click(within(a).getByRole('button', { name: '90 days' }))
    expect(
      await within(a).findByText(
        '90 days tracked: 30,600 mg from 327 uses (340 mg a day), 9 urges waited out.',
      ),
    ).toBeTruthy()
    await userEvent.click(within(a).getByRole('button', { name: 'Back to the card' }))

    // Uses logged with no product come last.
    const b = await openGraphs('Habit B')
    expect(productRows(b)).toEqual([
      'Product C: 6,800 mg, 60 uses, 67%',
      'Without a product: 3,400 mg, 49 uses, 33%',
    ])
    await userEvent.click(within(b).getByRole('button', { name: 'Back to the card' }))

    // A habit without products has no such list.
    const c = await openGraphs('Habit C')
    expect(within(c).queryByTestId('graph-products')).toBeNull()
  })

  it('compares a mg habit and a uses habit each on its own scale, and two uses habits on one', async () => {
    show(['Habit A', 'Habit C'])
    let view = await openGraphs('Habit A')
    await userEvent.click(within(view).getByRole('switch', { name: 'Compare habits' }))
    let compare = await within(view).findByTestId('graph-compare')
    expect(
      within(compare).getByText('Each habit’s 7-day average, each on its own scale.'),
    ).toBeTruthy()
    expect(
      within(compare)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Habit A: 340 mg a day', 'Habit C: 2.1 a day'])
    const tops = () =>
      [...compare.querySelectorAll('path[data-habit]')].map((p) => p.getAttribute('data-top'))
    expect(tops()).toEqual(['340', '2.1'])
    cleanup()
    client?.close()

    show(['Habit C', 'Habit D'])
    view = await openGraphs('Habit C')
    await userEvent.click(within(view).getByRole('switch', { name: 'Compare habits' }))
    compare = await within(view).findByTestId('graph-compare')
    expect(within(compare).getByText('Each habit’s 7-day average on one scale.')).toBeTruthy()
    expect(tops()).toEqual(['3', '3'])
  })
})

describe('the words of a habit with a unit', () => {
  const base = makeSeries('Habit B', 30)
  const parsed = (s: SeriesIn) => Series.parse(s)

  it('says the trend in the unit, and a habit tracked only falls, rises or stays flat', () => {
    const falling = { falling: true, perDay: -6, goal: 200, goalOn: '2026-03-20' }
    expect(trendLine(parsed({ ...base, amountTrend: falling }), 'mg')).toBe(
      'Falling about 6 mg a day; at this rate it reaches the goal of 200 mg around Fri, Mar 20.',
    )
    const track = (perDay: number) =>
      trendLine(
        parsed({
          ...base,
          amountTrend: { falling: perDay < 0, perDay, goal: null, goalOn: null },
        }),
        'mg',
      )
    expect(track(-6)).toBe('Falling about 6 mg a day.')
    expect(track(6)).toBe('Rising about 6 mg a day.')
    expect(track(0)).toBe('Flat.')
  })

  it('reads the dose trend for a habit whose limit counts uses, and the uses trend with no unit', () => {
    const s = parsed({
      ...base,
      trend: { falling: true, perDay: -0.2, goal: 2, goalOn: null },
      amountTrend: { falling: true, perDay: -6, goal: null, goalOn: null },
    })
    expect(trendLine(s, 'mg')).toBe('Falling about 6 mg a day.')
    expect(trendLine(s, null)).toBe(
      'Falling about 0.2 a day; the goal of 2 is over a year away at this rate.',
    )
  })

  it('sums the range in the unit, with the days over the limit only for a habit with one', () => {
    // Two days over the limit of 400.
    const days = base.days.map((d, i) => (i < 2 ? { ...d, total: 480, amount: 480 } : d))
    // A total reads to a thousandth; its mean to a tenth, a thousandth only under 1.
    expect(summary(parsed({ ...base, days }), 'mg')).toBe(
      '30 days tracked: 10,480 mg from 109 uses (349.3 mg a day), 3 urges waited out, over the limit on 2 days.',
    )
    const track = { ...base.trend, goal: null }
    expect(summary(parsed({ ...base, trend: track }), 'mg')).toBe(
      '30 days tracked: 10,200 mg from 109 uses (340 mg a day), 3 urges waited out.',
    )
    // Three uses of a 0.125 mg product on one day: 0.375 mg, not the tenth's 0.4.
    const one = base.days.map((d, i) =>
      i === base.days.length - 1
        ? { ...d, had: 3, waited: 0, total: 0.375, amount: 0.375 }
        : { ...d, had: null, waited: null, total: null, amount: null },
    )
    expect(summary(parsed({ ...base, days: one, trend: track }), 'mg')).toBe(
      '1 day tracked: 0.375 mg from 3 uses (0.375 mg a day), 0 urges waited out.',
    )
  })
})
