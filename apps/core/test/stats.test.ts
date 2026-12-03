// The stats module (#107): each function's known answer on a small synthetic series, `tooLittleData`
// just below each minimum and not at it, gaps, ties, lags, constant series (no division by zero,
// strength none), chance-sized results labelled none, and the plain line. Synthetic numbers only.
import { describe, expect, it } from 'vitest'
import {
  COMPARE_MIN,
  CORRELATE_MIN,
  RATE_MIN,
  ranks,
  round,
  StatsInputError,
  t95,
  TREND_MIN,
  weekday,
  type DayValue,
} from '../src/stats/basics.ts'
import { compare } from '../src/stats/compare.ts'
import { correlate } from '../src/stats/correlate.ts'
import { plainLine } from '../src/stats/line.ts'
import { rateBy, wilson, type Outcome } from '../src/stats/rate.ts'
import { summary } from '../src/stats/summary.ts'
import { trend } from '../src/stats/trend.ts'
import { addDays } from '../src/time.ts'

/** A Monday. */
const START = '2026-01-05'

/** One value a day, on consecutive days from `start`. */
const run = (values: readonly number[], start = START): DayValue[] =>
  values.map((value, i) => ({ day: addDays(start, i), value }))

/** 1, 2, …, n. */
const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1)

const outcomes = (group: string, yes: number, no: number): Outcome[] => [
  ...Array.from({ length: yes }, () => ({ group, yes: true })),
  ...Array.from({ length: no }, () => ({ group, yes: false })),
]

describe('basics', () => {
  it('rounds to 4 significant digits, whole from 1,000 up', () => {
    expect(round(7.123456)).toBe(7.123)
    expect(round(12345.6)).toBe(12346)
    expect(round(-0.00001234567)).toBe(-0.00001235)
    expect(Object.is(round(-0), 0)).toBe(true)
  })

  it('ties share the mean of their ranks', () => {
    expect(ranks([20, 10, 30, 20])).toEqual([2.5, 1, 4, 2.5])
  })

  it("counts weekdays with UTC date maths, and t95 matches Student's table", () => {
    expect([weekday('2026-01-04'), weekday(START), weekday('2026-01-10')]).toEqual([0, 1, 6])
    expect(t95(4)).toBeCloseTo(2.776, 2)
    expect(t95(8)).toBeCloseTo(2.306, 2)
    expect(t95(30)).toBeCloseTo(2.042, 2)
  })

  it('refuses two values on one day, a day that is not real and a value that is not a number', () => {
    expect(() => summary([...run([1]), ...run([2])])).toThrow(StatsInputError)
    expect(() => summary([{ day: '2026-02-30', value: 1 }])).toThrow(StatsInputError)
    expect(() => summary([{ day: START, value: Number.NaN }])).toThrow(StatsInputError)
    expect(() => summary(run([1]), { from: '2026-02-01', to: '2026-01-01' })).toThrow(
      StatsInputError,
    )
  })
})

describe('summary', () => {
  it('gives n, mean, median, min and max over a window, from rows in any order', () => {
    const series = [
      { day: '2026-01-09', value: 4 },
      { day: '2026-01-05', value: 1 },
      { day: '2026-01-07', value: 2 },
      { day: '2026-01-20', value: 100 },
    ]
    expect(summary(series, { to: '2026-01-10' })).toEqual({
      kind: 'summary',
      n: 3,
      from: '2026-01-05',
      to: '2026-01-09',
      mean: 2.333,
      median: 2,
      min: 1,
      max: 4,
      strength: 'none',
      tooLittleData: false,
    })
  })

  it('has too little data with no day, and enough with one', () => {
    expect(summary([])).toMatchObject({ n: 0, mean: null, max: null, tooLittleData: true })
    expect(summary(run([3]))).toMatchObject({ n: 1, mean: 3, tooLittleData: false })
  })
})

