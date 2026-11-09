// A limit counted in amounts (#443), with synthetic presets "Small" (1) and "Large" (2.5) and
// the owner's days as UTC days.
import { describe, expect, it } from 'vitest'
import { amountOf, defaultAmount, stepOf, totalsByDay } from '../server/amount.ts'
import { pacingFor } from '../server/pacing.ts'
import { habitStatus, type EntryRow, type HabitInput } from '../server/pattern.ts'

const PRESETS = [
  { name: 'Small', amount: 1 },
  { name: 'Large', amount: 2.5 },
]

const HABIT: HabitInput = {
  id: 'aaaa0001',
  name: 'Habit A',
  plan: { startLimit: 5, goal: 0, stepBy: 1, stepEveryDays: 7 },
  planStart: '2026-03-01',
  benefits: [],
  createdDay: '2026-03-01',
  limitBy: 'amount',
  presets: PRESETS,
  amountUnit: 'units',
}

/** A use at a time, with an amount (none: logged with "Having one"). */
const use = (iso: string, amount: number | null = null): EntryRow => ({
  kind: 'had',
  at: new Date(iso).toISOString(),
  day: iso.slice(0, 10),
  amount,
})

const status = (entries: EntryRow[], habit: Partial<HabitInput> = {}) =>
  habitStatus({
    habit: { ...HABIT, ...habit },
    entries,
    now: new Date('2026-03-03T12:00:00Z'),
    today: '2026-03-03',
    minuteOfDay: 12 * 60,
    wake: { start: 420, end: 1380 },
  })

describe('what one use counts', () => {
  it('is 1 in uses mode, its amount in amount mode, or the first preset without one', () => {
    const amounts = { limitBy: 'amount' as const, presets: PRESETS }
    expect([defaultAmount(amounts), stepOf(amounts)]).toEqual([1, 1])
    expect([amountOf({ amount: 2.5 }, amounts), amountOf({ amount: null }, amounts)]).toEqual([
      2.5, 1,
    ])
    expect(amountOf({ amount: 2.5 }, { ...amounts, limitBy: 'uses' })).toBe(1)
    expect(stepOf({ limitBy: 'amount', presets: [] })).toBe(1)
    expect(stepOf({ limitBy: 'amount', presets: [...PRESETS].reverse() })).toBe(2.5)
    const totals = totalsByDay(
      [use('2026-03-03T08:00:00Z', 0.1), use('2026-03-03T09:00:00Z', 0.2)],
      amounts,
    )
    expect(totals.get('2026-03-03')).toBe(0.3)
  })
})

describe('a habit whose limit counts the amount', () => {
  it('gives the day’s total, in its unit, beside the number of uses', () => {
    const s = status([use('2026-03-03T08:00:00Z', 2.5), use('2026-03-03T09:00:00Z')])
    expect([s.count, s.total, s.limitBy, s.amountUnit, s.verdict, s.reason]).toEqual([
      2,
      3.5,
      'amount',
      'units',
      'moderation',
      '3.5 of 5 units today.',
    ])
    expect(s.pacing?.usesLeft).toBe(1)
  })

  it('is excessive when one more step would pass the limit, at it and over it', () => {
    const near = status([
      use('2026-03-03T08:00:00Z', 2.5),
      use('2026-03-03T09:00:00Z', 1),
      use('2026-03-03T10:00:00Z', 1),
    ])
    expect([near.total, near.verdict, near.reason]).toEqual([
      4.5,
      'excessive',
      "You're at 4.5 of 5 units today: one more goes over.",
    ])
    const at = status([use('2026-03-03T08:00:00Z', 2.5), use('2026-03-03T09:00:00Z', 2.5)])
    expect(at.reason).toBe("You're at today's limit of 5 units: one more goes over.")
    const over = status([
      use('2026-03-03T08:00:00Z', 2.5),
      use('2026-03-03T09:00:00Z', 2.5),
      use('2026-03-03T10:00:00Z', 2.5),
    ])
    expect([over.verdict, over.reason]).toEqual([
      'excessive',
      "2.5 units over today's limit of 5 units.",
    ])
    expect(over.pacing?.reason).toBe(
      "One more makes today 8.5 units, 3.5 units over today's limit of 5 units.",
    )
  })

  it('starts a measured plan from the average total, not the number of uses', () => {
    const week = ['20', '21', '22', '23', '24', '25', '26'].map((d) =>
      use(`2026-02-${d}T08:00:00Z`, 2.5),
    )
    const plan = { startLimit: null, goal: 0, stepBy: 1, stepEveryDays: 7 }
    const habit = { plan, planStart: '2026-02-20', createdDay: '2026-02-20' }
    expect(status(week, habit).plan.limit).toBe(3)
    expect(status(week, { ...habit, limitBy: 'uses' }).plan.limit).toBe(1)
    // Totals whose sum carries float noise (14.000000000000002) still start at 2, not 3.
    const noisy = [4.4, 0.4, 1.1, 4.4, 2, 1.4, 0.3].map((n, i) =>
      use(`2026-02-${String(20 + i)}T08:00:00Z`, n),
    )
    expect(status(noisy, habit).plan.limit).toBe(2)
  })
})

describe('pacing in amount mode', () => {
  const base = {
    phase: 'stepping' as const,
    limit: 5,
    count: 2,
    avg7: null,
    prevAvg7: null,
    usualGapMinutes: null,
    minutesSinceLast: 30,
    minuteOfDay: 9 * 60,
    wake: { start: 420, end: 1380 },
    unit: ' units',
  }

  it('spreads what is left in steps of one more', () => {
    const p = pacingFor({ ...base, total: 3, step: 1 })
    expect([p?.state, p?.usesLeft, p?.targetGapMinutes, p?.reason]).toEqual([
      'ahead',
      2,
      420,
      'Wait 6h 30m to stay on pace: 2 units left today across 14h of your day.',
    ])
    // 4 left in steps of 2 is 2 uses left.
    expect(pacingFor({ ...base, total: 1, step: 2 })?.usesLeft).toBe(2)
  })

  it('is past the limit when one more step would pass it', () => {
    expect(pacingFor({ ...base, total: 3, step: 2.5 })).toMatchObject({
      state: 'past-limit',
      usesLeft: 0,
      reason: "One more makes today 5.5 units, 0.5 units over today's limit of 5 units.",
    })
  })
})
