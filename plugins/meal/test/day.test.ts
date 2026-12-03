// One meal day, read and put right (#1347): meal.day for the day in progress, an ended day and a
// day nobody logged; meal.tick on a past day, with its record, the perfect days and the streak;
// meal.check with a date. Synthetic foods only.
import type { ActionImpl } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import {
  dashboard as dashboardContract,
  day as dayContract,
  recent as recentContract,
  type DayView,
} from '../contract.ts'
import { findInDay, listOfRecord } from '../server/day.ts'
import { mealPlugin } from '../server/index.ts'
import { history, perfect, training } from '../server/schema.ts'
import { recordWithTick } from '../server/week.ts'
import { seed } from './fixtures.ts'

// Wednesday 2026-03-04, 18:00 UTC; the owner is in UTC. Monday ended perfect, with a record;
// Tuesday counts as perfect and has none.
const NOW = new Date('2026-03-04T18:00:00.000Z')
const WED = '2026-03-04'

async function setup() {
  const plugin = mealPlugin()
  const db = testDb(plugin.migrations)
  await seed(db)
  const f = fakeContext({ now: NOW, db })
  const action = (name: string): ActionImpl => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return a
  }
  const run = async (name: string, input: object = {}, o?: FakeContextOptions) =>
    await action(name).run(
      action(name).contract.input.parse(input),
      o === undefined ? f.ctx : fakeContext({ now: NOW, db, ...o }).ctx,
    )
  const day = async (date?: string) =>
    dayContract.output.parse(await run('meal.day', date === undefined ? {} : { date }))
  const tick = async (date: string, id: string, done: boolean) =>
    dayContract.output.parse(await run('meal.tick', { date, id, done }))
  const dash = async () => dashboardContract.output.parse(await run('meal.dashboard'))
  const records = async (date: string) =>
    (await db.select().from(history))
      .filter((r) => r.date === date)
      .map((r) => r.record as Record<string, unknown>)
  const perfectDays = async () => (await db.select().from(perfect)).map((p) => p.date).sort()
  return { plugin, db, f, action, run, day, tick, dash, records, perfectDays }
}

const idOf = (view: DayView, text: string): string => {
  const hit = [...view.foods, ...view.pins].find((i) => i.item === text)
  if (hit === undefined) throw new Error(text)
  return hit.id
}

describe('meal.day', () => {
  it('reads the day in progress, an ended day and a day nobody logged', async () => {
    const s = await setup()
    const today = await s.day()
    expect(today).toMatchObject({
      today: WED,
      from: '2026-02-09',
      date: WED,
      day: 'Wed',
      state: 'today',
      trained: ['Push'],
      failed: false,
      extras: [],
      done: 2,
      due: 5,
    })
    expect(today.foods.map((x) => `${x.folder ?? ''}/${x.item}:${String(x.done)}`)).toEqual([
      'Meal 1/Oats (1 cup):false',
      'Meal 1/Eggs (3):false',
      'Meal 2/Chicken (6 oz):false',
      'Meal 2/Rice (1 cup):true',
      'Meal 2/Greens (optional):false',
    ])
    expect(today.pins.map((p) => `${p.item}:${String(p.done)}`)).toEqual(['Vitamin D (1 cap):true'])

    // Monday ended: its list is its record's, as the foods were that day.
    expect(await s.day('2026-03-02')).toMatchObject({
      state: 'ended',
      day: 'Mon',
      foods: [{ id: 'r0', item: 'Oats (1 cup)', folder: 'Meal 1', optional: false, done: true }],
      pins: [],
      trained: ['Push'],
    })

    // Tuesday was never logged: the plan in force that day, nothing ticked, and the pin due.
    const tue = await s.day('2026-03-03')
    expect(tue).toMatchObject({ state: 'untracked', day: 'Tue', done: 0, due: 5, trained: [] })
    expect(tue.foods.map((x) => x.id)).toEqual(['r0', 'r1', 'r2', 'r3', 'r4'])
    expect(tue.pins).toEqual([{ id: 'r6', item: 'Fish oil (2 caps)', done: false }])
    // Reading writes nothing.
    expect(await s.records('2026-03-03')).toEqual([])

    await expect(s.day('2026-03-05')).rejects.toThrow("hasn't come yet")
    await expect(s.day('2026-02-08')).rejects.toThrow('the first day the calendar holds')
  })
})