describe('trend', () => {
  it('a climb of 1 a day is 7 a week, up and strong', () => {
    expect(trend(run(upTo(10)))).toMatchObject({
      n: 10,
      from: START,
      to: addDays(START, 9),
      slopePerWeek: 7,
      tau: 1,
      direction: 'up',
      strength: 'strong',
      tooLittleData: false,
    })
  })

  it('one wild day keeps the Theil–Sen slope', () => {
    const values = upTo(10)
    values[5] = 1000
    expect(trend(run(values)).slopePerWeek).toBe(7)
  })

  it('gaps keep the slope per day', () => {
    const everyOtherDay = upTo(10).map((k) => ({ day: addDays(START, 2 * k), value: 2 * k }))
    expect(trend(everyOtherDay)).toMatchObject({ n: 10, slopePerWeek: 7, direction: 'up' })
  })

  it('has too little data just below its minimum, and not at it', () => {
    expect(trend(run(upTo(TREND_MIN - 1)))).toMatchObject({
      tooLittleData: true,
      slopePerWeek: null,
      tau: null,
      direction: 'flat',
      strength: 'none',
    })
    expect(trend(run(upTo(TREND_MIN)))).toMatchObject({ tooLittleData: false, strength: 'strong' })
  })

  it('a constant series is flat, with no division by zero', () => {
    expect(trend(run(new Array<number>(10).fill(5)))).toMatchObject({
      slopePerWeek: 0,
      tau: 0,
      direction: 'flat',
      strength: 'none',
    })
  })

  it('a series that rises and falls back has no trend beyond chance', () => {
    expect(trend(run([1, 3, 2, 4, 4, 2, 3, 1]))).toMatchObject({
      tau: 0,
      direction: 'flat',
      strength: 'none',
    })
  })
})

describe('compare', () => {
  const twoWindows = (later: number[]) =>
    compare([...run([1, 2, 3, 4, 5], '2026-01-01'), ...run(later, '2026-01-10')], {
      by: 'windows',
      a: { from: '2026-01-01', to: '2026-01-05' },
      b: { from: '2026-01-10', to: '2026-01-14' },
    })

  it('two windows: the differences, Cohen d and a strong label once Welch rules out chance', () => {
    expect(twoWindows([5, 6, 7, 8, 9])).toMatchObject({
      n: 10,
      a: { label: '2026-01-01 to 2026-01-05', n: 5, mean: 3, median: 3 },
      b: { label: '2026-01-10 to 2026-01-14', n: 5, mean: 7, median: 7 },
      meanDiff: -4,
      medianDiff: -4,
      effectSize: -2.53,
      direction: 'lower',
      strength: 'strong',
    })
  })

  it('a big d on 5 days a side that chance explains is none (t 2 against 2.31 at 8 df)', () => {
    expect(twoWindows([3, 4, 5, 6, 7])).toMatchObject({
      meanDiff: -2,
      effectSize: -1.265,
      direction: 'same',
      strength: 'none',
    })
  })

  it('weekdays against weekends', () => {
    const week = [6, 6.5, 5.5, 6, 6, 8, 8.5]
    expect(compare(run([...week, ...week, ...week]), { by: 'weekdays' })).toMatchObject({
      a: { label: 'weekdays', n: 15, mean: 6, median: 6 },
      b: { label: 'weekends', n: 6, mean: 8.25, median: 8.25 },
      meanDiff: -2.25,
      direction: 'lower',
      strength: 'strong',
    })
  })

  it('listed days against the rest: too little data just below the minimum, not at it', () => {
    const series = run(upTo(12))
    const listed = (k: number) => series.slice(0, k).map((r) => r.day)
    expect(
      compare(series, { by: 'days', days: listed(COMPARE_MIN - 1), label: 'days with it' }),
    ).toMatchObject({
      a: { label: 'days with it', n: COMPARE_MIN - 1, mean: null },
      b: { label: 'other days', mean: null },
      meanDiff: null,
      effectSize: null,
      strength: 'none',
      tooLittleData: true,
    })
    expect(compare(series, { by: 'days', days: listed(COMPARE_MIN) })).toMatchObject({
      a: { label: 'listed days', n: COMPARE_MIN, mean: 3 },
      tooLittleData: false,
    })
  })

  it('a constant series: no difference, no d, no division by zero', () => {
    expect(compare(run(new Array<number>(21).fill(7)), { by: 'weekdays' })).toMatchObject({
      meanDiff: 0,
      effectSize: null,
      direction: 'same',
      strength: 'none',
      tooLittleData: false,
    })
  })

  it('refuses windows that overlap', () => {
    expect(() =>
      compare(run(upTo(20)), {
        by: 'windows',
        a: { from: '2026-01-05', to: '2026-01-10' },
        b: { from: '2026-01-10', to: '2026-01-15' },
      }),
    ).toThrow(StatsInputError)
  })
})

