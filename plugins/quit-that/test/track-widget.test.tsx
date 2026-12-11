// @vitest-environment jsdom
// A Quit That habit tracked only in the widget (#1364): its row, its card, its check-in, the
// settings' "Just track it" and half-life, and "In you now". A mock core with synthetic habits.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { checkIn, dashboard, history, updateHabit, type Habit, type Status } from '../contract.ts'
import { addDays } from '../server/days.ts'
import Widget from '../ui/index.tsx'
import { openRow } from './open-row.ts'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

const TODAY = '2026-03-03'
const NOW = new Date('2026-03-03T15:00:00.000Z')
const PLAN = { startLimit: 5, goal: 0, stepBy: 1, stepEveryDays: 7 }

const habit = (id: string, name: string, over: Partial<z.input<typeof Habit>> = {}) => ({
  id,
  name,
  aliases: [],
  plan: { mode: 'track' as const, ...PLAN },
  planStart: '2026-02-01',
  benefits: [],
  freshAi: false,
  wakeStart: 420,
  wakeEnd: 1380,
  amountUnit: 'mg',
  presets: [],
  limitBy: 'uses' as const,
  ...over,
})

const TRACKING = {
  phase: 'tracking' as const,
  limit: null,
  measuringDay: null,
  nextStepOn: null,
  nextLimit: null,
  held: false,
}
const STEPPING = {
  phase: 'stepping' as const,
  limit: 5,
  measuringDay: null,
  nextStepOn: '2026-03-08',
  nextLimit: 4,
  held: false,
}

/** Habit A tracked only: 3 today at 415 mg, 2 uses and 380 mg on each of the 7 days before. */
type StatusIn = Partial<z.input<typeof Status>> & { streakDays?: number }
const status = (id: string, name: string, over: StatusIn = {}) => ({
  habitId: id,
  name,
  today: TODAY,
  count: 3,
  waited: 0,
  plan: TRACKING,
  lastAt: '2026-03-03T13:30:00.000Z',
  minutesSinceLast: 90,
  usualGapMinutes: null,
  sameTimeYesterday: 2,
  avg7: 2,
  prevAvg7: 2,
  // The server's dose average over the same days (#1366).
  avg7Amount: 380,
  verdict: null,
  reason: 'Tracking only: 415 mg today; 380 mg a day this week.',
  pacing: null,
  total: 3,
  amount: 415,
  limitBy: 'uses' as const,
  amountUnit: 'mg',
  benefits: { earned: [], ahead: [] },
  streakDays: 0,
  ...over,
})

const LAST14 = [0, 0, 0, 0, 0, 0, 2, 2, 2, 2, 2, 2, 2, 3]
const LAST14_MG = [0, 0, 0, 0, 0, 0, 380, 380, 380, 380, 380, 380, 380, 415]

const entry = (h: ReturnType<typeof habit>, s: ReturnType<typeof status>) => ({
  habit: h,
  status: s,
  last14: LAST14,
  last14Amount: LAST14_MG,
})

/** Habit A tracked only; Habit B with a plan and a unit, counting uses. */
const twoHabits = () => [
  entry(habit('aaaa0001', 'Habit A'), status('aaaa0001', 'Habit A')),
  entry(
    habit('bbbb0002', 'Habit B', { plan: PLAN }),
    status('bbbb0002', 'Habit B', {
      plan: STEPPING,
      verdict: 'cutting-down',
      reason: '3 of 5 today.',
      amount: 340,
      avg7: 3,
      prevAvg7: 4,
      streakDays: 2,
    }),
  ),
]

/** 14 days of history ending today, every day with no limit while tracking. */
const days = (ids: string[]) => ({
  from: addDays(TODAY, -13),
  to: TODAY,
  habits: ids.map((habitId) => ({
    habitId,
    name: 'Habit',
    had: 0,
    waited: 0,
    days: LAST14.map((had, i) => ({
      day: addDays(TODAY, i - 13),
      had,
      waited: 0,
      limit: habitId === 'aaaa0001' ? null : 5,
      total: had,
      amount: LAST14_MG[i] ?? 0,
    })),
  })),
})