describe('meal.tick on a day already ended', () => {
  it('changes its record, the perfect days and the streak, and unticking puts them back', async () => {
    const s = await setup()
    // Wednesday ends with the eggs forgotten: not perfect, and the streak of two is gone.
    for (const item of ['oats', 'chicken']) await s.run('meal.check', { item })
    await s.run('meal.end_day')
    expect(await s.dash()).toMatchObject({ cur: 'Thu', streak: 0 })
    const wed = await s.day(WED)
    expect(wed).toMatchObject({ state: 'ended', done: 4, due: 5 })

    const eggs = idOf(wed, 'Eggs (3)')
    expect(await s.tick(WED, eggs, true)).toMatchObject({ state: 'ended', done: 5, due: 5 })
    const [record] = await s.records(WED)
    expect(record).toMatchObject({ perfect: true, doneCount: 5, dueCount: 5, missed: [] })
    expect(await s.perfectDays()).toEqual(['2026-03-02', '2026-03-03', WED])
    const after = await s.dash()
    expect(after.streak).toBe(3)
    // The week in progress keeps the same tick.
    const cell = after.foods.find((r) => r.text === 'Eggs (3)')?.cells.find((c) => c.day === 'Wed')
    expect(cell?.done).toBe(true)
    // The day in progress heard about the list, not about a tick of its own.
    expect(s.f.emitted.filter((e) => e.topic === 'meal.checked')).toHaveLength(2)

    // A fail day is never perfect, whatever is ticked.
    await s.run('meal.fail_day', { failed: true, date: WED })
    await s.tick(WED, eggs, false)
    expect(await s.tick(WED, eggs, true)).toMatchObject({ failed: true, done: 5 })
    expect((await s.records(WED))[0]).toMatchObject({ perfect: false, failed: true, doneCount: 5 })
    await s.run('meal.fail_day', { failed: false, date: WED })

    await s.tick(WED, eggs, false)
    expect((await s.records(WED))[0]).toMatchObject({
      perfect: false,
      doneCount: 4,
      missed: ['Meal 1: Eggs (3)'],
    })
    expect(await s.perfectDays()).toEqual(['2026-03-02', '2026-03-03'])
    expect((await s.dash()).streak).toBe(0)
    await expect(s.tick(WED, 'r99', true)).rejects.toThrow('No such item on Wed 2026-03-04.')
    await expect(s.tick(WED, 'nope', true)).rejects.toThrow('No such item')
  })

  it('writes the record of a day nobody logged, from the plan in force that day', async () => {
    const s = await setup()
    const TUE = '2026-03-03'
    // Its training was put right earlier, on a row of its own.
    await s.run('meal.train', { split: ['Pull'], date: TUE })
    expect(await s.db.select().from(training)).toHaveLength(1)
    // The plan changes on Wednesday: Tuesday still reads the plan it had.
    await s.run('meal.change_plan', { changes: [{ op: 'add_item', text: 'Wibble soup (1 bowl)' }] })
    const tue = await s.day(TUE)
    expect(tue.foods.map((x) => x.item)).not.toContain('Wibble soup (1 bowl)')

    const view = await s.tick(TUE, idOf(tue, 'Oats (1 cup)'), true)
    expect(view).toMatchObject({ state: 'ended', done: 1, due: 5, trained: ['Pull'] })
    const [record] = await s.records(TUE)
    expect(record).toMatchObject({
      date: TUE,
      weekday: 'Tue',
      perfect: false,
      doneCount: 1,
      dueCount: 5,
      trained: ['Pull'],
      late: true,
    })
    // Its training lives in the record now, and one tick isn't a perfect day.
    expect(await s.db.select().from(training)).toEqual([])
    expect(await s.perfectDays()).toEqual(['2026-03-02'])
    const r = recentContract.output.parse(await s.run('meal.recent'))
    expect(r.days.find((d) => d.date === TUE)).toMatchObject({
      state: 'partial',
      done: 1,
      due: 5,
      trained: ['Pull'],
    })
    // A second tick changes that record: the day has one, not two.
    await s.tick(TUE, idOf(view, 'Eggs (3)'), true)
    expect(await s.records(TUE)).toHaveLength(1)
    expect((await s.records(TUE))[0]).toMatchObject({ doneCount: 2 })
  })
})