describe('correlate', () => {
  it('a perfect monotone pair gives rho 1, and its mirror -1', () => {
    const a = run(upTo(14))
    expect(correlate(a, run(upTo(14).map((x) => x ** 3)))).toMatchObject({
      n: 14,
      lag: 0,
      rho: 1,
      direction: 'together',
      strength: 'strong',
      tooLittleData: false,
    })
    expect(correlate(a, run(upTo(14).map((x) => -x)))).toMatchObject({
      rho: -1,
      direction: 'opposite',
      strength: 'strong',
    })
  })

  it('has too little data just below its minimum, and not at it', () => {
    const below = CORRELATE_MIN - 1
    expect(correlate(run(upTo(below)), run(upTo(below)))).toMatchObject({
      n: below,
      rho: null,
      direction: 'none',
      strength: 'none',
      tooLittleData: true,
    })
    expect(correlate(run(upTo(CORRELATE_MIN)), run(upTo(CORRELATE_MIN)))).toMatchObject({
      n: CORRELATE_MIN,
      rho: 1,
      tooLittleData: false,
    })
  })

  it('a clear-sized rho that chance explains is none: halves swapped, rho -0.5077 on 14 days', () => {
    const b = [...upTo(14).slice(7), ...upTo(14).slice(0, 7)]
    expect(correlate(run(upTo(14)), run(b))).toMatchObject({
      rho: -0.5077,
      direction: 'none',
      strength: 'none',
    })
  })

  it("lag: B's day is A's day plus the lag", () => {
    const values = [5, 3, 8, 1, 9, 2, 7, 4, 6, 10, 15, 11, 13, 12, 14, 16]
    const a = run(values)
    const b = run(values, addDays(START, 1))
    expect(correlate(a, b, 1)).toMatchObject({ n: 16, lag: 1, rho: 1, from: START })
    const sameDay = correlate(a, b, 0)
    expect(sameDay.n).toBe(15)
    expect(sameDay.rho).not.toBe(1)
  })

  it('gaps: only the days both series have count', () => {
    const b = run(upTo(20)).filter((_, i) => ![3, 8, 15].includes(i))
    expect(correlate(run(upTo(20)), b)).toMatchObject({ n: 17, rho: 1 })
  })

  it('ties in ranks', () => {
    const tied = upTo(16).map((x) => Math.ceil(x / 2))
    expect(correlate(run(tied), run(tied.map((x) => x * 10)))).toMatchObject({ n: 16, rho: 1 })
  })

  it('a series that never varies has no rho and no strength', () => {
    expect(correlate(run(upTo(20)), run(new Array<number>(20).fill(4)))).toMatchObject({
      n: 20,
      rho: null,
      direction: 'none',
      strength: 'none',
      tooLittleData: false,
    })
  })

  it('refuses a lag outside 0 to 3, or not whole', () => {
    expect(() => correlate(run(upTo(20)), run(upTo(20)), 4)).toThrow(StatsInputError)
    expect(() => correlate(run(upTo(20)), run(upTo(20)), 1.5)).toThrow(StatsInputError)
  })
})