function show(habits: ReturnType<typeof twoHabits>, mock = new MockCore()) {
  mock
    .handle(dashboard, () => ({ today: TODAY, habits, updatedAt: new Date().toISOString() }))
    .handle(history, () => days(habits.map((h) => h.habit.id)))
  client = mock.client({ plugin: 'quit-that' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
  return mock
}

describe('a habit tracked only', () => {
  it('reads as a count and a total, with its 7-day average and neutral bars', async () => {
    show(twoHabits())
    const a = await screen.findByRole('button', {
      name: 'Habit A: 3 today, 415 mg; 7-day average 380 mg',
    })
    expect(within(a).getByText('3 · 415 mg')).toBeTruthy()
    expect(within(a).getByText('7-day average 380 mg')).toBeTruthy()
    expect(within(a).queryByText(/under|over|at the limit/)).toBeNull()
    await within(a).findByTitle('Tue, Mar 3: 415 mg')
    const bars = [...a.querySelectorAll('[data-bar]')].map((e) => e.getAttribute('data-bar'))
    expect(bars.slice(6)).toEqual([...Array<string>(7).fill('neutral'), 'info'])
    expect(bars.filter((b) => b === 'good' || b === 'bad')).toEqual([])
    // A habit with a plan and a unit counting uses keeps its limit, with the dose beside the count.
    const b = screen.getByRole('button', { name: 'Habit B: 3 today, 340 mg, 2 under; ≤ 5 a day' })
    expect(within(b).getByText('3 · 340 mg')).toBeTruthy()
    expect(within(b).getByText('2 under')).toBeTruthy()
    cleanup()
    client?.close()

    // Under 3 days there is no average yet.
    show([
      entry(
        habit('aaaa0001', 'Habit A'),
        status('aaaa0001', 'Habit A', { avg7: null, avg7Amount: null }),
      ),
    ])
    expect(
      await screen.findByRole('button', { name: 'Habit A: 3 today, 415 mg; No average yet' }),
    ).toBeTruthy()
  })

  it('says a small dose total as it is, not rounded to a tenth', async () => {
    show([
      entry(
        habit('aaaa0001', 'Habit A', { amountUnit: 'g' }),
        status('aaaa0001', 'Habit A', { count: 1, total: 1, amount: 0.04, amountUnit: 'g' }),
      ),
    ])
    const a = await screen.findByRole('button', { name: /^Habit A: 1 today, 0\.04 g;/ })
    expect(within(a).getByText('1 · 0.04 g')).toBeTruthy()
    const card = screen.getByRole('region', { name: 'Habit A' })
    expect(within(card).getByText('0.04')).toBeTruthy()
  })

  it('opens a card with two Stats and no verdict, bar or plan; its check-in has no verdict or pacing', async () => {
    const habits = twoHabits()
    const mock = new MockCore().handle(checkIn, () => ({
      ...status('aaaa0001', 'Habit A'),
      checkInId: 'ci-1',
      freshAi: false,
    }))
    show(habits, mock)
    await openRow('Habit A')
    const card = screen.getByRole('region', { name: 'Habit A' })
    expect(within(card).getByText('Today')).toBeTruthy()
    expect(within(card).getByText('415')).toBeTruthy()
    expect(within(card).getByText('from 3')).toBeTruthy()
    expect(within(card).getByText('7-day average')).toBeTruthy()
    expect(within(card).getByText('380')).toBeTruthy()
    expect(within(card).getByText('a day')).toBeTruthy()
    expect(within(card).queryByRole('meter')).toBeNull()
    expect(within(card).queryByText(/Tracking only/)).toBeNull()
    expect(within(card).getByText(/^Last: /)).toBeTruthy()

    await userEvent.click(within(card).getByRole('button', { name: 'I want one' }))
    const panel = await screen.findByRole('region', { name: 'Check-in for Habit A' })
    await within(panel).findByText('Tracking only: 415 mg today; 380 mg a day this week.')
    expect(panel.querySelector('b')).toBeNull()
    expect(within(panel).queryByText(/on pace|past the limit|Wait /)).toBeNull()
  })

  it('switches "Just track it" on from the settings, and saves the half-life in minutes', async () => {
    const plan = { mode: 'step-down' as const, ...PLAN }
    const mock = show(
      [entry(habit('aaaa0001', 'Habit A', { plan }), status('aaaa0001', 'Habit A'))],
      new MockCore().handle(updateHabit, () => habit('aaaa0001', 'Habit A')),
    )
    await openRow('Habit A')
    await userEvent.click(screen.getByRole('button', { name: 'Settings for Habit A' }))
    expect(screen.getByLabelText('Step size')).toBeTruthy()
    await userEvent.click(screen.getByLabelText('Just track it: no limit and no plan'))
    expect(screen.queryByLabelText('Step size')).toBeNull()
    await userEvent.type(screen.getByLabelText('Half-life in hours'), '5')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'quit-that.updateHabit')).toEqual([
        {
          action: 'quit-that.updateHabit',
          input: {
            habit: 'aaaa0001',
            name: 'Habit A',
            aliases: [],
            plan: { mode: 'track' },
            halfLifeMinutes: 300,
          },
        },
      ])
    })
    cleanup()
    client?.close()

    // Off again: the plan's parts come back with it; an emptied half-life clears it.
    const again = show(
      [
        entry(
          habit('aaaa0001', 'Habit A', { halfLifeMinutes: 300 }),
          status('aaaa0001', 'Habit A'),
        ),
      ],
      new MockCore().handle(updateHabit, () => habit('aaaa0001', 'Habit A')),
    )
    await openRow('Habit A')
    await userEvent.click(screen.getByRole('button', { name: 'Settings for Habit A' }))
    expect(screen.getByLabelText<HTMLInputElement>('Half-life in hours').value).toBe('5')
    await userEvent.click(screen.getByLabelText('Just track it: no limit and no plan'))
    await userEvent.clear(screen.getByLabelText('Half-life in hours'))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => {
      expect(again.calls.filter((c) => c.action === 'quit-that.updateHabit')).toEqual([
        {
          action: 'quit-that.updateHabit',
          input: {
            habit: 'aaaa0001',
            name: 'Habit A',
            aliases: [],
            plan: { mode: 'step-down', ...PLAN },
            halfLifeMinutes: null,
          },
        },
      ])
    })
  })

  it('says "In you now", halving over one half-life, and nothing without an estimate', async () => {
    // The minutes come from a clock the test fakes: Date and the interval that ticks it.
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(NOW)
    const [a, b] = twoHabits()
    if (a === undefined || b === undefined) throw new Error('two habits')
    show([
      entry({ ...a.habit, halfLifeMinutes: 300 }, { ...a.status, inYou: 180 }),
      entry({ ...b.habit, halfLifeMinutes: 300 }, { ...b.status, inYou: null }),
    ])
    fireEvent.click(await screen.findByRole('button', { name: /^Habit A: / }))
    const card = screen.getByRole('region', { name: 'Habit A' })
    expect(within(card).getByTestId('in-you-now').textContent).toBe('In you now ~180 mg (estimate)')
    act(() => {
      vi.advanceTimersByTime(300 * 60_000)
    })
    expect(within(card).getByTestId('in-you-now').textContent).toBe('In you now ~90 mg (estimate)')

    fireEvent.click(screen.getByRole('button', { name: /^Habit B: / }))
    const other = screen.getByRole('region', { name: 'Habit B' })
    expect(within(other).queryByTestId('in-you-now')).toBeNull()
  })
})
