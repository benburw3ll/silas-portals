import { describe, expect, it } from 'vitest'
import { fromLegacy, toLegacy } from '../server/plan.ts'
import { parseHistory, renderHistory, ticksFromLegacy, trackerOf } from '../server/legacy.ts'
import {
  addDays,
  dueOn,
  endOfDay,
  findDue,
  localSeconds,
  mondayOf,
  nextDay,
  pinDue,
  streak,
  weekdayOf,
  type Tick,
} from '../server/week.ts'
import { PLAN, TRACKER } from './fixtures.ts'

const plan = fromLegacy(PLAN, null)
const [vitD, fishOil] = plan.pins
const id = (text: string) => {
  const found =
    plan.groups.flatMap((g) => g.items).find((i) => i.text === text) ??
    plan.pins.find((p) => p.name === text)
  if (found === undefined) throw new Error(text)
  return found.id
}

describe('days', () => {
  it('finds weekdays and Mondays, across a year end', () => {
    expect(weekdayOf('2026-03-02')).toBe('Mon')
    expect(weekdayOf('2026-03-08')).toBe('Sun')
    expect(mondayOf('2026-03-08')).toBe('2026-03-02')
    expect(mondayOf('2027-01-01')).toBe('2026-12-28')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('writes local times as v0.1 does, in the owner’s zone', () => {
    expect(localSeconds(new Date('2026-03-04T12:05:09.700Z'), 'UTC')).toBe('2026-03-04T12:05:09')
    expect(localSeconds(new Date('2026-03-04T12:05:09Z'), 'Asia/Tokyo')).toBe('2026-03-04T21:05:09')
  })
})

describe('pins (v0.1’s PinsFor)', () => {
  it('are due on their days, in any case', () => {
    if (vitD === undefined) throw new Error('pin')
    expect(['Mon', 'Tue', 'Wed', 'Fri'].map((d) => pinDue(vitD, '2026-03-02', d as 'Mon'))).toEqual(
      [true, false, true, true],
    )
  })

  it('every N days from their start, across a week boundary, never before it', () => {
    if (fishOil === undefined) throw new Error('pin')
    const due = (week: string) =>
      (['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const).filter((d) =>
        pinDue(fishOil, week, d),
      )
    // From Sat 2026-02-28: Mar 3, 6, 9, 12…
    expect(due('2026-03-02')).toEqual(['Tue', 'Fri'])
    expect(due('2026-03-09')).toEqual(['Mon', 'Thu', 'Sun'])
    expect(due('2026-02-23')).toEqual(['Sat'])
    expect(due('2026-02-16')).toEqual([])
  })

  it('lists foods every day, then the pins due, as v0.1’s grid does', () => {
    expect(dueOn(plan, '2026-03-02', 'Tue').map((e) => e.text)).toEqual([
      'Oats (1 cup)',
      'Eggs (3)',
      'Chicken (6 oz)',
      'Rice (1 cup)',
      'Greens (optional)',
      'Fish oil (2 caps)',
    ])
  })
})

describe('ending a day (v0.1’s End-Day)', () => {
  const ticks = (texts: string[]): Map<string, Tick> =>
    new Map(texts.map((t) => [id(t), { done: true, checkedAt: '2026-03-04T08:00:00' }]))
  const everything = [
    'Oats (1 cup)',
    'Eggs (3)',
    'Chicken (6 oz)',
    'Rice (1 cup)',
    'Vitamin D (1 cap)',
  ]

  it('is perfect when everything due but the optional is ticked, and logs v0.1’s record', () => {
    const { perfect, record } = endOfDay({
      plan,
      week: '2026-03-02',
      cur: 'Wed',
      ticks: ticks(everything),
      trained: ['Push'],
      endedAt: '2026-03-04T21:00:00',
    })
    expect(perfect).toBe(true)
    expect(Object.keys(record)).toEqual([
      'date',
      'weekday',
      'endedAt',
      'perfect',
      'dueCount',
      'doneCount',
      'missed',
      'trained',
      'items',
    ])
    expect(record).toMatchObject({
      date: '2026-03-04',
      weekday: 'Wed',
      dueCount: 5,
      doneCount: 5,
      missed: [],
    })
    expect(record.items.find((i) => i.item === 'Greens (optional)')).toEqual({
      group: 'Meal 2',
      item: 'Greens (optional)',
      due: true,
      checked: false,
      checkedAt: null,
      optional: true,
    })
    expect(record.items.find((i) => i.item === 'Fish oil (2 caps)')).toMatchObject({ due: false })
  })

  it('isn’t perfect with a miss, and names it', () => {
    const { perfect, record } = endOfDay({
      plan,
      week: '2026-03-02',
      cur: 'Wed',
      ticks: ticks(everything.slice(1)),
      trained: [],
      endedAt: 'x',
    })
    expect(perfect).toBe(false)
    expect(record.missed).toEqual(['Meal 1: Oats (1 cup)'])
  })

  it('isn’t perfect when nothing was due', () => {
    const empty = fromLegacy({ split: [], groups: [], pins: [] }, null)
    expect(
      endOfDay({
        plan: empty,
        week: '2026-03-02',
        cur: 'Mon',
        ticks: new Map(),
        trained: [],
        endedAt: 'x',
      }).perfect,
    ).toBe(false)
  })

  it('moves to the next day, and after Sunday to Monday of the next week', () => {
    expect(nextDay('2026-03-02', 'Wed')).toEqual({ week: '2026-03-02', cur: 'Thu', rolled: false })
    expect(nextDay('2026-03-02', 'Sun')).toEqual({ week: '2026-03-09', cur: 'Mon', rolled: true })
  })

  it('counts the streak back from the day before the one in progress', () => {
    const days = new Set(['2026-03-02', '2026-03-03', '2026-02-28'])
    expect(streak(days, '2026-03-02', 'Wed')).toBe(2)
    expect(streak(days, '2026-03-02', 'Tue')).toBe(1)
    expect(streak(days, '2026-03-02', 'Fri')).toBe(0)
  })

  it('finds the first item due today containing the words, as v0.1’s check does', () => {
    expect(findDue(plan, '2026-03-02', 'Wed', 'RICE')?.text).toBe('Rice (1 cup)')
    expect(findDue(plan, '2026-03-02', 'Wed', 'vitamin')?.text).toBe('Vitamin D (1 cap)')
    expect(findDue(plan, '2026-03-02', 'Tue', 'vitamin')).toBeUndefined()
  })
})

describe('the plan’s ids', () => {
  it('turns v0.1’s plan into one with ids and back', () => {
    expect(toLegacy(plan)).toEqual(PLAN)
    expect(new Set(plan.groups.flatMap((g) => g.items.map((i) => i.id))).size).toBe(5)
  })

  it('keeps ids for kept and moved items and pins, and gives new ones to new items', () => {
    const edited = {
      ...PLAN,
      groups: [
        { name: 'Meal 1', items: ['Oats (1 cup)', 'Rice (1 cup)', 'Toast (2)'] },
        { name: 'Meal 2', items: ['Chicken (6 oz)', 'Eggs (3)'] },
      ],
    }
    const next = fromLegacy(edited, plan)
    const ids = (p: typeof plan) =>
      new Map(p.groups.flatMap((g) => g.items.map((i) => [i.text, i.id])))
    expect(ids(next).get('Rice (1 cup)')).toBe(id('Rice (1 cup)'))
    expect(ids(next).get('Eggs (3)')).toBe(id('Eggs (3)'))
    expect([...ids(plan).values()]).not.toContain(ids(next).get('Toast (2)'))
    expect(next.pins.map((p) => p.id)).toEqual(plan.pins.map((p) => p.id))
  })
})

describe('v0.1’s tracker and history', () => {
  it('turns ticks, unticked cells, times and stale ticks into rows and back', () => {
    const rows = ticksFromLegacy(plan, TRACKER)
    expect(rows).toContainEqual({ day: 'Mon', item: id('Eggs (3)'), done: false, checkedAt: null })
    expect(rows).toContainEqual({
      day: 'Tue',
      item: 'legacy:Meal 9|Gone (1)',
      done: true,
      checkedAt: '2026-03-03T09:00:00',
    })
    const back = trackerOf(
      plan,
      {
        week: TRACKER.week,
        cur: TRACKER.cur,
        split: TRACKER.split,
        trained: TRACKER.trained,
        left: 1210.5,
        top: 40,
      },
      rows,
      ['2026-03-02', '2026-03-03'],
    )
    expect(back).toEqual(TRACKER)
  })

  it('reads history lines with a byte order mark and CRLF, and writes them back', () => {
    const records = [
      { date: '2026-03-02', perfect: true },
      { date: '2026-03-03', perfect: false },
    ]
    const text = `\uFEFF${renderHistory(records)}\r\n`
    expect(parseHistory(text)).toEqual(records)
    expect(renderHistory(records)).toBe(
      '{"date":"2026-03-02","perfect":true}\r\n{"date":"2026-03-03","perfect":false}\r\n',
    )
  })
})
