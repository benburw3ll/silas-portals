// @vitest-environment jsdom
// The Quit That widget against a mock core, with synthetic habits.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  checkIn,
  dashboard,
  draftBenefits,
  freshTake,
  history,
  log,
  updated,
  updateHabit,
  type Habit,
  type Status,
} from '../contract.ts'
import Widget from '../ui/index.tsx'
import { openRow } from './open-row.ts'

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
  wakeStart: 420,
  wakeEnd: 1380,
  amountUnit: null,
  presets: [],
  limitBy: 'uses',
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
    pacing: {
      state: 'ahead',
      onPaceInMinutes: 60,
      targetGapMinutes: 150,
      usesLeft: 3,
      wakingMinutesLeft: 450,
      reason: 'Wait 1h to stay on pace: 3 left today across 7h 30m of your day.',
    },
    limitBy: 'uses',
    amountUnit: null,
    benefits: { earned: [], ahead: [] },
    ...overrides,
    // Counting uses, the total is the count unless a test sets it.
    total: overrides.total ?? overrides.count ?? 2,
  }
}

const LAST14 = [4, 4, 3, 3, 3, 3, 3, 3, 3, 2, 3, 2, 3, 2]

const board = (habit = HABIT, s = status(), streakDays = 28) => ({
  today: '2026-03-03',
  habits: [{ habit, status: { ...s, streakDays }, last14: LAST14 }],
  updatedAt: new Date().toISOString(),
})

/** Habits B, C… after Habit A, each with an invented id. */
const more = (n: number, overrides: Partial<z.input<typeof Status>> = {}) =>
  Array.from({ length: n }, (_, i) => {
    const id = `bbbb000${String(i + 2)}`
    const name = `Habit ${String.fromCharCode(66 + i)}`
    return {
      habit: { ...HABIT, id, name, aliases: [] },
      status: { ...status({ habitId: id, name, ...overrides }), streakDays: 3 },
      last14: LAST14,
    }
  })

/** 14 days per habit, Feb 18 to Mar 3: the first use Feb 25, no limit before Mar 1, then 5; 7 on Mar 2. */
const days = (ids: string[]) => ({
  from: '2026-02-18',
  to: '2026-03-03',
  habits: ids.map((habitId) => ({
    habitId,
    name: 'Habit',
    had: 0,
    waited: 0,
    days: LAST14.map((had, i) => {
      const day =
        i < 11 ? `2026-02-${String(18 + i)}` : `2026-03-${String(i - 10).padStart(2, '0')}`
      return {
        day,
        had: i < 7 ? 0 : i === 12 ? 7 : had,
        total: i < 7 ? 0 : i === 12 ? 7 : had,
        waited: 0,
        limit: day < '2026-03-01' ? null : 5,
      }
    }),
  })),
})

function show(mock: MockCore) {
  client = mock.client({ plugin: 'quit-that' })
  const widget = (
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>
  )
  render(widget)
}