describe('rateBy', () => {
  it('Wilson for 5 of 10 is 0.2366 to 0.7634', () => {
    const { low, high } = wilson(5, 10)
    expect(low).toBeCloseTo(0.2366, 4)
    expect(high).toBeCloseTo(0.7634, 4)
  })

  it('each group: its rate, Wilson interval and difference from the rest', () => {
    const r = rateBy([...outcomes('morning', 8, 2), ...outcomes('evening', 2, 8)])
    expect(r).toMatchObject({
      kind: 'rate',
      n: 20,
      yes: 10,
      rate: 0.5,
      strength: 'strong',
      tooLittleData: false,
    })
    expect(r.groups).toEqual([
      {
        group: 'morning',
        n: 10,
        yes: 8,
        rate: 0.8,
        low: 0.4902,
        high: 0.9433,
        diffFromRest: 0.6,
        direction: 'higher',
        strength: 'strong',
        tooLittleData: false,
      },
      expect.objectContaining({ group: 'evening', rate: 0.2, direction: 'lower' }),
    ])
  })

  it('a group has too little data just below the minimum, and not at it', () => {
    const r = rateBy([...outcomes('small', 2, RATE_MIN - 3), ...outcomes('big', 5, 5)])
    expect(r.groups[0]).toMatchObject({
      n: RATE_MIN - 1,
      rate: null,
      low: null,
      diffFromRest: null,
      strength: 'none',
      tooLittleData: true,
    })
    expect(r.groups[1]).toMatchObject({ rate: 0.5, diffFromRest: null, tooLittleData: false })
    const atMin = rateBy([...outcomes('small', 2, RATE_MIN - 2), ...outcomes('big', 5, 5)])
    expect(atMin.groups[0]).toMatchObject({ rate: 0.4, tooLittleData: false })
  })

  it('equal rates, one group, every answer the same: none, no division by zero', () => {
    expect(rateBy([...outcomes('x', 3, 3), ...outcomes('y', 3, 3)])).toMatchObject({
      strength: 'none',
      groups: [{ diffFromRest: 0, direction: 'same' }, { diffFromRest: 0 }],
    })
    expect(rateBy(outcomes('only', 4, 6)).groups[0]).toMatchObject({
      diffFromRest: null,
      strength: 'none',
    })
    expect(rateBy([...outcomes('x', 6, 0), ...outcomes('y', 6, 0)])).toMatchObject({
      rate: 1,
      strength: 'none',
    })
  })
})

describe('plainLine', () => {
  it('words n, strength and direction, saying "goes with", never "causes"', () => {
    const lines = [
      plainLine(correlate(run(upTo(14)), run(upTo(14).map((x) => x ** 3))), {
        a: 'sleep',
        b: 'mood',
      }),
      plainLine(correlate(run(upTo(13)), run(upTo(13))), { a: 'sleep', b: 'mood' }),
      plainLine(trend(run(upTo(10)))),
      plainLine(
        compare([...run([1, 2, 3, 4, 5], '2026-01-01'), ...run([5, 6, 7, 8, 9], '2026-01-10')], {
          by: 'windows',
          a: { from: '2026-01-01', to: '2026-01-05' },
          b: { from: '2026-01-10', to: '2026-01-14' },
        }),
        { a: 'the score' },
      ),
      plainLine(rateBy([...outcomes('morning', 8, 2), ...outcomes('evening', 2, 8)]), {
        a: 'the acted share',
      }),
    ]
    expect(lines).toEqual([
      'Higher sleep goes with higher mood the same day: a strong link (n = 14 paired days).',
      'Too little data to link sleep and mood: 13 paired days, 14 needed.',
      'The series goes up, a strong trend (n = 10 days).',
      'The score is lower for 2026-01-01 to 2026-01-05 than for 2026-01-10 to 2026-01-14, a strong difference (n = 5 and 5 days).',
      'The acted share is higher for morning than the rest, a strong difference (n = 10 of 20).',
    ])
    for (const line of lines) expect(line).not.toMatch(/cause/i)
  })
})
