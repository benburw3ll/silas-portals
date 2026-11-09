// Quit That's graphs: quit-that.series over an in-memory database, and the builders in series.ts,
// with synthetic habits and a fake clock.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { addHabit, log, series } from '../contract.ts'
import { addDays, hourOf } from '../server/days.ts'
import { quitThatPlugin } from '../server/index.ts'
import type { EntryRow } from '../server/pattern.ts'
import { hoursOf, seriesDays, trendOf, type DayRow } from '../server/series.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')
const DAY_MS = 86_400_000
/** `d` days after T0, `min` minutes into it. */
const at = (d: number, min = 0) => new Date(T0.getTime() + d * DAY_MS + min * 60_000)

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = T0) => fakeContext({ now, db, owner: { timeZone: 'America/New_York' } }).ctx
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    ctx: PluginContext,
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), ctx)
    return contract.output.parse(out) as z.output<C['output']>
  }
  /** Logs `had` uses and `waited` waits on day `d`, each as it happens. */
  const day = async (habit: string, d: number, had: number, waited = 0) => {
    for (let i = 0; i < had + waited; i++) {
      await call(log, { habit, kind: i < had ? 'had' : 'waited' }, make(at(d, i * 10)))
    }
  }
  return { make, call, day }
}

describe('a habit whose limit counts the amount', () => {
  it('charts and averages the day totals, so the bars and the trend are in its unit', () => {
    const rows: DayRow[] = ['2026-03-01', '2026-03-02', '2026-03-03'].map((day) => ({
      day,
      had: 1,
      waited: 0,
      limit: 5,
      total: 2.5,
    }))
    expect(seriesDays(rows, '2026-03-01', 3).map((d) => [d.had, d.total, d.avg7])).toEqual([
      [1, 2.5, null],
      [1, 2.5, null],
      [1, 2.5, 2.5],
    ])
  })
})

describe('quit-that.series', () => {
  it('gives the last 30 or 90 days, oldest first, ending today, empty before the habit was added', async () => {
    const { make, call, day } = setup()
    await call(addHabit, { name: 'Habit A', plan: { startLimit: 5 } }, make())
    for (let d = 0; d < 40; d++) await day('Habit A', d, (d % 3) + 1, d % 2)
    const now = make(at(39, 120))
    const today = '2026-04-11'

    const s30 = await call(series, { habit: 'Habit A', days: 30 }, now)
    expect(s30.days).toHaveLength(30)
    expect([s30.days[0]?.day, s30.days.at(-1)?.day]).toEqual([addDays(today, -29), today])
    expect(s30.days.every((d) => d.had !== null && d.avg7 !== null)).toBe(true)
    // Uses 1, 2, 3 in turn: day 10 (Mar 13) is 2, under a limit stepped down once to 4.
    expect(s30.days[0]).toMatchObject({ had: 2, waited: 0, limit: 4 })
    expect(s30.days.map((d) => d.day)).toEqual([...s30.days.map((d) => d.day)].sort())

    const s90 = await call(series, { habit: 'Habit A', days: 90 }, now)
    expect(s90.days).toHaveLength(90)
    expect([s90.days[0]?.day, s90.days.at(-1)?.day]).toEqual([addDays(today, -89), today])
    const before = s90.days.filter((d) => d.day < '2026-03-03')
    expect(before).toHaveLength(50)
    for (const d of before) expect([d.had, d.waited, d.avg7]).toEqual([null, null, null])
    // The day it was added: 1 use, too few days for an average; two days on, the first average.
    expect(s90.days[50]).toMatchObject({ day: '2026-03-03', had: 1, waited: 0, avg7: null })
    expect(s90.days[52]).toMatchObject({ day: '2026-03-05', had: 3, avg7: 2 })
    // Every entry is in the owner's hour: 15:00 UTC is 10 AM in New York before its Mar 8 change
    // (9 uses, 2 waits on Mar 3–7) and 11 AM after it.
    const total = (k: 'had' | 'waited') => s90.days.reduce((n, d) => n + (d[k] ?? 0), 0)
    const hours = (counts: number[]) => counts.flatMap((n, h) => (n === 0 ? [] : [[h, n]]))
    expect(hours(s90.hours.had)).toEqual([
      [10, 9],
      [11, total('had') - 9],
    ])
    expect(hours(s90.hours.waited)).toEqual([
      [10, 2],
      [11, total('waited') - 2],
    ])
  })

  it('lists the same days for two habits added on different days', async () => {
    const { make, call, day } = setup()
    await call(addHabit, { name: 'Habit A', plan: { startLimit: 4 } }, make())
    await call(addHabit, { name: 'Habit B', plan: { startLimit: 3 } }, make(at(20)))
    await day('Habit A', 25, 2)
    await day('Habit B', 25, 1)
    const now = make(at(39))
    for (const days of [30, 90] as const) {
      const [a, b] = await Promise.all(
        ['Habit A', 'Habit B'].map((habit) => call(series, { habit, days }, now)),
      )
      expect(a?.days.map((d) => d.day)).toEqual(b?.days.map((d) => d.day))
      expect(b?.days.find((d) => d.day === '2026-03-22')?.had).toBeNull()
      expect(b?.days.find((d) => d.day === '2026-03-23')?.had).toBe(0)
    }
  })
})

