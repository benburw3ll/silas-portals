import { describe, expect, it } from 'vitest'
import { fromLegacy, toLegacy } from '../server/plan.ts'
import { recentOf } from '../server/recent.ts'
import { renderHistory, trackerOf } from '../server/export.ts'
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
import { PLAN, ticksOf, TRACKER } from './fixtures.ts'

const plan = fromLegacy(PLAN, null)
const [vitD, fishOil] = plan.pins
const id = (text: string) => {
  const found = plan.foods.find((f) => f.text === text) ?? plan.pins.find((p) => p.name === text)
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
    const none = new Set<string>()
    expect(streak(days, none, '2026-03-02', 'Wed')).toBe(2)
    expect(streak(days, none, '2026-03-02', 'Tue')).toBe(1)
    expect(streak(days, none, '2026-03-02', 'Fri')).toBe(0)
    // A cheat meal's day is stepped over: it adds nothing and ends nothing.
    expect(streak(days, new Set(['2026-03-01', '2026-03-04']), '2026-03-02', 'Thu')).toBe(3)
  })

  it('finds the first item due today containing the words, as v0.1’s check does', () => {
    expect(findDue(plan, '2026-03-02', 'Wed', 'RICE')?.text).toBe('Rice (1 cup)')
    expect(findDue(plan, '2026-03-02', 'Wed', 'vitamin')?.text).toBe('Vitamin D (1 cap)')
    expect(findDue(plan, '2026-03-02', 'Tue', 'vitamin')).toBeUndefined()
  })

  it('prefers an item named exactly over an earlier one that contains the words', () => {
    const cakesFirst = {
      ...plan,
      foods: [{ id: 'c1', text: 'Rice cakes (2)', folder: 'Snack' }, ...plan.foods],
      folders: ['Snack', ...plan.folders],
    }
    expect(findDue(cakesFirst, '2026-03-02', 'Wed', 'rice (1 cup)')?.text).toBe('Rice (1 cup)')
    expect(findDue(cakesFirst, '2026-03-02', 'Wed', 'rice')?.text).toBe('Rice cakes (2)')
    // "Folder: text" names a food in a folder; a loose food goes by its text alone.
    expect(findDue(cakesFirst, '2026-03-02', 'Wed', 'meal 2: rice (1 cup)')?.text).toBe(
      'Rice (1 cup)',
    )
    const loose = { ...plan, foods: plan.foods.map(({ id: i, text }) => ({ id: i, text })) }
    expect(findDue(loose, '2026-03-02', 'Wed', 'meal 2: rice')).toBeUndefined()
    expect(findDue(loose, '2026-03-02', 'Wed', 'rice')?.text).toBe('Rice (1 cup)')
  })
})

describe('the plan’s ids', () => {
  it('turns v0.1’s plan into one with ids and back, loose foods under a group named ""', () => {
    expect(toLegacy(plan)).toEqual(PLAN)
    expect(new Set(plan.foods.map((f) => f.id)).size).toBe(5)
    const withLoose = fromLegacy(
      { ...PLAN, groups: [...PLAN.groups, { name: '', items: ['Water (2 l)'] }] },
      null,
    )
    expect(withLoose.folders).toEqual(['Meal 1', 'Meal 2'])
    expect(withLoose.foods.at(-1)).toMatchObject({ text: 'Water (2 l)' })
    expect(withLoose.foods.at(-1)?.folder).toBeUndefined()
    expect(toLegacy(withLoose).groups.at(-1)).toEqual({ name: '', items: ['Water (2 l)'] })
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
    const ids = (p: typeof plan) => new Map(p.foods.map((f) => [f.text, f.id]))
    expect(ids(next).get('Rice (1 cup)')).toBe(id('Rice (1 cup)'))
    expect(ids(next).get('Eggs (3)')).toBe(id('Eggs (3)'))
    expect([...ids(plan).values()]).not.toContain(ids(next).get('Toast (2)'))
    expect(next.pins.map((p) => p.id)).toEqual(plan.pins.map((p) => p.id))
  })
})

