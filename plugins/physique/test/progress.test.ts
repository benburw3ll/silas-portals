// Body change over time in numbers (#942): the weeks, the changes and the trend line, on
// synthetic check-ins and weigh-ins only.
import { describe, expect, it } from 'vitest'
import type { ProgressReadT } from '../contract.ts'
import {
  buildWeeks,
  changesOf,
  checkinOf,
  progressOf,
  weekStart,
  type ProgressCheckin,
} from '../server/progress.ts'

/** Stored weights are lbs; the owner here weighs in kg. */
const CHECKINS: ProgressCheckin[] = [
  checkinOf(
    { date: '2026-01-05', weight: 200, photos: ['a.jpg', 'b.jpg'], scores: { Overall: 6 } },
    0,
  ),
  checkinOf({ date: '2026-01-14', weight: null, photos: ['c.jpg'], scores: null }, 1),
  checkinOf(
    {
      date: '2026-02-01',
      weight: 198,
      photos: ['d.jpg', 'e.jpg', 'f.jpg'],
      scores: { Overall: 7, Chest: 6 },
    },
    2,
  ),
  checkinOf({ date: '2026-02-02', weight: 196, photos: [], scores: null }, 3),
]

const read = (weekOf: string): ProgressReadT => ({
  weekOf,
  summary: 'Synthetic summary.',
  regions: [],
  withWeight: null,
  confidence: 'low',
  next: [],
  compared: [],
  judgedAt: `${weekOf}T05:00:00.000Z`,
  model: 'fake',
})

describe('the weeks', () => {
  it('starts weeks on Monday', () => {
    expect(weekStart('2026-02-01')).toBe('2026-01-26') // a Sunday
    expect(weekStart('2026-02-02')).toBe('2026-02-02')
  })

  it('reads the check-ins in the owner’s unit, empty weeks between included', () => {
    const weeks = buildWeeks({ checkins: CHECKINS, weighIns: null, unit: 'kg', asOf: '2026-02-08' })
    expect(weeks.map((w) => [w.weekOf, w.weight, w.weighIns, w.checkin, w.photos])).toEqual([
      ['2026-01-05', 90.7, 1, 0, 2],
      ['2026-01-12', null, 0, 1, 1],
      ['2026-01-19', null, 0, null, 0],
      ['2026-01-26', 89.8, 1, 2, 3],
      ['2026-02-02', 88.9, 1, 3, 0],
    ])
    expect(weeks.map((w) => w.scores?.Overall ?? null)).toEqual([6, null, null, 7, null])
    // Nothing after asOf counts.
    const before = buildWeeks({
      checkins: CHECKINS,
      weighIns: null,
      unit: 'kg',
      asOf: '2026-02-01',
    })
    expect(before.at(-1)?.weekOf).toBe('2026-01-26')
  })

  it("prefers the Weight portal's weigh-ins, days or weekly averages", () => {
    const weeks = buildWeeks({
      checkins: CHECKINS,
      weighIns: [
        { date: '2026-01-06', weight: 90, n: 1 },
        { date: '2026-01-07', weight: 91, n: 1 },
        { date: '2026-01-26', weight: 89, n: 5 },
      ],
      unit: 'kg',
      asOf: '2026-02-08',
    })
    expect(weeks.map((w) => [w.weight, w.weighIns])).toEqual([
      [90.5, 2],
      [null, 0],
      [null, 0],
      [89, 5],
      [88.9, 1], // No weigh-in that week: the check-in's weight.
    ])
  })
})

describe('the changes and the line', () => {
  it('measures 1 and 4 weeks and since the first, and says it in one line', () => {
    const weeks = buildWeeks({ checkins: CHECKINS, weighIns: null, unit: 'kg', asOf: '2026-02-08' })
    const changes = changesOf(weeks)
    // No 12-week change: the first week is only 4 back.
    expect(changes.map((c) => [c.weeks, c.from, c.weight, c.weightPerWeek])).toEqual([
      [1, '2026-01-26', -0.9, -0.9],
      [4, '2026-01-05', -1.8, -0.45],
      [4, '2026-01-05', -1.8, -0.45],
    ])
    // The newest week was not judged, so no score change.
    expect(changes[1]?.scores).toBeNull()

    const p = progressOf({
      checkins: CHECKINS,
      weighIns: null,
      unit: 'kg',
      asOf: '2026-02-08',
      weeks: 2,
      reads: [read('2026-01-26'), read('2026-01-05')],
      auto: true,
    })
    expect(p.line).toBe('Weight −1.8 kg over 4 weeks (−0.5/week) · Overall 6 → 7 over 3 weeks')
    expect(p.line.length).toBeLessThan(140)
    expect(p.weeks.map((w) => w.weekOf)).toEqual(['2026-02-02', '2026-01-26'])
    expect(p.read?.weekOf).toBe('2026-01-26')
    expect(p.reads.map((r) => r.weekOf)).toEqual(['2026-01-05'])
  })

  it('answers empty with no data, and a lone weight with one week', () => {
    const none = progressOf({
      checkins: [],
      weighIns: null,
      unit: 'lb',
      asOf: '2026-02-08',
      weeks: 12,
      reads: [],
      auto: false,
    })
    expect(none).toMatchObject({ weeks: [], changes: [], line: '', read: null, reads: [] })
    const one = progressOf({
      checkins: [CHECKINS[0] as ProgressCheckin],
      weighIns: null,
      unit: 'lb',
      asOf: '2026-02-08',
      weeks: 12,
      reads: [],
      auto: true,
    })
    expect(one.changes).toEqual([])
    expect(one.line).toBe('Weight 200.0 lb · Overall 6')
  })
})
