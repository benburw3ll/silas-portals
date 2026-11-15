// @vitest-environment jsdom
// Quit That on the portal's page (#469): the graphs board, and the ring's "Graphs" control that
// asks for it. A mock core with three invented habits; Habit C has no entries.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext, type WidgetPage } from '@silas/ui'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
const entry = (id: string, name: string) => ({
  habit: { id, name, ...HABIT, ...DAY },
  status: {
    habitId: id,
    name,
    ...NUMBERS,
    ...NO_LAST,
    ...WORDS,
    ...AMOUNTS,
    plan,
    benefits: { earned: [], ahead: [] },
  },
  last14: Array.from({ length: 14 }, () => 2),
})
const HABITS = [
  entry('aaaa0001', 'Habit A'),
  entry('bbbb0002', 'Habit B'),
  entry('cccc0003', 'Habit C'),
]

/** `n` days ending today with 3 uses a day under a limit of 4; none at all when `empty`. */
function makeSeries(habitId: string, n: number, empty: boolean): z.input<typeof Series> {
  const days = Array.from({ length: n }, (_, i) => {
    const day = addDays(TODAY, i - (n - 1))
    if (empty) return { day, had: null, waited: null, limit: null, total: null, avg7: null }
    return { day, had: 3, waited: 1, limit: 4, total: 3, avg7: i < 6 ? null : 3 }
  })
  const zero = Array.from({ length: 24 }, () => 0)
  return {
    habitId,
    days,
    trend: { falling: false, perDay: 0, goal: 0, goalOn: null },
    hours: { had: empty ? zero : zero.map((_, h) => (h === 20 ? 4 : 0)), waited: zero },
  }
}

function show(page: WidgetPage) {
  const asked: { habit: string; days: number }[] = []
  const mock = new MockCore()
    .handle(dashboard, () => ({
      today: TODAY,
      habits: HABITS,
      updatedAt: new Date().toISOString(),
    }))
    .handle(history, () => ({ from: TODAY, to: TODAY, habits: [] }))
    .handle(series, (input) => {
      asked.push(input)
      return makeSeries(input.habit, input.days, input.habit === 'cccc0003')
    })
  client = mock.client({ plugin: 'quit-that' })
  render(
    <CoreProvider client={client}>
      <WidgetPageContext.Provider value={page}>
        <Widget />
      </WidgetPageContext.Provider>
    </CoreProvider>,
  )
  return asked
}

describe('the graphs board on the portal page', () => {
  it('shows the comparison and a panel per habit, and one switch changes every panel', async () => {
    const asked = show({ page: true, popIn: () => undefined })
    const board = await screen.findByTestId('graphs-board')
    expect(document.querySelector('[data-wb-page="wide"]')).not.toBeNull()
    // The ring's rows are not on the page.
    expect(screen.queryByRole('list', { name: 'Habits' })).toBeNull()

    for (const name of ['Habit A', 'Habit B']) {
      const panel = await within(board).findByRole('region', { name })
      expect(await within(panel).findByTestId('graph-bars')).toBeTruthy()
      expect(within(panel).getByTestId('graph-bars').querySelectorAll('rect')).toHaveLength(30)
      expect(within(panel).getByTestId('graph-hours')).toBeTruthy()
      expect(within(panel).getByTestId('graph-trend').textContent).toBe('Not yet falling.')
    }
    const empty = within(board).getByRole('region', { name: 'Habit C' })
    expect(await within(empty).findByText('No entries yet.')).toBeTruthy()
    expect(within(empty).queryByRole('img')).toBeNull()
    const compare = await within(board).findByTestId('graph-compare')
    expect(
      [...compare.querySelectorAll('path[data-habit]')].map((p) => p.getAttribute('data-habit')),
    ).toEqual(['Habit A', 'Habit B', 'Habit C'])

    await userEvent.click(within(board).getByRole('button', { name: '90 days' }))
    const a = within(board).getByRole('region', { name: 'Habit A' })
    await within(a).findByRole('img', { name: /over the last 90 days/ })
    await within(board).findByRole('img', { name: /average over the last 90 days/ })
    for (const habit of ['aaaa0001', 'bbbb0002', 'cccc0003']) {
      expect(asked.filter((q) => q.habit === habit).map((q) => q.days)).toEqual(
        expect.arrayContaining([30, 90]),
      )
    }
    const b = within(board).getByRole('region', { name: 'Habit B' })
    await within(b).findByRole('img', { name: /over the last 90 days/ })
    for (const panel of [a, b]) {
      expect(within(panel).getByTestId('graph-bars').querySelectorAll('rect')).toHaveLength(90)
    }
  })
})

describe('the ring body', () => {
  it('has a "Graphs" control that asks for the page', async () => {
    const popOut = vi.fn()
    show({ page: false, popOut })
    await screen.findByRole('list', { name: 'Habits' })
    await userEvent.click(screen.getByRole('button', { name: 'Graphs for every habit' }))
    expect(popOut).toHaveBeenCalledOnce()
    expect(screen.queryByTestId('graphs-board')).toBeNull()
  })

  it('leaves the control out when the frame offers no page (window mode)', async () => {
    show({ page: false })
    await screen.findByRole('list', { name: 'Habits' })
    expect(screen.queryByRole('button', { name: 'Graphs for every habit' })).toBeNull()
  })
})