describe('the tracker and history exports', () => {
  it('writes ticks, unticked cells, times and stale ticks in v0.1’s tracker', () => {
    const rows = ticksOf(plan)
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

  it('writes history lines with CRLF', () => {
    const records = [
      { date: '2026-03-02', perfect: true },
      { date: '2026-03-03', perfect: false },
    ]
    expect(renderHistory(records)).toBe(
      '{"date":"2026-03-02","perfect":true}\r\n{"date":"2026-03-03","perfect":false}\r\n',
    )
  })
})

describe('the History tab', () => {
  it('counts every item in the share done, however many items the weeks had', () => {
    // 80 different items over one day, 60 of them ticked: more than meal.history lists.
    const items = Array.from({ length: 80 }, (_, i) => ({
      group: '',
      item: `Food ${String(i + 1)}`,
      due: true,
      checked: i < 60,
      optional: false,
    }))
    const record = { date: '2026-03-03', perfect: false, dueCount: 80, doneCount: 60, items }
    const r = recentOf({
      today: '2026-03-04',
      records: [record],
      due: [],
      ticks: new Map(),
      trained: [],
      split: [],
      failed: new Set(),
      training: new Map(),
      weighIns: null,
      whoop: null,
    })
    expect(r.donePct).toBe(75)
    expect(r.weightUnit).toBeNull()
    expect(r.days.every((d) => d.weight === null)).toBe(true)
  })

  it('gives each day its training, its misses and its weigh-in, and sums the training', () => {
    const day = (date: string, trained: string[], extra: object = {}) => ({
      date,
      perfect: false,
      dueCount: 5,
      doneCount: 3,
      missed: ['Meal 1: Eggs (3)', 'Rice (1 cup)'],
      trained,
      ...extra,
    })
    const r = recentOf({
      today: '2026-03-04',
      records: [
        day('2026-02-10', ['Push'], { perfect: true, doneCount: 5, missed: [] }),
        day('2026-02-20', ['Old day']),
        day('2026-02-27', ['Rest'], { doneCount: 0 }),
        day('2026-03-02', ['Push'], { perfect: true, doneCount: 5, missed: [] }),
        // Tuesday ended twice: its last record counts.
        day('2026-03-03', ['Pull']),
        day('2026-03-03', ['Legs']),
      ],
      due: [],
      ticks: new Map(),
      trained: ['Pull'],
      // Rest in the middle of the split still comes last.
      split: ['Push', 'Rest', 'Pull', 'Legs'],
      failed: new Set(['2026-02-27']),
      training: new Map(),
      weighIns: {
        unit: 'kg',
        byDate: new Map([
          ['2026-03-03', 81.2],
          ['2026-03-04', 81],
          ['2026-03-05', 80.8],
        ]),
      },
      whoop: null,
    })
    const on = (date: string) => r.days.find((d) => d.date === date)
    expect(on('2026-03-03')).toMatchObject({
      state: 'partial',
      trained: ['Legs'],
      missed: ['Meal 1: Eggs (3)', 'Rice (1 cup)'],
      weight: 81.2,
    })
    expect(on('2026-03-02')).toMatchObject({ state: 'perfect', missed: [], weight: null })
    expect(on('2026-03-04')).toMatchObject({
      state: 'today',
      trained: ['Pull'],
      missed: [],
      weight: 81,
    })
    expect(on('2026-02-27')).toMatchObject({ state: 'failed', trained: ['Rest'], done: 0 })
    expect(on('2026-03-05')).toMatchObject({
      state: 'future',
      trained: [],
      missed: [],
      weight: null,
    })
    expect(on('2026-03-01')).toMatchObject({ state: 'untracked', trained: [], missed: [] })
    expect(r.weightUnit).toBe('kg')
    expect(r.training).toEqual([
      { split: 'Push', days: 2, last: '2026-03-02' },
      { split: 'Pull', days: 1, last: '2026-03-04' },
      { split: 'Legs', days: 1, last: '2026-03-03' },
      { split: 'Rest', days: 1, last: '2026-02-27' },
      { split: 'Old day', days: 1, last: '2026-02-20' },
    ])
  })

  it('shows a past day’s training put right with no record, still not tracked for food and out of the stats', () => {
    const perfectDay = (date: string, trained: string[]) => ({
      date,
      perfect: true,
      dueCount: 5,
      doneCount: 5,
      missed: [],
      trained,
    })
    const base = {
      today: '2026-03-04',
      records: [perfectDay('2026-02-28', []), perfectDay('2026-03-02', ['Push'])],
      due: [],
      ticks: new Map(),
      trained: [],
      split: ['Push', 'Pull', 'Legs'],
      failed: new Set<string>(),
      weighIns: null,
      whoop: null,
    }
    const before = recentOf({ ...base, training: new Map() })
    const r = recentOf({
      ...base,
      training: new Map([
        ['2026-03-01', ['Legs']],
        ['2026-03-03', ['Pull']],
        // A day with a record shows the record's training.
        ['2026-03-02', ['Legs']],
      ]),
    })
    const on = (date: string) => r.days.find((d) => d.date === date)
    expect(on('2026-03-01')).toMatchObject({
      state: 'untracked',
      done: null,
      due: null,
      trained: ['Legs'],
    })
    expect(on('2026-03-03')).toMatchObject({ state: 'untracked', trained: ['Pull'] })
    expect(on('2026-03-02')).toMatchObject({ state: 'perfect', trained: ['Push'] })
    // A day trained is a day trained.
    expect(r.training).toEqual([
      { split: 'Push', days: 1, last: '2026-03-02' },
      { split: 'Pull', days: 1, last: '2026-03-03' },
      { split: 'Legs', days: 1, last: '2026-03-01' },
    ])
    // The 1st between two perfect days is no logged day: the stats and the best run hold.
    const stats = (x: typeof r) => [x.perfectDays, x.bestStreak, x.donePct, x.lately]
    expect(stats(r)).toEqual(stats(before))
  })
})
