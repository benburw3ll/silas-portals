// weight.history and the dashboard, against results worked out by hand the way v0.1's hub
// (weightHistory) and widget (Refresh, DrawStats, DrawWeeks, DrawHeat) compute them.
import { describe, expect, it } from 'vitest'
import type { WeightRow } from '../server/csv.ts'
import {
  addDays,
  average7,
  dashboard,
  goalOf,
  history,
  toLbs,
  toUnit,
  trailingAverage,
  weekOf,
} from '../server/stats.ts'

const row = (day: string, lbs: number): WeightRow => ({ day, lbs, loggedAt: '' })
/** n days from `from`, losing 0.2 lbs a day. */
const run = (from: string, n: number, start = 200) =>
  Array.from({ length: n }, (_, i) =>
    row(addDays(from, i), Math.round((start - i * 0.2) * 10) / 10),
  )

describe('weight.history', () => {
  const today = '2026-04-30'

  it('says so when nothing has been logged', () => {
    expect(history([], { today, unit: 'lb' })).toEqual({
      unit: 'lb',
      count: 0,
      message: 'No weigh-ins logged yet.',
    })
  })

  it('defaults to the 31 days up to today, with the whole log and the last one before', () => {
    const rows = [row('2026-03-01', 190), row('2026-03-30', 188), ...run('2026-04-01', 30, 187)]
    const h = history(rows, { today, unit: 'lb' })
    expect(h).toMatchObject({
      range: { from: '2026-03-31', to: '2026-04-30' },
      count: 30,
      wholeLog: {
        entries: 32,
        first: { date: '2026-03-01', weight: 190 },
        latest: { date: '2026-04-30', weight: 181.2 },
      },
      start: { date: '2026-04-01', weight: 187 },
      end: { date: '2026-04-30', weight: 181.2 },
      change: -5.8,
      min: 181.2,
      max: 187,
      avg: 184.1,
      lastBeforeRange: { date: '2026-03-30', weight: 188 },
    })
    expect(h.entries).toHaveLength(30)
    expect(h.weeklyAvg).toBeUndefined()
  })

  it('gives Monday-based weekly averages instead of entries over 90 weigh-ins', () => {
    const rows = run('2026-01-05', 100) // a Monday
    const h = history(rows, { from: '2026-01-01', to: '2026-04-30', today, unit: 'lb' })
    expect(h.entries).toBeUndefined()
    expect(h.weeklyAvg?.[0]).toEqual({ weekOf: '2026-01-05', avg: 199.4, n: 7 })
    expect(h.weeklyAvg).toHaveLength(15)
    expect(h.weeklyAvg?.at(-1)).toEqual({ weekOf: '2026-04-13', avg: 180.3, n: 2 })
  })

  it("answers in the owner's unit", () => {
    const h = history([row('2026-04-29', 176.4), row('2026-04-30', 175.3)], { today, unit: 'kg' })
    expect(h).toMatchObject({
      unit: 'kg',
      start: { weight: 80 },
      end: { weight: 79.5 },
      change: -0.5,
    })
    expect([toUnit(176.4, 'kg'), toLbs(80, 'kg'), toLbs(180.04, 'lb')]).toEqual([80, 176.4, 180])
  })
})