describe('the Quit That widget', () => {
  it('renders a row per habit: 14 bar slots, today’s count and its change in its tone', async () => {
    const two = board()
    two.habits.push(...more(1, { count: 6 }))
    show(
      new MockCore()
        .handle(dashboard, () => two)
        .handle(history, () => days([HABIT.id, 'bbbb0002'])),
    )
    const rows = within(await screen.findByRole('list', { name: 'Habits' }))
    expect(screen.getByText('Habit A · Habit B')).toBeTruthy()
    // The chip says what it counts, and whose (#1438).
    expect(screen.getByText('Habit A · 28 days on track')).toBeTruthy()
    const a = rows.getByRole('button', { name: 'Habit A: 2 today, 3 under; ≤ 5 a day' })
    const b = rows.getByRole('button', { name: 'Habit B: 6 today, 1 over; ≤ 5 a day' })
    expect(within(a).getByText('≤ 5 a day')).toBeTruthy()
    expect(within(a).getByText('3 under').dataset.tone).toBe('good')
    expect(within(b).getByText('1 over').dataset.tone).toBe('bad')
    expect(within(b).getByText('6')).toBeTruthy()
    for (const row of [a, b]) {
      await within(row).findByTitle('Tue, Mar 3: 2 of 5')
      const slots = [...row.querySelectorAll('[data-bar]')].map((e) => e.getAttribute('data-bar'))
      expect(slots).toHaveLength(14)
      // Days before the first entry and the plan are empty; then no limit; Mar 2 over; today info.
      expect(slots.slice(0, 7)).toEqual(Array<string>(7).fill('empty'))
      expect(slots.slice(7)).toEqual([...Array<string>(4).fill('neutral'), 'good', 'bad', 'info'])
    }
    // The last row adds a habit.
    expect(rows.getByRole('button', { name: 'Add a habit' })).toBeTruthy()
  })

  it('says "at the limit", a tick at a goal of 0, and nothing while measuring', async () => {
    const d = board()
    d.habits = [
      ...more(1, { count: 5 }),
      ...more(2, { count: 0, plan: { ...status().plan, limit: 0, phase: 'goal' } }).slice(1),
      ...more(3, {
        verdict: 'measuring',
        plan: { ...status().plan, phase: 'measuring', limit: null, measuringDay: 3 },
      }).slice(2),
    ]
    show(new MockCore().handle(dashboard, () => d))
    await screen.findByRole('button', { name: 'Habit B: 5 today, at the limit; ≤ 5 a day' })
    expect(screen.getByText('at the limit').dataset.tone).toBe('neutral')
    expect(
      screen.getByRole('button', { name: 'Habit C: 0 today, none today; ≤ 0 a day' }),
    ).toBeTruthy()
    expect(screen.getByText('✓').dataset.tone).toBe('good')
    expect(
      screen.getByRole('button', { name: 'Habit D: 2 today; Measuring, day 3 of 7' }),
    ).toBeTruthy()
    expect(screen.getByText('Measuring, day 3 of 7')).toBeTruthy()
  })

  it('sets no width wider than the 340 px frame with five habits (jsdom cannot measure overflow)', async () => {
    const d = board()
    d.habits.push(...more(4))
    show(new MockCore().handle(dashboard, () => d).handle(history, () => days([HABIT.id])))
    await screen.findByRole('button', { name: /^Habit E: / })
    // jsdom lays nothing out, so this checks the widths the widget sets instead of measuring.
    const set = [...document.querySelectorAll<HTMLElement>('[style]')].flatMap((e) =>
      [e.style.width, e.style.minWidth].filter((w) => w.endsWith('px')).map((w) => parseFloat(w)),
    )
    expect(Math.max(...set)).toBeLessThanOrEqual(340)
  })

  it('opens today’s card under a row: the verdict, the plan, "I want one" and ⚙, one at a time', async () => {
    const two = board()
    two.habits.push(...more(1))
    show(new MockCore().handle(dashboard, () => two))
    // With two habits the rows open closed (#1438).
    await screen.findByRole('list', { name: 'Habits' })
    expect(screen.queryByRole('button', { name: 'I want one' })).toBeNull()
    await openRow('Habit A')
    expect(screen.getByText('2 of 5')).toBeTruthy()
    expect(screen.getByText('Drops to 4 on Sun, Mar 8')).toBeTruthy()
    expect(screen.getByText(/^Last: .+ \(1h 30m ago\) · usually 2h 05m apart$/)).toBeTruthy()
    expect(screen.getByText('📉 Cutting down')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'I want one' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Settings for Habit A' })).toBeTruthy()
    await openRow('Habit B')
    expect(screen.getAllByRole('button', { name: 'I want one' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Settings for Habit B' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Settings for Habit A' })).toBeNull()
  })

  it('opens a lone habit’s card at first, and leads its check-in with one line, the rest under "Why" (#1438)', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => board())
      .handle(checkIn, () => ({ ...status(), checkInId: 'ci-9', freshAi: false }))
    show(mock)
    // One habit: "I want one" is on screen with no press.
    await userEvent.click(await screen.findByRole('button', { name: 'I want one' }))
    const panel = await screen.findByRole('region', { name: 'Check-in for Habit A' })
    const verdict = await within(panel).findByTestId('check-in-verdict')
    expect(verdict.textContent).toBe(
      '⏳ Wait 1h to stay on pace: 3 left today across 7h 30m of your day.',
    )
    expect(within(panel).getByRole('button', { name: 'Having one' })).toBeTruthy()
    // The verdict's numbers, the urges waited out and the benefits wait in a closed "Why".
    const why = within(panel).getByTestId<HTMLDetailsElement>('check-in-why')
    expect(why.open).toBe(false)
    for (const line of [
      /your daily average is down to 3/,
      /^Urges waited out today: 1$/,
      '✓ Already (30 min): Calmer.',
    ]) {
      expect(why.contains(within(panel).getByText(line))).toBe(true)
    }
    await userEvent.click(within(why).getByText('Why'))
    expect(why.open).toBe(true)
  })

  it('says why the first read failed, with no Loading… left (#1496)', async () => {
    show(
      new MockCore().handle(dashboard, () => {
        throw new MockActionError('example_refused', 'The habits could not be read.', 409)
      }),
    )
    const failed = await screen.findByRole('alert')
    expect(failed.textContent).toBe('The habits could not be read.')
    expect(failed.style.color).toBe('var(--wb-tone-bad)')
    expect(screen.queryByText('Loading…')).toBeNull()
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
        total: 3,
      }))
    show(mock)
    await openRow('Habit A')
    await userEvent.click(await screen.findByRole('button', { name: 'I want one' }))
    const panel = await screen.findByRole('region', { name: 'Check-in for Habit A' })
    await within(panel).findByText(/your daily average is down to 3/)
    expect(
      within(panel).getByText(
        '⏳ Wait 1h to stay on pace: 3 left today across 7h 30m of your day.',
      ),
    ).toBeTruthy()
    expect(within(panel).getByText('✓ Already (30 min): Calmer.')).toBeTruthy()
    // No presets, no preset row.
    expect(within(panel).queryByRole('group', { name: 'Having one, with a preset' })).toBeNull()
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
    await openRow('Habit A')
    await userEvent.click(await screen.findByRole('button', { name: 'I want one' }))
    await screen.findByText('✨ Hold on a little longer.')
    expect(screen.queryByText('In 2h 30m: Steadier.')).toBeNull()
  })

  it('switches the fresh take on from the settings', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => board())
      .handle(updateHabit, () => ({ ...HABIT, freshAi: true }))
    show(mock)
    await openRow('Habit A')
    await userEvent.click(await screen.findByRole('button', { name: 'Settings for Habit A' }))
    await userEvent.click(screen.getByRole('switch', { name: 'Fresh AI take on every check-in' }))
    expect(mock.calls.filter((c) => c.action === 'quit-that.updateHabit')).toEqual([
      { action: 'quit-that.updateHabit', input: { habit: HABIT.id, freshAi: true } },
    ])
  })

  it('shows the easing line in the check-in only while the habit’s switch is on', async () => {
    const easing = {
      state: 'easing' as const,
      medianGapThisWeek: 180,
      medianGapLastWeek: 120,
      avgThisWeek: 3,
      avgLastWeek: 4,
      longestGapThisWeek: 300,
      historyDays: 12,
      recovery: null,
    }
    const line =
      'Easing: your usual gap is 3h, up from 2h, and your daily average is down to 3 from 4.'
    for (const easingLine of [true, false]) {
      const mock = new MockCore()
        .handle(dashboard, () => board({ ...HABIT, easingLine }))
        .handle(checkIn, () => ({ ...status({ easing }), checkInId: 'ci-4', freshAi: false }))
        .handle(updateHabit, () => ({ ...HABIT, easingLine: !easingLine }))
      show(mock)
      await openRow('Habit A')
      await userEvent.click(await screen.findByRole('button', { name: 'I want one' }))
      const panel = await screen.findByRole('region', { name: 'Check-in for Habit A' })
      await within(panel).findByText(/to stay on pace/)
      expect(within(panel).queryByText(line) !== null).toBe(easingLine)
      cleanup()
      client?.close()
    }
    const mock = new MockCore()
      .handle(dashboard, () => board())
      .handle(updateHabit, () => ({ ...HABIT, easingLine: false }))
    show(mock)
    await openRow('Habit A')
    await userEvent.click(await screen.findByRole('button', { name: 'Settings for Habit A' }))
    await userEvent.click(screen.getByRole('switch', { name: 'Show easing in check-ins' }))
    expect(mock.calls.filter((c) => c.action === 'quit-that.updateHabit')).toEqual([
      { action: 'quit-that.updateHabit', input: { habit: HABIT.id, easingLine: false } },
    ])
  })

  it('saves the waking day from the settings, without the plan', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => board())
      .handle(updateHabit, () => ({ ...HABIT, wakeStart: 360 }))
    show(mock)
    await openRow('Habit A')
    await userEvent.click(await screen.findByRole('button', { name: 'Settings for Habit A' }))
    expect(screen.getByLabelText<HTMLInputElement>('Day ends').value).toBe('23:00')
    fireEvent.change(screen.getByLabelText('Day starts'), { target: { value: '06:00' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'quit-that.updateHabit')).toEqual([
        {
          action: 'quit-that.updateHabit',
          input: { habit: HABIT.id, wakeStart: 360 },
        },
      ])
    })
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

  it('saves only what the owner changed, though the habit changed elsewhere while Settings was open', async () => {
    let habit = HABIT
    const mock = new MockCore()
      .handle(dashboard, () => board(habit))
      .handle(updateHabit, () => habit)
    show(mock)
    await openRow('Habit A')
    await userEvent.click(await screen.findByRole('button', { name: 'Settings for Habit A' }))
    // Silas changes the plan and adds an alias, and the benefits draft lands, while the form is
    // open.
    habit = {
      ...HABIT,
      aliases: ['ha', 'hab'],
      plan: { startLimit: 4, goal: 0, stepBy: 1, stepEveryDays: 7 },
      benefits: [{ afterMinutes: 60, kind: 'physical', text: 'Lighter.' }],
    }
    act(() => {
      mock.emit(updated, { at: new Date().toISOString(), habitId: HABIT.id })
    })
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'quit-that.dashboard')).toHaveLength(2)
    })
    expect(screen.queryByText('Saving a new plan restarts it from today.')).toBeNull()
    await userEvent.type(screen.getByDisplayValue('Habit A'), ' new')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    // Neither the plan, the aliases nor the benefits go back as they were when the form opened.
    await vi.waitFor(() => {
      expect(
        mock.calls.filter(
          (c) => c.action === 'quit-that.updateHabit' || c.action === 'quit-that.setBenefits',
        ),
      ).toEqual([
        {
          action: 'quit-that.updateHabit',
          input: { habit: HABIT.id, name: 'Habit A new' },
        },
      ])
    })
  })

  it('says so when the new habit’s benefits draft fails, after the form has closed', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => ({ ...board(), habits: [] }))
      .handle(addHabit, ({ name }) => ({ ...HABIT, id: 'bbbb0002', name, benefits: [] }))
      .handle(draftBenefits, () => {
        throw new MockActionError('draft_failed', 'Claude’s answer couldn’t be used.', 503)
      })
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Add a habit' }))
    await userEvent.type(screen.getByLabelText('Habit name'), 'Habit B')
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Habit B is added, but its benefits weren’t drafted. Claude’s answer couldn’t be used. Its settings can draft them again.',
    )
    expect(screen.queryByLabelText('Habit name')).toBeNull()
  })

  it('offers a row of presets under "Having one" for a habit that has them, and logs with one', async () => {
    const presets = [
      { name: 'Zorb', amount: 1 },
      { name: 'Grand Zorb', amount: 2.5 },
    ]
    const habit = { ...HABIT, presets, limitBy: 'amount' as const, amountUnit: 'zu' }
    const s = status({ limitBy: 'amount', amountUnit: 'zu', total: 2.5, count: 1 })
    const mock = new MockCore()
      .handle(dashboard, () => board(habit, s))
      .handle(checkIn, () => ({ ...s, checkInId: 'ci-3', freshAi: false }))
      .handle(log, () => ({
        entryId: 8,
        habitId: HABIT.id,
        kind: 'had' as const,
        at: new Date().toISOString(),
        alreadyLogged: false,
        count: 2,
        waited: 1,
        limit: 5,
        verdict: 'excessive' as const,
        total: 5,
      }))
    show(mock)
    // The row names the unit, and its change is the total against the limit.
    await openRow('Habit A')
    expect(
      screen.getByRole('button', { name: 'Habit A: 2.5 today, 2.5 under; ≤ 5 zu a day' }),
    ).toBeTruthy()
    await userEvent.click(await screen.findByRole('button', { name: 'I want one' }))
    const panel = await screen.findByRole('region', { name: 'Check-in for Habit A' })
    const row = await within(panel).findByRole('group', { name: 'Having one, with a preset' })
    expect(
      within(row)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Zorb', 'Grand Zorb'])
    await userEvent.click(within(row).getByRole('button', { name: 'Grand Zorb' }))
    await within(panel).findByText('✅ Logged: your 2nd today, 5 of 5 zu today.')
    expect(mock.calls.filter((c) => c.action === 'quit-that.log')).toEqual([
      {
        action: 'quit-that.log',
        input: { habit: HABIT.id, kind: 'had', checkInId: 'ci-3', method: 'Grand Zorb' },
      },
    ])
  })

  it('saves the unit and what the limit counts from the settings, with no preset rows (#1359)', async () => {
    const mock = new MockCore().handle(dashboard, () => board()).handle(updateHabit, () => HABIT)
    show(mock)
    await openRow('Habit A')
    await userEvent.click(await screen.findByRole('button', { name: 'Settings for Habit A' }))
    await userEvent.type(screen.getByLabelText('Unit'), 'zu')
    // Presets became products, edited in their own section below Amounts.
    expect(screen.queryByRole('button', { name: '+ Preset' })).toBeNull()
    expect(screen.queryByLabelText('Preset 1 name')).toBeNull()
    await userEvent.selectOptions(screen.getByLabelText('Limit counts'), 'amount')
    expect(
      screen.getByText('Changing what the limit counts restarts the plan from today.'),
    ).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'quit-that.updateHabit')).toEqual([
        {
          action: 'quit-that.updateHabit',
          input: {
            habit: HABIT.id,
            amountUnit: 'zu',
            limitBy: 'amount',
          },
        },
      ])
    })
  })

  it('takes a plan in a small unit, above 100, and saves a habit that has one (#1358)', async () => {
    const habit = { ...HABIT, plan: { startLimit: 400, goal: 200, stepBy: 50, stepEveryDays: 7 } }
    const mock = new MockCore()
      .handle(dashboard, () => board(habit))
      .handle(updateHabit, () => habit)
    show(mock)
    await openRow('Habit A')
    await userEvent.click(await screen.findByRole('button', { name: 'Settings for Habit A' }))
    expect(screen.getByLabelText<HTMLInputElement>('Starting daily limit').value).toBe('400')
    await userEvent.clear(screen.getByLabelText('Daily goal'))
    await userEvent.type(screen.getByLabelText('Daily goal'), '250')
    expect(screen.getByLabelText<HTMLInputElement>('Daily goal').value).toBe('250')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'quit-that.updateHabit')).toEqual([
        {
          action: 'quit-that.updateHabit',
          input: {
            habit: HABIT.id,
            plan: { mode: 'step-down', startLimit: 400, goal: 250, stepBy: 50, stepEveryDays: 7 },
          },
        },
      ])
    })
  })
})
