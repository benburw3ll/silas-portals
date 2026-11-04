// @vitest-environment jsdom
// The Quit That widget against a mock core, with synthetic habits.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@widgetbutler/sdk/client'
import { CoreProvider } from '@widgetbutler/sdk/react'
import { MockCore } from '@widgetbutler/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  checkIn,
  dashboard,
  draftBenefits,
  freshTake,
  log,
  updateHabit,
  type Habit,
  type Status,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

/** The last use, 90 minutes before the tests start: the widget's clock is always a bit later. */
const LAST = new Date(Date.now() - 90 * 60_000).toISOString()

const HABIT: z.input<typeof Habit> = {
  id: 'aaaa0001',
  name: 'Habit A',
  aliases: ['ha'],
  plan: { startLimit: 5, goal: 0, stepBy: 1, stepEveryDays: 7 },
  planStart: '2026-03-01',
  benefits: [
    { afterMinutes: 30, kind: 'mental', text: 'Calmer.' },
    { afterMinutes: 240, kind: 'physical', text: 'Steadier.' },
  ],
  freshAi: false,
}

function status(overrides: Partial<z.input<typeof Status>> = {}): z.input<typeof Status> {
  return {
    habitId: HABIT.id,
    name: HABIT.name,
    today: '2026-03-03',
    count: 2,
    waited: 1,
    plan: {
      phase: 'stepping',
      limit: 5,
      measuringDay: null,
      nextStepOn: '2026-03-08',
      nextLimit: 4,
      held: false,
    },
    lastAt: LAST,
    minutesSinceLast: 90,
    usualGapMinutes: 125,
    sameTimeYesterday: 3,
    avg7: 3,
    prevAvg7: 4,
    verdict: 'cutting-down',
    reason: '2 of 5 today, and your daily average is down to 3 from 4 the week before.',
    benefits: { earned: [], ahead: [] },
    ...overrides,
  }
}

const board = (habit = HABIT, s = status()) => ({
  today: '2026-03-03',
  habits: [{ habit, status: s, last14: [4, 4, 3, 3, 3, 3, 3, 3, 3, 2, 3, 2, 3, 2] }],
  updatedAt: new Date().toISOString(),
})

function show(mock: MockCore) {
  client = mock.client({ plugin: 'quit-that' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

describe('the Quit That widget', () => {
  it('shows each habit: today against the limit, the plan, the last use and the verdict', async () => {
    show(new MockCore().handle(dashboard, () => board()))
    await screen.findByText('Habit A')
    expect(screen.getByText('2 today · 1 waited out')).toBeTruthy()
    expect(screen.getByText('2 of 5')).toBeTruthy()
    expect(screen.getByText('Drops to 4 on Sun, Mar 8')).toBeTruthy()
    expect(screen.getByText(/^Last: .+ \(1h 30m ago\) · usually 2h 05m apart$/)).toBeTruthy()
    expect(screen.getByText('📉 Cutting down')).toBeTruthy()
  })

  it('says what to do when nothing is tracked yet', async () => {
    show(new MockCore().handle(dashboard, () => ({ ...board(), habits: [] })))
    await screen.findByText('Nothing tracked yet')
    expect(screen.getByText(/Add something you want to quit or cut down on/)).toBeTruthy()
  })

  it('checks in, then logs the decision with the check-in’s id', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => board())
      .handle(checkIn, () => ({ ...status(), checkInId: 'ci-1', freshAi: false }))
      .handle(log, ({ kind }) => ({
        entryId: 7,
        habitId: HABIT.id,
        kind,
        at: new Date().toISOString(),
        alreadyLogged: false,
        count: 3,
        waited: 1,
        limit: 5,
        verdict: 'cutting-down' as const,
      }))
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'I want one' }))
    const panel = await screen.findByRole('region', { name: 'Check-in for Habit A' })
    await within(panel).findByText(/your daily average is down to 3/)
    expect(within(panel).getByText('✓ Already (30 min): Calmer.')).toBeTruthy()
    expect(within(panel).getByText('In 2h 30m: Steadier.')).toBeTruthy()
    await userEvent.click(within(panel).getByRole('button', { name: 'Having one' }))
    await within(panel).findByText("✅ Logged: your 3rd today. 2 left under today's limit.")
    expect(mock.calls.filter((c) => c.action === 'quit-that.log')).toEqual([
      { action: 'quit-that.log', input: { habit: HABIT.id, kind: 'had', checkInId: 'ci-1' } },
    ])
    expect(within(panel).getByRole('button', { name: '↩ Undo' })).toBeTruthy()
    expect(mock.calls.some((c) => c.action === 'quit-that.freshTake')).toBe(false)
  })

  it('asks for a fresh take on its own when the habit’s switch is on', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => board({ ...HABIT, freshAi: true }))
      .handle(checkIn, () => ({ ...status(), checkInId: 'ci-2', freshAi: true }))
      .handle(freshTake, () => ({ text: 'Hold on a little longer.', note: null }))
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'I want one' }))
    await screen.findByText('✨ Hold on a little longer.')
    expect(screen.queryByText('In 2h 30m: Steadier.')).toBeNull()
  })

  it('switches the fresh take on from the settings', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => board())
      .handle(updateHabit, () => ({ ...HABIT, freshAi: true }))
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Settings for Habit A' }))
    await userEvent.click(screen.getByRole('switch', { name: 'Fresh AI take on every check-in' }))
    expect(mock.calls.filter((c) => c.action === 'quit-that.updateHabit')).toEqual([
      { action: 'quit-that.updateHabit', input: { habit: HABIT.id, freshAi: true } },
    ])
  })

  it('adds a habit with its plan, then has its benefits drafted', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => ({ ...board(), habits: [] }))
      .handle(addHabit, ({ name }) => ({ ...HABIT, id: 'bbbb0002', name, benefits: [] }))
      .handle(draftBenefits, () => HABIT)
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Add a habit' }))
    await userEvent.type(screen.getByLabelText('Habit name'), 'Habit B')
    await userEvent.type(screen.getByLabelText('Aliases'), 'hb, b')
    await userEvent.click(screen.getByLabelText('Measure my usual amount for a week first'))
    await userEvent.clear(screen.getByLabelText('Starting daily limit'))
    await userEvent.type(screen.getByLabelText('Starting daily limit'), '6')
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    await screen.findByText('Nothing tracked yet')
    expect(mock.calls.filter((c) => c.action !== 'quit-that.dashboard')).toEqual([
      {
        action: 'quit-that.addHabit',
        input: {
          name: 'Habit B',
          aliases: ['hb', 'b'],
          plan: { startLimit: 6, goal: 0, stepBy: 1, stepEveryDays: 7 },
        },
      },
      { action: 'quit-that.draftBenefits', input: { habit: 'bbbb0002' } },
    ])
  })
})