describe('the dashboard', () => {
  it("averages each weigh-in with those less than 7 days older, as v0.1's Refresh", () => {
    const rows = [
      row('2026-04-01', 10),
      row('2026-04-02', 20),
      row('2026-04-07', 30),
      row('2026-04-08', 40),
    ]
    expect(trailingAverage(rows)).toEqual([10, 15, 20, 30])
  })

  it('works out the changes, weeks, streak and logged days', () => {
    const today = '2026-04-30' // a Thursday
    const rows = [row('2026-01-01', 200), ...run('2026-04-01', 28, 190), row('2026-04-30', 184)]
    const d = dashboard(rows, { today, unit: 'lb', loggedAtUtc: () => null })
    expect(d.current).toEqual({ date: '2026-04-30', weight: 184 })
    expect(d.todayEntry).toEqual({ weight: 184, loggedAt: null })
    expect(d.change7).toEqual({ delta: -1.6, from: { date: '2026-04-23', weight: 185.6 } })
    // 30 days back is 3/31, and the weigh-in before it is 1/1, far more than 37 days before the
    // latest: comparing across months, so no 30-day change (#1434).
    expect(d.change30).toBeNull()
    expect(d.sinceStart).toEqual({ delta: -16, from: { date: '2026-01-01', weight: 200 } })
    expect(d.weeks).toHaveLength(12)
    expect(d.weeks.at(-1)).toEqual({ start: '2026-04-27', avg: 184.5, n: 3 })
    expect(d.weeks[0]).toEqual({ start: weekOf('2026-02-09'), avg: null, n: 0 })
    // Today plus 4/28 back to 4/1 is a gap at 4/29, so the streak is today's 1.
    expect(d.streak).toBe(1)
    expect(d.logged).toEqual({ days: 29, of: 81 })
  })

  it('averages the last 7 days, today included, and measures the goal against it', () => {
    const today = '2026-04-30'
    // 4/23 is 8 days back and stays out; 4/24, 4/28 and 4/30 are in.
    const rows = [
      row('2026-04-23', 190),
      row('2026-04-24', 186),
      row('2026-04-28', 185),
      row(today, 184),
    ]
    expect(average7(rows, today, 'lb')).toEqual({ weight: 185, n: 3 })
    expect(average7(rows, '2026-05-08', 'lb')).toBeNull()
    const at = (lbs: number, fromLbs: number | null) => goalOf({ lbs, fromLbs }, rows, today, 'lb')
    expect(goalOf(null, rows, today, 'lb')).toBeNull()
    // Down from 190: 5 to go at 180, reached at the average and once past it.
    expect(at(180, 190)).toEqual({ weight: 180, toGo: 5, reached: false, toward: 'down' })
    expect(at(185, 190)).toEqual({ weight: 185, toGo: 0, reached: true, toward: 'down' })
    expect(at(186, 190)).toEqual({ weight: 186, toGo: 0, reached: true, toward: 'down' })
    // Up from 180, the same average is still 1 short of 186.
    expect(at(186, 180)).toEqual({ weight: 186, toGo: 1, reached: false, toward: 'up' })
    // No weigh-in in the last 7 days: the latest one stands in. None at all: nothing to say.
    expect(goalOf({ lbs: 180, fromLbs: 190 }, rows, '2026-05-08', 'lb')?.toGo).toBe(4)
    expect(goalOf({ lbs: 180, fromLbs: null }, [], today, 'lb')).toEqual({
      weight: 180,
      toGo: null,
      reached: false,
      toward: null,
    })
    const d = dashboard(rows, {
      today,
      unit: 'kg',
      loggedAtUtc: () => null,
      goal: { lbs: 176.4, fromLbs: 190 },
    })
    expect(d.avg7).toEqual({ weight: 83.9, n: 3 })
    expect(d.goal).toEqual({ weight: 80, toGo: 3.9, reached: false, toward: 'down' })
    const h = history(rows, { today, unit: 'lb', goal: { lbs: 180, fromLbs: 190 } })
    expect([h.avg7, h.goal]).toEqual([
      185,
      { weight: 180, toGo: 5, reached: false, toward: 'down' },
    ])
  })

  it('has no 7- or 30-day change across a gap, only since the start (#1434)', () => {
    const at = (rows: WeightRow[]) =>
      dashboard(rows, { today: '2026-04-30', unit: 'lb', loggedAtUtc: () => null })
    const gap = at([row('2026-03-21', 190), row('2026-04-30', 186)])
    expect([gap.change7, gap.change30]).toEqual([null, null])
    expect(gap.sinceStart).toEqual({ delta: -4, from: { date: '2026-03-21', weight: 190 } })
    // A base up to 10 and 37 days back still counts.
    const near = at([row('2026-03-24', 190), row('2026-04-20', 188), row('2026-04-30', 186)])
    expect(near.change7).toEqual({ delta: -2, from: { date: '2026-04-20', weight: 188 } })
    expect(near.change30).toEqual({ delta: -4, from: { date: '2026-03-24', weight: 190 } })
  })

  it('counts the streak from yesterday until today is logged, and needs two entries', () => {
    const d = dashboard(run('2026-04-25', 5), {
      today: '2026-04-30',
      unit: 'lb',
      loggedAtUtc: () => null,
    })
    expect(d.streak).toBe(5)
    expect(d.todayEntry).toBeNull()
    const one = dashboard([row('2026-04-30', 180)], {
      today: '2026-04-30',
      unit: 'lb',
      loggedAtUtc: () => null,
    })
    expect([one.change7, one.change30, one.sinceStart]).toEqual([null, null, null])
  })
})