describe('two ticks at once', () => {
  it('both land on a day nobody logged, in one record', async () => {
    const s = await setup()
    const TUE = '2026-03-03'
    const tue = await s.day(TUE)
    await Promise.all([
      s.tick(TUE, idOf(tue, 'Oats (1 cup)'), true),
      s.tick(TUE, idOf(tue, 'Eggs (3)'), true),
    ])
    expect(await s.records(TUE)).toHaveLength(1)
    expect((await s.records(TUE))[0]).toMatchObject({ doneCount: 2, dueCount: 5 })
    // A tick that fails doesn't hold up the next one.
    await expect(s.tick(TUE, 'r99', true)).rejects.toThrow('No such item')
    expect(await s.tick(TUE, idOf(tue, 'Chicken (6 oz)'), true)).toMatchObject({ done: 3 })
  })
})

describe('meal.check with a date', () => {
  it('ticks a food by words on a day already ended', async () => {
    const s = await setup()
    await s.run('meal.end_day')
    const input = { item: 'eggs', date: WED }
    expect(await s.action('meal.check').describe?.(input, s.f.ctx)).toBe(
      'Tick eggs on Wed 2026-03-04',
    )
    expect(await s.run('meal.check', input)).toEqual({
      ok: true,
      result: 'Ticked Eggs (3) for Wed 2026-03-04.',
    })
    expect(await s.run('meal.check', input)).toMatchObject({
      result: 'Eggs (3) was already ticked for Wed 2026-03-04; nothing changed.',
    })
    expect((await s.day(WED)).foods.find((x) => x.item === 'Eggs (3)')?.done).toBe(true)
    // Thursday, the day in progress, is untouched.
    expect((await s.day()).foods.find((x) => x.item === 'Eggs (3)')?.done).toBe(false)
    await expect(s.run('meal.check', { item: 'pizza', date: WED })).rejects.toThrow(
      "No item matching 'pizza' due on Wed 2026-03-04.",
    )
  })
})

describe('meal.check with a date and several foods (#1389)', () => {
  it('ticks them all on the day already ended, in its one record', async () => {
    const s = await setup()
    await s.run('meal.end_day')
    const input = { items: ['oats', 'eggs', 'pizza'], date: WED }
    expect(await s.run('meal.check', input)).toEqual({
      ok: true,
      result:
        "Ticked for Wed 2026-03-04: Oats (1 cup) ('oats'), Eggs (3) ('eggs'). Nothing due on Wed 2026-03-04 matches 'pizza'.",
    })
    const done = (await s.day(WED)).foods.filter((x) => x.done).map((x) => x.item)
    expect(done).toEqual(expect.arrayContaining(['Oats (1 cup)', 'Eggs (3)']))
    expect(await s.records(WED)).toHaveLength(1)
  })
})

describe('a record as a list', () => {
  const record = {
    perfect: false,
    dueCount: 2,
    doneCount: 1,
    missed: ['Lunch box: Frobnut rice (1 cup)'],
    failed: true,
    items: [
      { group: '', item: 'Zorbulon flakes (1 cup)', due: true, checked: true, optional: false },
      { group: 'Lunch box', item: 'Frobnut rice (1 cup)', due: true, checked: false },
      { group: 'Lunch box', item: 'Glimmer juice (optional)', due: true, checked: false },
      { group: 'Pins', item: 'Quibble caps (1)', due: false, checked: false, optional: false },
    ],
  }

  it('lists what was due, finds an item by words, and counts what isn’t optional', () => {
    const list = listOfRecord(record)
    expect(list).toMatchObject({ done: 1, due: 2, pins: [] })
    expect(list.foods.map((x) => `${x.id} ${x.folder ?? '-'} ${String(x.optional)}`)).toEqual([
      'r0 - false',
      'r1 Lunch box false',
      'r2 Lunch box true',
    ])
    expect(findInDay(list, 'rice')).toMatchObject({ id: 'r1', done: false })
    expect(findInDay(list, 'lunch box: glimmer juice (optional)')?.id).toBe('r2')
    expect(findInDay(list, 'pizza')).toBeUndefined()
  })

  it('a tick works the counts out again, keeps a fail day not perfect, and refuses what wasn’t due', () => {
    const ticked = recordWithTick(record, 1, true, '2026-03-05T09:00:00')
    expect(ticked).toMatchObject({ perfect: false, failed: true, doneCount: 2, missed: [] })
    expect(Object.keys(ticked ?? {})).toEqual(Object.keys(record))
    expect(recordWithTick({ ...record, failed: undefined }, 1, true, 'x')?.perfect).toBe(true)
    expect(recordWithTick(record, 3, true, 'x')).toBeNull()
    expect(recordWithTick(record, 9, true, 'x')).toBeNull()
  })
})
