// @vitest-environment jsdom
// The compare chart's two end dates and the header's streak chip (#1278), against a mock core with
// synthetic habits.
import { cleanup, render, screen } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { dashboard, history, series, type Series } from '../contract.ts'
import { addDays } from '../server/days.ts'
import { Compare } from '../ui/graphs.tsx'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const TODAY = '2026-03-03'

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
const AMOUNTS = { total: 1, limitBy: 'uses', amountUnit: null } as const
const plan = { ...STATE, held: false, nextStepOn: TODAY }
const benefits = { earned: [], ahead: [] }

const entry = (id: string, name: string, streakDays: number) => ({
  habit: { id, name, ...HABIT, ...DAY },
  status: {
    habitId: id,
    name,
    ...NUMBERS,
    ...NO_LAST,
    verdict: 'cutting-down' as const,
    reason: 'Down.',
    streakDays,
    ...AMOUNTS,
    plan,
    benefits,
  },
  last14: Array.from({ length: 14 }, () => 2),
})

/** `n` days ending today, each with a use and a 7-day average. */
const makeSeries = (habitId: string, n: number): z.input<typeof Series> => ({
  habitId,
  days: Array.from({ length: n }, (_, i) => ({
    day: addDays(TODAY, i - (n - 1)),
    had: 2,
    waited: 0,
    limit: 4,
    total: 2,
    avg7: 2,
  })),
  trend: { falling: false, perDay: 0, goal: 0, goalOn: null },
  hours: { had: Array.from({ length: 24 }, () => 0), waited: Array.from({ length: 24 }, () => 0) },
})

function show(ui: ReactNode, streaks: [number, number]) {
  const mock = new MockCore()
    .handle(dashboard, () => ({
      today: TODAY,
      habits: [entry('aaaa0001', 'Habit A', streaks[0]), entry('bbbb0002', 'Habit B', streaks[1])],
      updatedAt: new Date().toISOString(),
    }))
    .handle(history, () => ({ from: TODAY, to: TODAY, habits: [] }))
    .handle(series, (input) => makeSeries(input.habit, input.days))
  client = mock.client({ plugin: 'quit-that' })
  render(<CoreProvider client={client}>{ui}</CoreProvider>)
}

describe('the compare chart and the streak chip (#1278)', () => {
  it('labels the compare chart’s first and last date, as the habit’s own chart does', async () => {
    show(<Compare days={30} />, [0, 0])
    const compare = await screen.findByTestId('graph-compare')
    const dates = [...compare.querySelectorAll('text')]
      .map((t) => t.textContent)
      .filter((t) => t.includes('/'))
    // 30 days ending Mar 3: from Feb 2.
    expect(dates).toEqual(['2/2', '3/3'])
  })

  it('draws no chip at 0 days, and says what the chip counts when there is a streak', async () => {
    show(<Widget />, [0, 0])
    await screen.findByText('Habit A · Habit B')
    expect(screen.queryByText(/days? on track/)).toBeNull()
    cleanup()
    client?.close()

    show(<Widget />, [1, 3])
    const chip = await screen.findByText('Habit B · 3 days on track')
    expect(chip.closest('[title]')?.getAttribute('title')).toBe(
      'The longest streak: days in a row at or under the limit',
    )
  })
})
