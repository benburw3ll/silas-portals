// A habit's status and verdict, from synthetic entries (the owner's days are UTC days here).
import { describe, expect, it } from 'vitest'
import { habitStatus, type EntryRow, type HabitInput } from '../server/pattern.ts'

const HABIT: HabitInput = {
  id: 'aaaa0001',
  name: 'Habit A',
  plan: { startLimit: 5, goal: 0, stepBy: 1, stepEveryDays: 7 },
  planStart: '2026-03-01',
  benefits: [
    { afterMinutes: 30, kind: 'mental', text: 'Benefit at 30 minutes.' },
    { afterMinutes: 120, kind: 'physical', text: 'Benefit at 2 hours.' },
    { afterMinutes: 1440, kind: 'mental', text: 'Benefit at a day.' },
  ],
  createdDay: '2026-03-01',
}

const at = (iso: string, kind: EntryRow['kind'] = 'had'): EntryRow => ({
  kind,
  at: new Date(iso).toISOString(),
  day: iso.slice(0, 10),
})
/** n uses on a day, an hour apart from 08:00. */
const day = (d: string, n: number) =>
  Array.from({ length: n }, (_, i) => at(`${d}T${String(8 + i).padStart(2, '0')}:00:00Z`))

const status = (entries: EntryRow[], now: string, habit: Partial<HabitInput> = {}) =>
  habitStatus({
    habit: { ...HABIT, ...habit },
    entries: [...entries].sort((a, b) => a.at.localeCompare(b.at)),
    now: new Date(now),
    today: now.slice(0, 10),
    minuteOfDay: Number(now.slice(11, 13)) * 60 + Number(now.slice(14, 16)),
    wake: { start: 420, end: 1380 },
  })

describe('the verdict', () => {
  it('is measuring during the baseline week', () => {
    const s = status(day('2026-03-02', 3), '2026-03-03T09:00:00Z', {
      plan: { ...HABIT.plan, startLimit: null },
    })
    expect([s.verdict, s.plan.limit, s.reason]).toEqual([
      'measuring',
      null,
      "Measuring your usual amount: day 3 of 7. Your first daily limit comes from this week's average.",
    ])
    expect(s.pacing).toBeNull()
  })

  it('is excessive when one more would go over the limit', () => {
    const atLimit = status(day('2026-03-03', 5), '2026-03-03T15:00:00Z')
    expect([atLimit.verdict, atLimit.reason]).toEqual([
      'excessive',
      "You're at today's limit of 5: one more goes over.",
    ])
    const over = status(day('2026-03-03', 7), '2026-03-03T15:00:00Z')
    expect(over.reason).toBe("2 over today's limit of 5.")
    const quitting = status([], '2026-03-03T15:00:00Z', {
      plan: { ...HABIT.plan, startLimit: 0 },
    })
    expect([quitting.verdict, quitting.reason]).toEqual([
      'excessive',
      "Today's limit is 0, so one now goes over it.",
    ])
  })

  it('is cutting down when the daily average dropped from the week before', () => {
    // Week 1 (Mar 1–7): 4 a day under a limit of 5; week 2 (Mar 8–14): 2 a day under 4.
    const entries = [
      ...['01', '02', '03', '04', '05', '06', '07'].flatMap((d) => day(`2026-03-${d}`, 4)),
      ...['08', '09', '10', '11', '12', '13', '14'].flatMap((d) => day(`2026-03-${d}`, 2)),
      ...day('2026-03-15', 1),
    ]
    const s = status(entries, '2026-03-15T12:00:00Z')
    expect([s.verdict, s.plan.limit, s.avg7, s.prevAvg7]).toEqual(['cutting-down', 3, 2, 4])
    expect(s.reason).toBe(
      '1 of 3 today, and your daily average is down to 2 from 4 the week before.',
    )
  })

  it('is moderation under the limit when the average holds', () => {
    // 2 a day from Feb 25 to Mar 10: both weeks average 2.
    const entries = Array.from({ length: 14 }, (_, i) =>
      new Date(Date.UTC(2026, 1, 25 + i)).toISOString().slice(0, 10),
    ).flatMap((d) => day(d, 2))
    const s = status(entries, '2026-03-11T12:00:00Z', {
      planStart: '2026-02-20',
      createdDay: '2026-02-20',
    })
    expect(s.verdict).toBe('moderation')
    expect(s.reason).toBe("0 of 3 today, averaging 2 a day. That's the same as the week before.")
    // A rise says so (#902): 1 a day the week before, 2 a day this week.
    const rising = Array.from({ length: 14 }, (_, i) =>
      new Date(Date.UTC(2026, 1, 25 + i)).toISOString().slice(0, 10),
    ).flatMap((d, i) => day(d, i < 7 ? 1 : 2))
    const up = status(rising, '2026-03-11T12:00:00Z', {
      planStart: '2026-02-20',
      createdDay: '2026-02-20',
    })
    expect(up.reason).toBe("0 of 3 today, averaging 2 a day. That's up from 1 the week before.")
    const fresh = status([], '2026-03-02T12:00:00Z')
    expect([fresh.verdict, fresh.avg7, fresh.reason]).toEqual(['moderation', null, '0 of 5 today.'])
  })
})

describe('the numbers', () => {
  it('counts today, the waits, the last use, the usual gap and the same time yesterday', () => {
    const entries = [
      at('2026-03-02T08:00:00Z'),
      at('2026-03-02T10:00:00Z'),
      at('2026-03-02T20:00:00Z'),
      at('2026-03-03T07:00:00Z'),
      at('2026-03-03T09:30:00Z'),
      at('2026-03-03T09:45:00Z', 'waited'),
    ]
    const s = status(entries, '2026-03-03T11:00:00Z')
    expect(s).toMatchObject({
      today: '2026-03-03',
      count: 2,
      waited: 1,
      lastAt: '2026-03-03T09:30:00.000Z',
      minutesSinceLast: 90,
      sameTimeYesterday: 2,
      // Gaps of 120, 600, 660 and 150 minutes: the median is 375.
      usualGapMinutes: 375,
    })
  })

  it('ignores entries after now, and leaves averages out without 3 days of history', () => {
    const s = status([at('2026-03-03T12:00:00Z')], '2026-03-03T11:00:00Z')
    expect([s.count, s.lastAt, s.usualGapMinutes, s.avg7, s.prevAvg7]).toEqual([
      0,
      null,
      null,
      null,
      null,
    ])
  })

  it('shows the benefits earned since the last use, and the next ones', () => {
    const s = status([at('2026-03-03T08:00:00Z')], '2026-03-03T09:00:00Z')
    expect(s.benefits).toEqual({
      earned: [HABIT.benefits[0]],
      ahead: [
        { ...HABIT.benefits[1], inMinutes: 60 },
        { ...HABIT.benefits[2], inMinutes: 1380 },
      ],
    })
  })
})
