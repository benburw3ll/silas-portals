// weight.history and the dashboard, against results worked out by hand the way v0.1's hub
// (weightHistory) and widget (Refresh, DrawStats, DrawWeeks, DrawHeat) compute them.
import { describe, expect, it } from 'vitest'
import type { WeightRow } from '../server/csv.ts'
import {
  addDays,
  dashboard,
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
    expect(d.change30).toEqual({ delta: -16, from: { date: '2026-01-01', weight: 200 } })
    expect(d.sinceStart).toEqual({ delta: -16, from: { date: '2026-01-01', weight: 200 } })
    expect(d.weeks).toHaveLength(12)
    expect(d.weeks.at(-1)).toEqual({ start: '2026-04-27', avg: 184.5, n: 3 })
    expect(d.weeks[0]).toEqual({ start: weekOf('2026-02-09'), avg: null, n: 0 })
    // Today plus 4/28 back to 4/1 is a gap at 4/29, so the streak is today's 1.
    expect(d.streak).toBe(1)
    expect(d.logged).toEqual({ days: 29, of: 81 })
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
