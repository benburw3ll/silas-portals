// @vitest-environment jsdom
// Quit That's Graphs view against a mock core, with synthetic habits and series.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { dashboard, history, series, type Series } from '../contract.ts'
import { addDays } from '../server/days.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const TODAY = '2026-03-03'

// A habit's row on the dashboard: only the names and ids matter to the graphs.
const PLAN = { startLimit: 6, goal: 0, stepBy: 1, stepEveryDays: 7 }
const HABIT = { aliases: [], plan: PLAN, planStart: TODAY, benefits: [], freshAi: false }
const DAY = {
  wakeStart: 420,
  wakeEnd: 1380,
  amountUnit: null,
  presets: [],
  limitBy: 'uses' as const,
}
const STATE = { phase: 'stepping', limit: 4, nextLimit: 3, measuringDay: null } as const
const NUMBERS = { today: TODAY, count: 1, waited: 0, sameTimeYesterday: 0, avg7: 3, prevAvg7: 4 }
const NO_LAST = { lastAt: null, minutesSinceLast: null, usualGapMinutes: null, pacing: null }
const WORDS = { verdict: 'cutting-down', reason: 'Down.', streakDays: 2 } as const
const AMOUNTS = { total: 1, limitBy: 'uses', amountUnit: null } as const
const plan = { ...STATE, held: false, nextStepOn: TODAY }
const benefits = { earned: [], ahead: [] }

const entry = (id: string, name: string) => ({
  habit: { id, name, ...HABIT, ...DAY },
  status: { habitId: id, name, ...NUMBERS, ...NO_LAST, ...WORDS, ...AMOUNTS, plan, benefits },
  last14: Array.from({ length: 14 }, () => 2),
})

const board = () => ({
  today: TODAY,
  habits: [entry('aaaa0001', 'Habit A'), entry('bbbb0002', 'Habit B')],
  updatedAt: new Date().toISOString(),
})

/** `n` days ending today: empty for the first 5, then uses falling from 6, under a limit of 4. */
function makeSeries(habitId: string, n: number, falling = true): z.input<typeof Series> {
  const days = Array.from({ length: n }, (_, i) => {
    const day = addDays(TODAY, i - (n - 1))
    if (i < 5) return { day, had: null, waited: null, limit: null, total: null, avg7: null }
    const had = falling ? Math.max(0, 6 - Math.floor((i - 5) / 5)) : 3
    return { day, had, waited: i % 2, limit: 4, total: had, avg7: i < 7 ? null : had + 0.5 }
  })
  const hadHours = Array.from({ length: 24 }, (_, h) => (h === 21 ? 5 : h === 9 ? 2 : 0))
  const waitedHours = Array.from({ length: 24 }, (_, h) => (h === 8 ? 3 : 0))
  return {
    habitId,
    days,
    trend: falling
      ? { falling: true, perDay: -0.2, goal: 0, goalOn: '2026-03-20' }
      : { falling: false, perDay: 0, goal: 0, goalOn: null },
    hours: { had: hadHours, waited: waitedHours },
  }
}

function show() {
  const asked: { habit: string; days: number }[] = []
  const mock = new MockCore()
    .handle(dashboard, board)
    .handle(history, () => ({ from: TODAY, to: TODAY, habits: [] }))
    .handle(series, (input) => {
      asked.push(input)
      return makeSeries(input.habit, input.days, input.habit === 'aaaa0001')
    })
  client = mock.client({ plugin: 'quit-that' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
  return asked
}

const openGraphs = async (name: string) => {
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}: `) }))
  await userEvent.click(await screen.findByRole('button', { name: `Graphs for ${name}` }))
  return await screen.findByRole('region', { name: `Graphs for ${name}` })
}

describe('the Graphs view', () => {
  it('shows the bars, the limit line, the average line, the goal estimate and the hour pattern', async () => {
    const asked = show()
    const view = await openGraphs('Habit A')
    const bars = await within(view).findByTestId('graph-bars')
    expect(bars.querySelectorAll('rect')).toHaveLength(30)
    expect(bars.querySelectorAll('[data-bar="empty"]')).toHaveLength(5)
    expect(bars.querySelectorAll('[data-bar="bad"]').length).toBeGreaterThan(0)
    expect(bars.querySelectorAll('[data-bar="info"]')).toHaveLength(1)
    expect(within(view).getByTestId('graph-limit').getAttribute('d')).toMatch(/^M.+H/)
    expect(within(view).getByTestId('graph-average').getAttribute('d')).toMatch(/^M.+L/)
    expect(within(view).getByTestId('graph-trend').textContent).toBe(
      'Falling about 0.2 a day; at this rate it reaches the goal of 0 around Fri, Mar 20.',
    )
    expect(within(view).getByTestId('graph-hours').querySelectorAll('[data-hour]')).toHaveLength(24)
    expect(within(view).getByTestId('graph-hours-words').textContent).toBe(
      'Uses most often 9 PM–10 PM; urges waited out most often 8 AM–9 AM.',
    )
    expect(
      within(view).getByText(
        '25 days tracked: 100 uses, 13 urges waited out, over the limit on 10 days.',
      ),
    ).toBeTruthy()

    // 90 days: the same view, asked again with the longer range.
    await userEvent.click(within(view).getByRole('button', { name: '90 days' }))
    await within(view).findByRole('img', { name: /over the last 90 days/ })
    expect(within(view).getByTestId('graph-bars').querySelectorAll('rect')).toHaveLength(90)
    expect(asked).toEqual([
      { habit: 'aaaa0001', days: 30 },
      { habit: 'aaaa0001', days: 90 },
    ])

    // Back to the card.
    await userEvent.click(within(view).getByRole('button', { name: 'Back to the card' }))
    expect(screen.queryByRole('region', { name: 'Graphs for Habit A' })).toBeNull()
    expect(screen.getByRole('button', { name: 'I want one' })).toBeTruthy()
  })

  it('says "Not yet falling" for a flat habit', async () => {
    show()
    const view = await openGraphs('Habit B')
    expect((await within(view).findByTestId('graph-trend')).textContent).toBe('Not yet falling.')
  })

  it('compares every habit’s average on one scale when switched on, off by default', async () => {
    const asked = show()
    const view = await openGraphs('Habit A')
    await within(view).findByTestId('graph-bars')
    expect(within(view).queryByTestId('graph-compare')).toBeNull()
    await userEvent.click(within(view).getByRole('switch', { name: 'Compare habits' }))
    const compare = await within(view).findByTestId('graph-compare')
    const lines = [...compare.querySelectorAll('path[data-habit]')]
    expect(lines.map((l) => l.getAttribute('data-habit'))).toEqual(['Habit A', 'Habit B'])
    const names = within(compare)
      .getAllByRole('listitem')
      .map((li) => li.textContent)
    expect(names).toEqual(['Habit A: 2.5 a day', 'Habit B: 3.5 a day'])
    expect(asked).toContainEqual({ habit: 'bbbb0002', days: 30 })
  })
})