/** `n` day rows from 2026-01-01 with `had(i)` uses each and no limit. */
const rows = (n: number, had: (i: number) => number): DayRow[] =>
  Array.from({ length: n }, (_, i) => ({
    day: addDays('2026-01-01', i),
    had: had(i),
    waited: 0,
    limit: null,
  }))

describe('the trend to the goal', () => {
  it('falls with a falling history, and says on which day the goal comes at this rate', () => {
    // 40 down to 5 over 36 days: each 7-day average is 1 lower than the day before's.
    const days = seriesDays(
      rows(36, (i) => 40 - i),
      '2026-01-01',
      30,
    )
    expect(days.map((d) => d.avg7).slice(0, 3)).toEqual([37, 36, 35])
    const today = days.at(-1)?.day ?? ''
    expect(trendOf(days, 0)).toEqual({
      falling: true,
      perDay: -1,
      goal: 0,
      goalOn: addDays(today, 8),
    })
    expect(trendOf(days, 2).goalOn).toBe(addDays(today, 6))
    expect(trendOf(days, 9).goalOn).toBe(today)
  })

  it('is "not yet falling" when flat or rising, and has no line with under 7 averages', () => {
    const flat = trendOf(
      seriesDays(
        rows(36, () => 3),
        '2026-01-01',
        30,
      ),
      0,
    )
    expect(flat).toEqual({ falling: false, perDay: 0, goal: 0, goalOn: null })
    const rising = trendOf(
      seriesDays(
        rows(36, (i) => i),
        '2026-01-01',
        30,
      ),
      0,
    )
    expect([rising.falling, rising.goalOn]).toEqual([false, null])
    // Added 6 days ago: averages from its 3rd day only, so 5 of them.
    const young = seriesDays(
      rows(36, (i) => 40 - i),
      '2026-01-30',
      30,
    )
    expect(young.filter((d) => d.avg7 !== null)).toHaveLength(5)
    expect(trendOf(young, 0)).toEqual({ falling: false, perDay: null, goal: 0, goalOn: null })
  })
})

describe('the hour pattern', () => {
  const entry = (kind: EntryRow['kind'], iso: string, day: string): EntryRow => ({
    kind,
    at: iso,
    day,
  })

  it('puts entries in the owner’s local hour on either side of a daylight-saving change', () => {
    const zone = 'Europe/Berlin'
    // Spring (Mar 29, 2026) and autumn (Oct 25, 2026): the same UTC minute, a different local hour.
    expect(['2026-03-28T08:30:00Z', '2026-03-30T08:30:00Z'].map((t) => hourOf(t, zone))).toEqual([
      9, 10,
    ])
    expect(['2026-10-24T08:30:00Z', '2026-10-26T08:30:00Z'].map((t) => hourOf(t, zone))).toEqual([
      10, 9,
    ])
    const hours = hoursOf(
      [
        entry('had', '2026-03-28T08:30:00Z', '2026-03-28'),
        entry('had', '2026-03-30T08:30:00Z', '2026-03-30'),
        entry('waited', '2026-03-30T08:45:00Z', '2026-03-30'),
        // 00:30 on Mar 29 in Berlin: the owner's midnight hour, not the UTC evening.
        entry('had', '2026-03-28T23:30:00Z', '2026-03-29'),
        // Outside the range: not counted.
        entry('had', '2026-03-20T08:30:00Z', '2026-03-20'),
      ],
      '2026-03-28',
      '2026-03-30',
      zone,
    )
    const nonZero = (counts: number[]) =>
      Object.fromEntries(counts.flatMap((n, h) => (n === 0 ? [] : [[h, n] as const])))
    expect(nonZero(hours.had)).toEqual({ 0: 1, 9: 1, 10: 1 })
    expect(nonZero(hours.waited)).toEqual({ 10: 1 })
  })
})
