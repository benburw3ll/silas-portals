import type { ActionImpl } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import {
  dashboard as dashboardContract,
  recent as recentContract,
  today as todayContract,
  type Dashboard,
} from '../contract.ts'
import type { TrackerFile } from '../server/export.ts'
import { mealPlugin } from '../server/index.ts'
import type { Plan } from '../server/plan.ts'
import {
  checks,
  failDays,
  history,
  perfect,
  planVersions,
  state,
  training,
} from '../server/schema.ts'
import { mealNumber } from '../server/telegram.ts'
import { HISTORY, PLAN, seed, TRACKER } from './fixtures.ts'

// Wednesday 2026-03-04, 18:00 UTC; the owner is in UTC.
/** A message's content as text (these are all plain strings). */
const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : JSON.stringify(content)

const NOW = new Date('2026-03-04T18:00:00.000Z')

/** An exported file, parsed back. */
const exported = (files: Map<string, Uint8Array>, name: string): unknown =>
  JSON.parse(new TextDecoder().decode(files.get(name)))
const exportedTracker = (files: Map<string, Uint8Array>) =>
  exported(files, 'meal-tracker.json') as TrackerFile

async function setup(opts: FakeContextOptions = {}) {
  const plugin = mealPlugin()
  const db = testDb(plugin.migrations)
  await seed(db)
  const make = (o: FakeContextOptions = {}) => fakeContext({ now: NOW, db, ...opts, ...o })
  const action = (name: string): ActionImpl => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return a
  }
  const run = async (name: string, input: object = {}, o: FakeContextOptions = {}) =>
    await action(name).run(action(name).contract.input.parse(input), make(o).ctx)
  const dash = async (o: FakeContextOptions = {}) =>
    dashboardContract.output.parse(await run('meal.dashboard', {}, o))
  const command = (name: string) => {
    const c = plugin.commands.find((x) => x.command === name)
    if (c === undefined) throw new Error(`no command ${name}`)
    return c
  }
  return { plugin, db, make, action, run, dash, command }
}

const row = (d: Dashboard, text: string) => {
  const found = [...d.foods, ...d.pins].find((r) => r.text === text)
  if (found === undefined) throw new Error(text)
  return found
}
const allCells = (d: Dashboard) => [...d.foods, ...d.pins].flatMap((r) => r.cells)
/** The foods as "folder/text" in list order. */
const listed = (d: Dashboard) => d.foods.map((r) => `${r.folder ?? ''}/${r.text}`)
const cell = (d: Dashboard, text: string, day: string) =>
  row(d, text).cells.find((c) => c.day === day)

describe('the dashboard', () => {
  it('shows the week, the split, the streak and each folder’s rows', async () => {
    const s = await setup()
    const d = await s.dash()
    expect(d).toMatchObject({
      week: '2026-03-02',
      cur: 'Wed',
      date: '2026-03-04',
      streak: 2,
      loggedDays: 1,
    })
    expect(d.split).toEqual([
      { name: 'Push', on: true },
      { name: 'Pull', on: false },
      { name: 'Legs', on: false },
      { name: 'Rest', on: false },
    ])
    expect(cell(d, 'Oats (1 cup)', 'Mon')).toEqual({ day: 'Mon', due: true, done: true })
    expect(cell(d, 'Vitamin D (1 cap)', 'Tue')).toEqual({ day: 'Tue', due: false, done: false })
    expect(d.folders).toEqual(['Meal 1', 'Meal 2'])
    expect(listed(d)).toEqual([
      'Meal 1/Oats (1 cup)',
      'Meal 1/Eggs (3)',
      'Meal 2/Chicken (6 oz)',
      'Meal 2/Rice (1 cup)',
      'Meal 2/Greens (optional)',
    ])
    expect(d.pins.map((r) => [r.text, r.folder])).toEqual([
      ['Vitamin D (1 cap)', null],
      ['Fish oil (2 caps)', null],
    ])
  })
})

describe('the calendar (meal.recent)', () => {
  it('gives the days their training and the Weight portal’s weigh-ins, read through core', async () => {
    const asked: unknown[] = []
    const s = await setup({
      calls: {
        'weight.history': (input) => {
          asked.push(input)
          return { unit: 'lb', count: 1, entries: [{ date: '2026-03-02', weight: 180.4 }] }
        },
      },
    })
    const r = recentContract.output.parse(await s.run('meal.recent', {}))
    // The four weeks, Monday three weeks back to the day in progress.
    expect(asked).toEqual([{ from: '2026-02-09', to: '2026-03-04' }])
    expect(r.weightUnit).toBe('lb')
    const on = (date: string) => r.days.find((d) => d.date === date)
    expect(on('2026-03-02')).toMatchObject({ state: 'perfect', trained: ['Push'], weight: 180.4 })
    expect(on('2026-03-04')).toMatchObject({ state: 'today', trained: ['Push'], weight: null })
    expect(r.training).toEqual([{ split: 'Push', days: 2, last: '2026-03-04' }])
  })

  it('gives a day the WHOOP portal’s recovery, strain and sleep in one call, and nulls where it has none', async () => {
    const asked: unknown[] = []
    const lines: string[] = []
    const log = (obj: object, msg?: string) => {
      lines.push(JSON.stringify({ obj, msg }))
    }
    const s = await setup({
      log: { debug: log, info: log, warn: log, error: log },
      calls: {
        'whoop.days': (input) => {
          asked.push(input)
          return {
            days: [
              { date: '2026-03-02', recovery: 62, strain: 11.4, sleepHours: 7.17, sleepPct: 81 },
              { date: '2026-03-03', recovery: 41, strain: null, sleepHours: null, sleepPct: null },
            ],
          }
        },
      },
    })
    const r = recentContract.output.parse(await s.run('meal.recent', {}))
    expect(asked).toEqual([{ from: '2026-02-09', to: '2026-03-04' }])
    const on = (date: string) => r.days.find((d) => d.date === date)
    expect(on('2026-03-02')).toMatchObject({
      state: 'perfect',
      recovery: 62,
      strain: 11.4,
      sleepHours: 7.17,
      sleepPct: 81,
    })
    expect(on('2026-03-03')).toMatchObject({ recovery: 41, strain: null, sleepHours: null })
    expect(on('2026-03-04')).toMatchObject({ recovery: null, strain: null, sleepPct: null })
    // No WHOOP value in any log line.
    expect(lines.join('\n')).not.toMatch(/62|11\.4|7\.17|81/)
  })

  it('still answers with Weight or WHOOP off or failing: no weights, no unit, no WHOOP numbers', async () => {
    const failing = {
      'weight.history': () => {
        throw new Error('Weight is off')
      },
      'whoop.days': () => {
        throw new Error('WHOOP is not connected')
      },
    }
    for (const opts of [{}, { calls: failing }]) {
      const s = await setup(opts)
      const r = recentContract.output.parse(await s.run('meal.recent', {}))
      expect(r.weightUnit).toBeNull()
      expect(r.days.every((d) => d.weight === null)).toBe(true)
      expect(
        r.days.every(
          (d) =>
            d.recovery === null &&
            d.strain === null &&
            d.sleepHours === null &&
            d.sleepPct === null,
        ),
      ).toBe(true)
      expect(r.days.find((d) => d.date === '2026-03-02')?.state).toBe('perfect')
    }
  })
})

describe('a past day’s training (meal.train with a date)', () => {
  const train = async (s: Awaited<ReturnType<typeof setup>>, input: object) => {
    const c = s.make()
    const a = s.action('meal.train')
    const out = await a.run(a.contract.input.parse(input), c.ctx)
    return { out, emitted: c.emitted.filter((e) => e.topic === 'meal.trained') }
  }
  const counts = async (s: Awaited<ReturnType<typeof setup>>) => {
    const h = (await s.run('meal.history', {})) as Record<string, unknown>
    return [h.days, h.perfectDays, h.streak, h.bestStreak]
  }

  it('changes an ended day’s record, keeps a day with none not tracked for food, and leaves today alone', async () => {
    const s = await setup()
    const before = await counts(s)
    // Monday has a record: its training is replaced there, its food as it was.
    const mon = await train(s, { split: ['pull', 'legs'], date: '2026-03-02' })
    expect(mon.out).toMatchObject({
      ok: true,
      result: 'Logged Pull + Legs for Mon 2026-03-02.',
      trained: ['Pull', 'Legs'],
    })
    expect(mon.emitted).toEqual([
      {
        topic: 'meal.trained',
        payload: {
          date: '2026-03-02',
          day: 'Mon',
          logged: true,
          rest: false,
          at: NOW.toISOString(),
        },
      },
    ])
    const [rec] = await s.db.select().from(history).where(eq(history.date, '2026-03-02'))
    expect(rec?.record).toMatchObject({ perfect: true, doneCount: 5, trained: ['Pull', 'Legs'] })
    // Sunday has none: kept apart, so the day still isn't tracked for food.
    await train(s, { split: ['Rest'], date: '2026-03-01' })
    const r = recentContract.output.parse(await s.run('meal.recent', {}))
    const on = (date: string) => r.days.find((d) => d.date === date)
    expect(on('2026-03-01')).toMatchObject({ state: 'untracked', done: null, trained: ['Rest'] })
    expect(on('2026-03-02')).toMatchObject({ state: 'perfect', trained: ['Pull', 'Legs'] })
    expect(on('2026-03-04')).toMatchObject({ state: 'today', trained: ['Push'] })
    expect(r.training).toContainEqual({ split: 'Rest', days: 1, last: '2026-03-01' })
    // The stats count the same days, the same perfect ones and the same streak.
    expect(await counts(s)).toEqual(before)
    // The day in progress kept its training.
    expect((await s.dash()).trained).toEqual(['Push'])
    // Clearing a day with no record takes its row away.
    await train(s, { split: [], date: '2026-03-01' })
    expect(await s.db.select().from(training)).toEqual([])
  })

  it('refuses a day to come and one more than 28 days back', async () => {
    const s = await setup()
    await expect(train(s, { split: ['Push'], date: '2026-03-05' })).rejects.toMatchObject({
      code: 'day_not_here_yet',
    })
    await expect(train(s, { split: ['Push'], date: '2026-02-03' })).rejects.toMatchObject({
      code: 'day_too_old',
    })
    // 28 days back is still in reach.
    expect((await train(s, { split: ['Push'], date: '2026-02-04' })).out).toMatchObject({
      ok: true,
    })
  })
})

describe('reading (v0.1’s meal_today and meal_plan)', () => {
  it('lists the day’s foods with their folder, and the pins due apart', async () => {
    const s = await setup()
    await s.run('meal.change_plan', { changes: [{ op: 'add_item', text: 'Water (2 l)' }] })
    const out = todayContract.output.parse(await s.run('meal.today', {}))
    expect(out).toMatchObject({ ok: true, day: 'Wed', date: '2026-03-04' })
    expect(
      out.foods.map((f) => `${f.folder ?? ''}/${f.item}:${String(f.done)}${f.optional ? '?' : ''}`),
    ).toEqual([
      'Meal 1/Oats (1 cup):false',
      'Meal 1/Eggs (3):false',
      'Meal 2/Chicken (6 oz):false',
      'Meal 2/Rice (1 cup):true',
      'Meal 2/Greens (optional):false?',
      '/Water (2 l):false',
    ])
    expect(out.pins.map((p) => `${p.item}:${String(p.done)}`)).toEqual(['Vitamin D (1 cap):true'])
  })

  it('gives the plan as a list of foods with their folders, the folders and the pins', async () => {
    const s = await setup()
    expect(await s.run('meal.plan', {})).toEqual({
      ok: true,
      plan: {
        split: PLAN.split,
        foods: [
          { text: 'Oats (1 cup)', folder: 'Meal 1', optional: false },
          { text: 'Eggs (3)', folder: 'Meal 1', optional: false },
          { text: 'Chicken (6 oz)', folder: 'Meal 2', optional: false },
          { text: 'Rice (1 cup)', folder: 'Meal 2', optional: false },
          { text: 'Greens (optional)', folder: 'Meal 2', optional: true },
        ],
        folders: ['Meal 1', 'Meal 2'],
        pins: PLAN.pins,
      },
    })
  })
})

describe('the list of foods (ADR-0043)', () => {
  /** The fixture's plan as it was stored before ADR-0043: meals with their items, same ids. */
  const oldShape = (plan: Plan) => ({
    split: plan.split,
    groups: plan.folders.map((name) => ({
      name,
      items: plan.foods.filter((f) => f.folder === name).map(({ id, text }) => ({ id, text })),
    })),
    pins: plan.pins,
  })

  it('upgrades a stored plan of meals once, keeping every id, tick and record', async () => {
    const s = await setup()
    // The seeded plan as it was stored before ADR-0043, with its own ids, as the newest row.
    const [stored] = await s.db.select().from(planVersions)
    const plan = stored?.plan as Plan
    const old = oldShape(plan)
    await s.db.insert(planVersions).values({ savedAt: '2026-03-02', source: 'pdf', plan: old })
    const ticksBefore = await s.db.select().from(checks)
    const historyBefore = await s.db.select().from(history)
    // A second home upgrading at the same moment, with its own plan and ids.
    const t = await setup()
    const [other] = await t.db.select().from(planVersions)
    const otherPlan = other?.plan as Plan
    await t.db
      .insert(planVersions)
      .values({ savedAt: '2026-03-02', source: 'pdf', plan: oldShape(otherPlan) })
    // Two reads at once write one migrate row; the other home's read writes its own.
    const [d, , e] = await Promise.all([s.dash(), s.dash(), t.dash()])
    expect(e.foods.map((r) => r.id)).toEqual(otherPlan.foods.map((f) => f.id))
    expect((await t.db.select().from(planVersions)).map((v) => v.source)).toEqual([
      'pdf',
      'pdf',
      'migrate',
    ])
    expect(d.folders).toEqual(['Meal 1', 'Meal 2'])
    expect(d.foods.map((r) => [r.id, r.folder])).toEqual(
      plan.foods.map((f) => [f.id, f.folder ?? null]),
    )
    // The ticks follow the ids: Rice is still ticked on Wednesday.
    expect(cell(d, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    expect(cell(d, 'Vitamin D (1 cap)', 'Wed')?.done).toBe(true)
    await s.dash()
    const versions = await s.db.select().from(planVersions)
    expect(versions.map((v) => v.source)).toEqual(['pdf', 'pdf', 'migrate'])
    expect(versions.at(-1)?.plan).toEqual({
      split: plan.split,
      foods: plan.foods,
      folders: ['Meal 1', 'Meal 2'],
      pins: plan.pins,
    })
    expect(await s.db.select().from(checks)).toEqual(ticksBefore)
    expect(await s.db.select().from(history)).toEqual(historyBefore)
  })

  it('refuses a stored row that is no plan, rather than save an empty one over the ticks', async () => {
    for (const plan of [
      { split: ['Push'], pins: [] },
      { split: [], foods: [], folders: [] },
      'not a plan',
    ]) {
      const s = await setup()
      await s.db.insert(planVersions).values({ savedAt: '2026-03-02', source: 'pdf', plan })
      const ticks = await s.db.select().from(checks)
      expect(ticks.length).toBeGreaterThan(0)
      await expect(s.dash()).rejects.toMatchObject({ code: 'bad_plan' })
      await expect(
        s.run('meal.change_plan', { changes: [{ op: 'add_item', text: 'Water (2 l)' }] }),
      ).rejects.toMatchObject({ code: 'bad_plan' })
      expect(await s.db.select().from(checks)).toEqual(ticks)
      expect(await s.db.select().from(planVersions)).toHaveLength(2)
      // A coach's PDF replaces it whole (it starts the ticks afresh in any case); the bad
      // version stays beneath the new one.
      const f = s.make({
        json: () => ({ split: ['Upper'], meals: [], foods: ['Water (2 l)'], pins: [] }),
      })
      const pdf = Buffer.from('%PDF-1.7 synthetic').toString('base64')
      await s.action('meal.import_pdf').run({ pdf }, f.ctx)
      expect(listed(await s.dash())).toEqual(['/Water (2 l)'])
      expect((await s.db.select().from(planVersions)).map((v) => v.plan)).toContainEqual(plan)
    }
  })

  it('makes a food optional and required again, and an optional one leaves the day’s count (#1121)', async () => {
    const s = await setup()
    // Wednesday's due items that count: Oats, Eggs, Chicken, Rice and Vitamin D; Rice and
    // Vitamin D are ticked, and Greens is optional already.
    const line = async () => await s.plugin.knows?.dailyLine('2026-03-04', s.make().ctx)
    expect(await line()).toBe('2 of 5 meal items checked off.')
    const change = async (item: string, optional: boolean) =>
      await s.run('meal.change_plan', { changes: [{ op: 'set_optional', item, optional }] })
    expect(await change('Rice', true)).toMatchObject({
      result: 'Made Rice (1 cup, optional) optional.',
    })
    const d = await s.dash()
    expect(row(d, 'Rice (1 cup, optional)')).toMatchObject({ folder: 'Meal 2', optional: true })
    // Its tick stays with it, but an optional food no longer counts toward the day.
    expect(cell(d, 'Rice (1 cup, optional)', 'Wed')).toMatchObject({ done: true })
    expect(await line()).toBe('1 of 4 meal items checked off.')
    expect(await change('Rice', true)).toMatchObject({
      result: 'Rice (1 cup, optional) is already optional.',
    })
    expect(await change('Greens', false)).toMatchObject({ result: 'Made Greens required.' })
    expect(await change('Rice', false)).toMatchObject({ result: 'Made Rice (1 cup) required.' })
    expect(row(await s.dash(), 'Rice (1 cup)').optional).toBe(false)
    expect(await line()).toBe('2 of 6 meal items checked off.')
    // An unknown food is a plain error that names only the plan's foods.
    await expect(change('Nothing like it', true)).rejects.toThrow(
      /^No food matching "Nothing like it"\. The plan has: /,
    )
    // The held call in words (#1117).
    const a = s.action('meal.change_plan')
    const input = { changes: [{ op: 'set_optional', item: 'Oats', optional: true }] }
    expect(await a.describe?.(a.contract.input.parse(input), s.make().ctx)).toBe(
      'Make Oats optional',
    )
  })

  it('says each held change in words, with every name it holds (#1117)', async () => {
    const s = await setup()
    const line = async (name: string, input: object) => {
      const a = s.action(name)
      return await a.describe?.(a.contract.input.parse(input), s.make().ctx)
    }
    // A tick names the food as the list shows it, so the line holds the words that were passed.
    expect(await line('meal.check', { item: 'eggs' })).toBe('Tick Meal 1: Eggs (3)')
    expect(await line('meal.check', { item: 'Nothing like it' })).toBe('Tick Nothing like it')
    expect(
      await line('meal.change_plan', {
        changes: [
          { op: 'add_item', text: 'Toast (2)', folder: 'Meal 1' },
          { op: 'rename_item', item: 'Rice', text: 'Quinoa (1 cup)' },
          { op: 'reschedule_pin', item: 'Fish oil', everyDays: 2 },
        ],
      }),
    ).toBe(
      'Add Toast (2) to Meal 1; Change Rice to Quinoa (1 cup); Move Fish oil to be due every 2 days',
    )
    expect(await line('meal.end_day', {})).toBe('End the meal day and log it')
    // Every write Silas may hold has a label too, the words a list names it by without a line.
    for (const a of s.plugin.actions.filter((x) => x.contract.tool && x.contract.mutates)) {
      expect(a.contract.label, a.contract.name).toMatch(/^[A-Z][a-z]/)
    }
  })

  it('names a loose food and a folder food with one text apart, and keeps them apart', async () => {
    const s = await setup()
    // A loose "Eggs (3)" beside Meal 1's: allowed, as the twin rule is per folder.
    await s.run('meal.change_plan', { changes: [{ op: 'add_item', text: 'Eggs (3)' }] })
    expect(await s.run('meal.check', { item: 'Meal 1: Eggs (3)' })).toMatchObject({
      result: 'Ticked Eggs (3) for Wed 2026-03-04.',
    })
    // The bare text names the loose one, so /check ticks it rather than Meal 1's again.
    expect(await s.run('meal.check', { item: 'Eggs (3)' })).toMatchObject({
      result: 'Ticked Eggs (3) for Wed 2026-03-04.',
    })
    const d = await s.dash()
    expect(d.foods.filter((r) => r.text === 'Eggs (3)').map((r) => r.folder)).toEqual([
      'Meal 1',
      null,
    ])
    expect(d.foods.filter((r) => r.text === 'Eggs (3)').every((r) => cell(d, r.text, 'Wed'))).toBe(
      true,
    )
    // A part of the text still fits both.
    await expect(
      s.run('meal.change_plan', {
        changes: [{ op: 'rename_item', item: 'eggs', text: 'Eggs (4)' }],
      }),
    ).rejects.toMatchObject({ code: 'ambiguous' })
    // The bare text names the loose one, "Meal 1: Eggs (3)" the folder's; each can be removed.
    expect(
      await s.run('meal.change_plan', { changes: [{ op: 'remove_item', item: 'Eggs (3)' }] }),
    ).toEqual({ ok: true, result: 'Removed Eggs (3) from the list.' })
    expect(
      await s.run('meal.change_plan', {
        changes: [{ op: 'remove_item', item: 'Meal 1: Eggs (3)' }],
      }),
    ).toEqual({ ok: true, result: 'Removed Eggs (3) from Meal 1.' })
    // Removing a folder whose food would twin a loose one is refused; the list keeps one name.
    await s.run('meal.change_plan', { changes: [{ op: 'add_item', text: 'Oats (1 cup)' }] })
    await expect(
      s.run('meal.change_plan', { changes: [{ op: 'remove_folder', folder: 'Meal 1' }] }),
    ).rejects.toMatchObject({ code: 'exists', message: 'The list already has "Oats (1 cup)".' })
    // A folder keeps its name in any case; the pins' heading is no folder's, in any case.
    expect(
      await s.run('meal.change_plan', {
        changes: [{ op: 'rename_folder', folder: 'Meal 1', text: 'MEAL 1' }],
      }),
    ).toEqual({ ok: true, result: 'Renamed the folder Meal 1 to MEAL 1.' })
    for (const folder of ['Pins', 'pins']) {
      await expect(
        s.run('meal.change_plan', { changes: [{ op: 'add_folder', folder }] }),
      ).rejects.toMatchObject({ code: 'exists' })
    }
  })

  it('meal.change_plan makes, renames and removes folders, and moves foods in and out', async () => {
    const s = await setup()
    const oats = row(await s.dash(), 'Oats (1 cup)').id
    expect(
      await s.run('meal.change_plan', {
        changes: [
          { op: 'add_item', text: 'Water (2 l)' },
          { op: 'add_folder', folder: 'Snack' },
          { op: 'move_item', item: 'oats' },
          { op: 'move_item', item: 'eggs', folder: 'snack' },
          { op: 'rename_folder', folder: 'Snack', text: 'Snacks' },
          { op: 'add_group', group: 'Later' },
          { op: 'remove_group', group: 'Meal 2' },
          { op: 'add_item', group: 'Later', text: 'Yogurt (1 cup)' },
        ],
      }),
    ).toEqual({
      ok: true,
      result:
        'Added Water (2 l) to the list; added the folder Snack; moved Oats (1 cup) out of its folder; moved Eggs (3) to Snack; renamed the folder Snack to Snacks; added the folder Later; removed the folder Meal 2; its 3 foods stay on the list; added Yogurt (1 cup) to Later.',
    })
    const d = await s.dash()
    expect(d.folders).toEqual(['Meal 1', 'Snacks', 'Later'])
    expect(listed(d)).toEqual([
      '/Oats (1 cup)',
      '/Chicken (6 oz)',
      '/Rice (1 cup)',
      '/Greens (optional)',
      '/Water (2 l)',
      'Snacks/Eggs (3)',
      'Later/Yogurt (1 cup)',
    ])
    // Out of its folder, Oats kept its id and its Monday tick; Rice kept its own when its folder
    // (Meal 2) was removed.
    expect(row(d, 'Oats (1 cup)').id).toBe(oats)
    expect(cell(d, 'Oats (1 cup)', 'Mon')?.done).toBe(true)
    expect(cell(d, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    // A folder op with no folder says it needs one, by its new name.
    await expect(
      s.run('meal.change_plan', { changes: [{ op: 'remove_group' }] }),
    ).rejects.toMatchObject({ code: 'invalid_change', message: 'remove_group needs folder.' })
    // Moved out and back: "Folder: text" names a folder food; a twin among the loose ones is refused.
    await expect(
      s.run('meal.change_plan', { changes: [{ op: 'add_item', text: 'rice (1 CUP)' }] }),
    ).rejects.toMatchObject({ code: 'exists', message: 'The list already has "rice (1 CUP)".' })
    await expect(
      s.run('meal.change_plan', {
        changes: [
          { op: 'add_item', folder: 'Later', text: 'Eggs (3)' },
          { op: 'remove_item', item: 'eggs' },
        ],
      }),
    ).rejects.toMatchObject({
      code: 'ambiguous',
      message:
        'Change 2 (remove_item): "eggs" fits more than one food: Snacks: Eggs (3); Later: Eggs (3). Name one exactly. Nothing was saved.',
    })
    expect(
      await s.run('meal.change_plan', {
        changes: [{ op: 'remove_item', item: 'Snacks: Eggs (3)' }],
      }),
    ).toEqual({ ok: true, result: 'Removed Eggs (3) from Snacks.' })
  })

  it('meal.change_plan removes a food by its id: that one only, and none once it is gone', async () => {
    const s = await setup()
    // A loose "Rice", a part of Meal 2's "Rice (1 cup)".
    await s.run('meal.change_plan', { changes: [{ op: 'add_item', text: 'Rice' }] })
    const rice = row(await s.dash(), 'Rice').id
    const remove = { changes: [{ op: 'remove_item', id: rice }] }
    expect(await s.run('meal.change_plan', remove)).toEqual({
      ok: true,
      result: 'Removed Rice from the list.',
    })
    // A stale view removing it again matches nothing, where the words "Rice" would now fit
    // "Rice (1 cup)" by a part.
    await expect(s.run('meal.change_plan', remove)).rejects.toMatchObject({ code: 'no_match' })
    const d = await s.dash()
    expect(listed(d)).toContain('Meal 2/Rice (1 cup)')
    expect(cell(d, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
  })

  it('meal.check and /check tick a loose food and a folder food by a part of the text', async () => {
    const s = await setup()
    await s.run('meal.change_plan', {
      changes: [
        { op: 'add_item', text: 'Water (2 l)' },
        { op: 'add_item', folder: 'Meal 1', text: 'Toast (2)' },
      ],
    })
    expect(await s.run('meal.check', { item: 'water' })).toMatchObject({
      result: 'Ticked Water (2 l) for Wed 2026-03-04.',
    })
    expect((await s.command('check').run('Meal 1: toast', s.make().ctx)).text).toBe(
      '✅ Ticked Toast (2) for Wed 2026-03-04.',
    )
    const d = await s.dash()
    expect(cell(d, 'Water (2 l)', 'Wed')?.done).toBe(true)
    expect(cell(d, 'Toast (2)', 'Wed')?.done).toBe(true)
  })

  it('meal.move takes a food out of its folder with to: null, and into one; its ticks stay', async () => {
    const s = await setup()
    const rice = row(await s.dash(), 'Rice (1 cup)').id
    let d = (await s.run('meal.move', { id: rice, to: null })) as Dashboard
    expect(listed(d)).toEqual([
      'Meal 1/Oats (1 cup)',
      'Meal 1/Eggs (3)',
      'Meal 2/Chicken (6 oz)',
      '/Rice (1 cup)',
      'Meal 2/Greens (optional)',
    ])
    expect(cell(d, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    d = (await s.run('meal.move', { id: rice, to: 'Meal 1' })) as Dashboard
    expect(listed(d).slice(0, 3)).toEqual([
      'Meal 1/Oats (1 cup)',
      'Meal 1/Eggs (3)',
      'Meal 1/Rice (1 cup)',
    ])
    expect(cell(d, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    await expect(s.run('meal.move', { id: rice, to: 'Meal 9' })).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('meal.history keys a loose food by its text, and a day ended with one missed names it so', async () => {
    const s = await setup()
    await s.run('meal.change_plan', { changes: [{ op: 'move_item', item: 'oats' }] })
    for (const item of ['eggs', 'chicken']) await s.run('meal.check', { item })
    await s.run('meal.end_day', {})
    const out = (await s.run('meal.history', {})) as {
      items: { item: string; done: number; due: number }[]
      missedMost: { item: string; missed: number }[]
    }
    expect(out.items.map((i) => i.item)).toEqual(
      expect.arrayContaining(['Oats (1 cup)', 'Meal 1: Eggs (3)', 'Meal 2: Chicken (6 oz)']),
    )
    expect(out.missedMost).toEqual([{ item: 'Oats (1 cup)', missed: 1 }])
    const r = recentContract.output.parse(await s.run('meal.recent', {}))
    expect(r.lately[0]?.missed).toEqual(['Oats (1 cup)'])
  })

  it('exports a group per folder and a "" group for the loose foods, with Day||text keys', async () => {
    const s = await setup()
    await s.run('meal.change_plan', { changes: [{ op: 'move_item', item: 'oats' }] })
    const f = s.make({ files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(f.job)
    expect(exported(f.files, 'meal-plan.json')).toEqual({
      split: PLAN.split,
      groups: [
        { name: 'Meal 1', items: ['Eggs (3)'] },
        { name: 'Meal 2', items: ['Chicken (6 oz)', 'Rice (1 cup)', 'Greens (optional)'] },
        { name: '', items: ['Oats (1 cup)'] },
      ],
      pins: PLAN.pins,
    })
    const tracker = exportedTracker(f.files)
    expect(tracker.checks['Mon||Oats (1 cup)']).toBe(true)
    expect(tracker.times['Mon||Oats (1 cup)']).toBe('2026-03-02T07:30:00')
    expect(tracker.checks['Mon|Meal 1|Eggs (3)']).toBe(false)
  })

  it('/meal prints a folder’s name as a heading, loose foods with none, Pins last', async () => {
    const s = await setup()
    await s.run('meal.change_plan', {
      changes: [
        { op: 'move_item', item: 'oats' },
        { op: 'add_item', text: 'Water (2 l)' },
      ],
    })
    expect((await s.command('meal').run('', s.make().ctx)).text.split('\n')).toEqual([
      '**Meals — Wed** (2026-03-04) · 2/6 checked',
      '⬜ Oats (1 cup)',
      '**Meal 1**',
      '⬜ Eggs (3)',
      '**Meal 2**',
      '⬜ Chicken (6 oz)',
      '✅ Rice (1 cup)',
      '⬜ Greens (optional)',
      '⬜ Water (2 l)',
      '**Pins**',
      '✅ Vitamin D (1 cap)',
    ])
  })

  it('/meal’s header counts what the daily line counts, leaving the optional food out (#1190)', async () => {
    const s = await setup()
    const header = async () =>
      (await s.command('meal').run('', s.make().ctx)).text.split('\n')[0] ?? ''
    const daily = async () => await s.plugin.knows?.dailyLine('2026-03-04', s.make().ctx)
    // Greens (optional) is due and unticked: listed, but in neither count.
    expect(await header()).toBe('**Meals — Wed** (2026-03-04) · 2/5 checked')
    expect(await daily()).toBe('2 of 5 meal items checked off.')
    for (const item of ['oats', 'eggs', 'chicken']) await s.run('meal.check', { item })
    // Every required food and the due pin ticked: the day reads complete, as the daily line does.
    expect(await header()).toBe('**Meals — Wed** (2026-03-04) · 5/5 checked')
    expect(await daily()).toBe('5 of 5 meal items checked off.')
  })

  it('a folder may be named Supplements; the pins stay apart under Pins', async () => {
    const s = await setup()
    expect(
      await s.run('meal.change_plan', {
        changes: [
          { op: 'add_folder', folder: 'Supplements' },
          { op: 'move_item', item: 'oats', folder: 'Supplements' },
          { op: 'move_item', item: 'rice', folder: 'Supplements' },
        ],
      }),
    ).toEqual({
      ok: true,
      result:
        'Added the folder Supplements; moved Oats (1 cup) to Supplements; moved Rice (1 cup) to Supplements.',
    })
    expect((await s.command('meal').run('', s.make().ctx)).text.split('\n')).toEqual([
      '**Meals — Wed** (2026-03-04) · 2/5 checked',
      '**Meal 1**',
      '⬜ Eggs (3)',
      '**Meal 2**',
      '⬜ Chicken (6 oz)',
      '⬜ Greens (optional)',
      '**Supplements**',
      '⬜ Oats (1 cup)',
      '✅ Rice (1 cup)',
      '**Pins**',
      '✅ Vitamin D (1 cap)',
    ])
  })
})

describe('writing', () => {
  it('ticks the first item due today that contains the words, as v0.1’s check', async () => {
    const s = await setup()
    expect(await s.run('meal.check', { item: 'chick' })).toEqual({
      ok: true,
      result: 'Ticked Chicken (6 oz) for Wed 2026-03-04.',
    })
    expect(cell(await s.dash(), 'Chicken (6 oz)', 'Wed')?.done).toBe(true)
    // Ticking it again says so, with the day, so nobody mistakes an old tick for today's.
    expect(await s.run('meal.check', { item: 'chick' })).toEqual({
      ok: true,
      result: 'Chicken (6 oz) was already ticked for Wed 2026-03-04; nothing changed.',
    })
    await expect(s.run('meal.check', { item: 'fish oil' })).rejects.toMatchObject({
      message: "No item matching 'fish oil' due on Wed.",
    })
  })

  it('ticks several foods in one call, and names what it could not tick (#1389)', async () => {
    const s = await setup()
    const f = s.make()
    const a = s.action('meal.check')
    const run = async (input: object) => await a.run(a.contract.input.parse(input), f.ctx)
    const ticked = () => f.emitted.filter((e) => e.topic === 'meal.checked')
    expect(await run({ items: ['oats', 'eggs', 'chick'] })).toEqual({
      ok: true,
      result:
        "Ticked for Wed 2026-03-04: Oats (1 cup) ('oats'), Eggs (3) ('eggs'), Chicken (6 oz) ('chick').",
    })
    expect(ticked()).toHaveLength(3)
    const d = await s.dash()
    for (const text of ['Oats (1 cup)', 'Eggs (3)', 'Chicken (6 oz)'])
      expect(cell(d, text, 'Wed')?.done).toBe(true)

    // One of three matches nothing, one more than one food: the rest still goes.
    await s.run('meal.change_plan', {
      changes: [
        { op: 'add_item', text: 'Toast (2)' },
        { op: 'add_item', text: 'Toast with jam' },
        { op: 'add_item', text: 'Water (2 l)' },
      ],
    })
    expect(await run({ items: ['water', 'pizza', 'toast', 'eggs'] })).toEqual({
      ok: true,
      result:
        "Ticked for Wed 2026-03-04: Water (2 l) ('water'). Already ticked for Wed 2026-03-04: Eggs (3). " +
        "Nothing due on Wed 2026-03-04 matches 'pizza'. " +
        "'toast' matches more than one food, so none was ticked: Toast (2), Toast with jam.",
    })
    expect(ticked()).toHaveLength(4)
    await expect(run({ items: ['pizza'] })).rejects.toMatchObject({ code: 'no_match' })
    expect(a.contract.input.safeParse({}).success).toBe(false)
    expect(await a.describe?.({ items: ['eggs', 'water', 'toast'] }, f.ctx)).toBe(
      'Tick Meal 1: Eggs (3), Water (2 l), toast',
    )
  })

  it('toggles any cell of the week from the widget, keeping unticked cells as v0.1', async () => {
    const s = await setup()
    const eggs = row(await s.dash(), 'Eggs (3)').id
    expect(
      cell(
        (await s.run('meal.toggle', { day: 'Fri', id: eggs, done: true })) as Dashboard,
        'Eggs (3)',
        'Fri',
      )?.done,
    ).toBe(true)
    await s.run('meal.toggle', { day: 'Fri', id: eggs, done: false })
    const f = s.make({ files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(f.job)
    const tracker = exportedTracker(f.files)
    expect(tracker.checks['Fri|Meal 1|Eggs (3)']).toBe(false)
    expect(tracker.times['Fri|Meal 1|Eggs (3)']).toBeUndefined()
  })

  it('ends the day: perfect only with everything due but the optional, logged, streak kept', async () => {
    const s = await setup()
    const f = s.make()
    const run = async (name: string, input: object = {}) =>
      await s.action(name).run(s.action(name).contract.input.parse(input), f.ctx)
    // Oats twice: ticking a ticked item again sends no second meal.checked.
    for (const item of ['oats', 'eggs', 'chicken', 'oats']) await run('meal.check', { item })
    expect(await run('meal.end_day', {})).toEqual({
      ok: true,
      result: 'Ended Wed: a perfect day, 3 in a row. Now on Thu.',
    })
    const named = f.emitted.filter((e) => e.topic !== 'meal.updated')
    const at = NOW.toISOString()
    expect(named).toEqual([
      ...['oats', 'eggs', 'chicken'].map(() => ({
        topic: 'meal.checked',
        payload: {
          itemId: expect.any(String) as unknown,
          day: 'Wed',
          done: true,
          pinned: false,
          at,
        },
      })),
      {
        topic: 'meal.dayEnded',
        payload: { date: '2026-03-04', day: 'Wed', perfect: true, streak: 3, at },
      },
    ])
    const d = await s.dash()
    expect(d).toMatchObject({ cur: 'Thu', streak: 3, loggedDays: 2 })
    expect(d.split.find((x) => x.name === 'Push')?.on).toBe(true)
    expect(await s.run('meal.end_day', {})).toMatchObject({
      result: 'Ended Thu: 0 of 4 foods. Now on Fri.',
    })
  })

  it('takes back End day while the calendar is still on that day, its ticks intact (#1435)', async () => {
    const s = await setup()
    for (const item of ['oats', 'eggs', 'chicken']) await s.run('meal.check', { item })
    const before = await s.dash()
    const wed = (d: Dashboard) => allCells(d).filter((c) => c.day === 'Wed' && c.done).length
    const endedWed = async () =>
      (await s.db.select().from(history)).filter((h) => h.date === '2026-03-04')
    expect(await s.run('meal.end_day')).toMatchObject({
      result: 'Ended Wed: a perfect day, 3 in a row. Now on Thu.',
    })
    expect(await endedWed()).toHaveLength(1)
    expect(await s.run('meal.undo_end_day')).toEqual({
      ok: true,
      result: '↩ Undone. Wed is back in progress.',
    })
    // Its log entry and its perfect day are gone; Wed is in progress again with its ticks.
    const after = await s.dash()
    expect(await endedWed()).toEqual([])
    expect((await s.db.select().from(perfect)).map((p) => p.date)).not.toContain('2026-03-04')
    expect(after).toMatchObject({ cur: 'Wed', streak: before.streak })
    expect(wed(after)).toBe(wed(before))

    // /endday undo does the same, and a second one has nothing to take back.
    const ctx = s.make().ctx
    await s.command('endday').run('', ctx)
    expect((await s.command('endday').run('undo', ctx)).text).toBe(
      '↩ Undone. Wed is back in progress.',
    )
    expect((await s.command('endday').run('undo', ctx)).text).toBe(
      'Nothing to undo: no day was ended today.',
    )
    // Once the calendar is on the next day, the catch-up owns it: nothing to take back.
    await s.command('endday').run('', ctx)
    const thu = { now: new Date('2026-03-05T18:00:00.000Z') }
    expect(await s.run('meal.undo_end_day', {}, thu)).toMatchObject({
      result: 'Nothing to undo: no day was ended today.',
    })
    expect(await endedWed()).toHaveLength(1)
  })

  it('takes back a Sunday’s End day over the new week, putting its ticks back (#1435)', async () => {
    const s = await setup()
    const sun = { now: new Date('2026-03-08T18:00:00.000Z') }
    for (const item of ['oats', 'eggs']) await s.run('meal.check', { item }, sun)
    const before = await s.dash(sun)
    expect(before).toMatchObject({ week: '2026-03-02', cur: 'Sun' })
    const done = (d: Dashboard) => allCells(d).filter((c) => c.day === 'Sun' && c.done).length
    expect(done(before)).toBeGreaterThan(0)
    await s.run('meal.end_day', {}, sun)
    expect(await s.dash(sun)).toMatchObject({ week: '2026-03-09', cur: 'Mon' })
    await s.run('meal.undo_end_day', {}, sun)
    const after = await s.dash(sun)
    expect(after).toMatchObject({ week: '2026-03-02', cur: 'Sun' })
    expect(done(after)).toBe(done(before))
  })

  it('follows the calendar: logs the day left behind, skips untracked days, shows them in History', async () => {
    const s = await setup()
    // Friday morning, nobody pressed End day on Wednesday (which has ticks) or Thursday.
    const later = { now: new Date('2026-03-06T10:00:00.000Z') }
    const d = await s.dash(later)
    expect(d).toMatchObject({ week: '2026-03-02', cur: 'Fri', date: '2026-03-06', loggedDays: 2 })
    const logged = await s.db.select().from(history)
    expect(logged.map((r) => [r.date, (r.record as { auto?: boolean }).auto])).toEqual([
      ['2026-03-02', undefined],
      ['2026-03-04', true],
    ])
    const r = recentContract.output.parse(await s.run('meal.recent', {}, later))
    const at = (date: string) => r.days.find((x) => x.date === date)?.state
    expect([at('2026-03-02'), at('2026-03-03'), at('2026-03-04'), at('2026-03-05')]).toEqual([
      'perfect',
      'untracked',
      'partial',
      'untracked',
    ])
    expect([at('2026-03-06'), at('2026-03-07')]).toEqual(['today', 'future'])
    expect(r.lately.map((x) => x.date)).toEqual(['2026-03-04', '2026-03-02'])
  })

  it('counts a fail day: never perfect, logged, counted over 7 days, taken back', async () => {
    const s = await setup()
    const f = s.make()
    const run = async (name: string, input: object = {}) =>
      await s.action(name).run(s.action(name).contract.input.parse(input), f.ctx)
    // Everything due ticked: without the fail day, Wednesday would be perfect.
    for (const item of ['oats', 'eggs', 'chicken']) await run('meal.check', { item })
    const line = await s.action('meal.fail_day').describe?.({ failed: true }, f.ctx)
    expect(line).toBe('Count Wed 2026-03-04 as a fail day')
    expect(await run('meal.fail_day', { failed: true })).toEqual({
      ok: true,
      result: 'Counted Wed 2026-03-04 as a fail day. 1 fail day in the last 7 days.',
      date: '2026-03-04',
      failed: true,
      failDays: 1,
    })
    // Again: nothing changes and nothing more is sent.
    expect(await run('meal.fail_day', { failed: true })).toMatchObject({
      result:
        'Wed 2026-03-04 is already a fail day; nothing changed. 1 fail day in the last 7 days.',
    })
    const at = NOW.toISOString()
    expect(f.emitted.filter((e) => e.topic === 'meal.dayFailed')).toEqual([
      { topic: 'meal.dayFailed', payload: { date: '2026-03-04', day: 'Wed', failed: true, at } },
    ])
    expect(await s.dash()).toMatchObject({ failed: true, failDays: 1 })
    expect(todayContract.output.parse(await run('meal.today')).failed).toBe(true)
    expect(await s.plugin.knows?.dailyLine('2026-03-04', f.ctx)).toBe(
      '5 of 5 meal items checked off. A fail day.',
    )

    expect(await run('meal.end_day')).toMatchObject({
      result: 'Ended Wed: 5 of 5 foods. Now on Thu.',
    })
    const [, ended] = await s.db.select().from(history)
    expect(ended?.record).toMatchObject({ date: '2026-03-04', perfect: false, failed: true })

    // Thursday, marked with nothing ticked: the morning's turn still logs it, as a fail day.
    await run('meal.fail_day', { failed: true })
    const sat = { now: new Date('2026-03-07T10:00:00.000Z') }
    const logged = await s.db.select().from(history)
    expect(logged.map((r) => r.date)).toEqual(['2026-03-02', '2026-03-04'])
    const counted = await s.run('meal.fail_days', {}, sat)
    expect(counted).toEqual({
      ok: true,
      today: '2026-03-07',
      failedToday: false,
      days: 7,
      count: 2,
      dates: ['2026-03-05', '2026-03-04'],
      total: 2,
    })
    expect((await s.db.select().from(history)).map((r) => r.date)).toEqual([
      '2026-03-02',
      '2026-03-04',
      '2026-03-05',
    ])
    const r = recentContract.output.parse(await s.run('meal.recent', {}, sat))
    const state = (date: string) => r.days.find((x) => x.date === date)?.state
    expect([state('2026-03-04'), state('2026-03-05'), state('2026-03-06')]).toEqual([
      'failed',
      'failed',
      'untracked',
    ])
    // Taken back on the day in progress.
    await s.run('meal.fail_day', { failed: true }, sat)
    expect(await s.run('meal.fail_day', { failed: false }, sat)).toMatchObject({
      result: 'Sat 2026-03-07 is no longer a fail day. 2 fail days in the last 7 days.',
      failed: false,
    })
    expect(await s.dash(sat)).toMatchObject({ failed: false, failDays: 2 })
    // Out of the window once a week has passed; the total keeps them.
    expect(
      await s.run('meal.fail_days', {}, { now: new Date('2026-03-12T10:00:00.000Z') }),
    ).toMatchObject({ count: 0, dates: [], total: 2 })
  })

  it('counts a past day as a fail day: its record, the streak and History change', async () => {
    const s = await setup()
    const f = s.make()
    const run = async (name: string, input: object = {}) =>
      await s.action(name).run(s.action(name).contract.input.parse(input), f.ctx)
    const monday = { date: '2026-03-02' }
    expect(await s.dash()).toMatchObject({ streak: 2, failDays: 0 })
    expect(await s.action('meal.fail_day').describe?.({ failed: true, ...monday }, f.ctx)).toBe(
      'Count Mon 2026-03-02 as a fail day',
    )
    // Monday ended perfect, two days before Wednesday, the day in progress.
    expect(await run('meal.fail_day', { failed: true, ...monday })).toEqual({
      ok: true,
      result: 'Counted Mon 2026-03-02 as a fail day. 1 fail day in the last 7 days.',
      date: '2026-03-02',
      failed: true,
      failDays: 1,
    })
    const record = async () => (await s.db.select().from(history))[0]?.record as object
    expect(await record()).toMatchObject({ date: '2026-03-02', perfect: false, failed: true })
    // Where End day writes it: before the items.
    expect(Object.keys(await record()).slice(-2)).toEqual(['failed', 'items'])
    // Tuesday is still perfect, so the streak is 1; the day in progress is no fail day.
    expect(await s.dash()).toMatchObject({ streak: 1, failed: false, failDays: 1 })
    expect(f.emitted.filter((e) => e.topic === 'meal.dayFailed')).toMatchObject([
      { payload: { date: '2026-03-02', day: 'Mon', failed: true } },
    ])
    const r = recentContract.output.parse(await run('meal.recent'))
    expect(r.days.find((x) => x.date === '2026-03-02')?.state).toBe('failed')
    expect(await s.plugin.knows?.dailyLine('2026-03-02', f.ctx)).toBe(
      '5 of 5 meal items checked off. A fail day.',
    )

    // Taken back: everything it needed was ticked, so it is perfect again.
    expect(await run('meal.fail_day', { failed: false, ...monday })).toMatchObject({
      result: 'Mon 2026-03-02 is no longer a fail day. 0 fail days in the last 7 days.',
      date: '2026-03-02',
      failed: false,
    })
    expect(await record()).toEqual(HISTORY[0])
    expect(await s.dash()).toMatchObject({ streak: 2, failDays: 0 })

    // A day nobody ended gets no record; a day that hasn't come is refused.
    await run('meal.fail_day', { failed: true, date: '2026-03-03' })
    expect(await s.db.select().from(history)).toHaveLength(1)
    await expect(run('meal.fail_day', { failed: true, date: '2026-03-05' })).rejects.toThrow(
      "Thu 2026-03-05 hasn't come yet: the meal day in progress is Wed 2026-03-04.",
    )
  })

  it('turns the day at 04:00, and a new week starts with no ticks', async () => {
    const s = await setup()
    // 03:00 on Monday still counts as Sunday; 05:00 is Monday of the next week.
    expect(await s.dash({ now: new Date('2026-03-09T03:00:00.000Z') })).toMatchObject({
      week: '2026-03-02',
      cur: 'Sun',
    })
    const d = await s.dash({ now: new Date('2026-03-09T05:00:00.000Z') })
    expect(d).toMatchObject({ week: '2026-03-09', cur: 'Mon' })
    expect(allCells(d).some((c) => c.done)).toBe(false)
  })

  it('starts a home with no saved week on the meal day, the day before until 04:00', async () => {
    const s = await setup()
    await s.db.delete(state)
    // 02:00 on Thursday is still Wednesday's meal day.
    expect(
      await s.dash({ now: new Date('2026-03-05T02:00:00.000Z'), owner: { timeZone: 'UTC' } }),
    ).toMatchObject({ week: '2026-03-02', cur: 'Wed', date: '2026-03-04' })
  })

  it('starts an every-so-many-days pin added before 04:00 on the meal day in progress', async () => {
    const s = await setup()
    const at = { now: new Date('2026-03-05T02:00:00.000Z'), owner: { timeZone: 'UTC' } }
    await s.run(
      'meal.change_plan',
      { changes: [{ op: 'add_pin', text: 'Zinc (1 tab)', everyDays: 2 }] },
      at,
    )
    const out = (await s.run('meal.plan', {}, at)) as {
      plan: { pins: { name: string; start?: string }[] }
    }
    expect(out.plan.pins.find((p) => p.name === 'Zinc (1 tab)')?.start).toBe('2026-03-04')
  })

  it('turns the day at 04:00 on the owner’s clock on the morning the clocks go forward', async () => {
    const s = await setup()
    // Sunday 2026-03-08 in New York: 02:00 skips to 03:00, so 04:30 local is 08:30 UTC and only
    // three and a half hours after midnight. It is Sunday's meal day all the same.
    const owner = { timeZone: 'America/New_York' }
    expect(await s.dash({ now: new Date('2026-03-08T07:30:00.000Z'), owner })).toMatchObject({
      cur: 'Sat',
    })
    expect(await s.dash({ now: new Date('2026-03-08T08:30:00.000Z'), owner })).toMatchObject({
      week: '2026-03-02',
      cur: 'Sun',
    })
  })

  it('clears the week’s ticks without touching history', async () => {
    const s = await setup()
    expect(await s.run('meal.clear_week')).toEqual({
      ok: true,
      result: 'Cleared every tick for the week of 2026-03-02.',
    })
    const d = await s.dash()
    expect(allCells(d).some((c) => c.done)).toBe(false)
    expect(d.loggedDays).toBe(1)
  })

  it('rolls the week over after Sunday, and clears its ticks', async () => {
    const s = await setup()
    for (let i = 0; i < 5; i++) await s.run('meal.end_day', {})
    const d = await s.dash()
    expect(d).toMatchObject({ week: '2026-03-09', cur: 'Mon' })
    expect(allCells(d).some((c) => c.done)).toBe(false)
  })

  it('switches split chips, keeps what was trained, and starts over when all are on', async () => {
    const s = await setup()
    const chips = async (name: string) =>
      ((await s.run('meal.split', { name })) as Dashboard).split
        .filter((c) => c.on)
        .map((c) => c.name)
    expect(await chips('Pull')).toEqual(['Push', 'Pull'])
    expect(await chips('Push')).toEqual(['Pull'])
    await chips('Push')
    await chips('Legs')
    expect(await chips('Rest')).toEqual([])
    const f = s.make({ files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(f.job)
    expect(exportedTracker(f.files).trained).toEqual(['Pull', 'Push', 'Legs', 'Rest'])
  })

  it('moves a food to another folder, after its last food, ticks and all', async () => {
    const s = await setup()
    const rice = row(await s.dash(), 'Rice (1 cup)').id
    const d = (await s.run('meal.move', { id: rice, to: 'Meal 1' })) as Dashboard
    expect(listed(d)).toEqual([
      'Meal 1/Oats (1 cup)',
      'Meal 1/Eggs (3)',
      'Meal 1/Rice (1 cup)',
      'Meal 2/Chicken (6 oz)',
      'Meal 2/Greens (optional)',
    ])
    expect(cell(d, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    const f = s.make({ files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(f.job)
    expect((exported(f.files, 'meal-plan.json') as typeof PLAN).groups).toEqual([
      { name: 'Meal 1', items: ['Oats (1 cup)', 'Eggs (3)', 'Rice (1 cup)'] },
      { name: 'Meal 2', items: ['Chicken (6 oz)', 'Greens (optional)'] },
    ])
  })
})

describe('the AI', () => {
  it('edits the plan, keeping ticks by id, refusing invented ids, dropping removed foods’ ticks', async () => {
    const s = await setup()
    const d = await s.dash()
    const id = (t: string) => row(d, t).id
    const f = s.make({
      json: () => ({
        summary: 'Swapped chicken for turkey.',
        plan: {
          split: PLAN.split,
          foods: [
            { id: id('Oats (1 cup)'), text: 'Oats (1 cup)', folder: 'Meal 1' },
            { id: null, text: 'Turkey (6 oz)', folder: 'Meal 2' },
            { id: id('Rice (1 cup)'), text: 'Rice (1 cup)', folder: 'Meal 2' },
            { id: 'invented', text: 'Greens (optional)', folder: 'Meal 2' },
            { id: null, text: 'Water (2 l)', folder: null },
          ],
          // Meal 2 left out of the folders: a food still names it, so it is kept.
          folders: ['Meal 1'],
          pins: [
            {
              id: id('Vitamin D (1 cap)'),
              name: 'Vitamin D (1 cap)',
              days: ['Mon', 'wed', 'Fri'],
              everyDays: null,
              start: null,
            },
            {
              id: id('Fish oil (2 caps)'),
              name: 'Fish oil (2 caps)',
              days: null,
              everyDays: 3,
              start: '2026-02-28',
            },
          ],
        },
      }),
    })
    expect(
      await s.action('meal.edit_plan').run({ change: 'turkey instead of chicken, no eggs' }, f.ctx),
    ).toEqual({
      ok: true,
      result: 'Swapped chicken for turkey.',
    })
    const [asked] = f.asked
    expect(asked).toMatchObject({ model: 'claude-sonnet-5-5', aboutOwner: true })
    expect(textOf(asked?.messages[0]?.content)).toContain(`"id": "${id('Rice (1 cup)')}"`)
    const after = await s.dash()
    expect(cell(after, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    expect(row(after, 'Rice (1 cup)').id).toBe(id('Rice (1 cup)'))
    expect(row(after, 'Greens (optional)').id).not.toBe('invented')
    expect(row(after, 'Water (2 l)').folder).toBeNull()
    expect(after.folders).toEqual(['Meal 1', 'Meal 2'])
    expect(await s.run('meal.plan', {})).toMatchObject({ plan: { pins: PLAN.pins } })
    // Eggs are gone, and so is their Monday cell.
    const out = s.make({ files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(out.job)
    expect(Object.keys(exportedTracker(out.files).checks)).not.toContain('Mon|Meal 1|Eggs (3)')
  })

  it('runs one edit at a time', async () => {
    const s = await setup()
    let release = (): void => undefined
    const f = s.make({
      json: () => ({
        summary: 'ok',
        plan: { split: [], foods: [], folders: ['Meal 1'], pins: [] },
      }),
    })
    const slow = {
      ...f.ctx,
      ai: {
        ...f.ctx.ai,
        askJson: () =>
          new Promise<never>((_, reject) => {
            release = () => {
              reject(new Error('stopped'))
            }
          }),
      },
    }
    const first = s.action('meal.edit_plan').run({ change: 'a' }, slow)
    await expect(s.action('meal.edit_plan').run({ change: 'b' }, f.ctx)).rejects.toMatchObject({
      code: 'busy',
      message: 'Busy with another edit, try again in a moment.',
    })
    // A drag's move waits too, so the edit never saves over it.
    const rice = row(await s.dash(), 'Rice (1 cup)').id
    await expect(s.run('meal.move', { id: rice, to: null })).rejects.toMatchObject({
      code: 'busy',
    })
    release()
    await expect(first).rejects.toThrow('stopped')
    expect(
      row((await s.run('meal.move', { id: rice, to: null })) as Dashboard, 'Rice (1 cup)'),
    ).toMatchObject({ folder: null })
  })

  it('reads a plan from a coach’s PDF: meals become folders, loose items the list; ticks start afresh', async () => {
    const s = await setup()
    const oats = row(await s.dash(), 'Oats (1 cup)').id
    const f = s.make({
      json: () => ({
        split: ['Upper', 'Lower'],
        meals: [{ name: 'Meal 1', foods: ['Oats (1 cup)', 'Yogurt (1 cup)'] }],
        foods: ['Water (2 l)'],
        pins: [{ name: 'Iron (1 tab)', days: null, everyDays: 2, start: '2026-03-04' }],
      }),
    })
    const pdf = Buffer.from('%PDF-1.7 synthetic').toString('base64')
    const d = dashboardContract.output.parse(await s.action('meal.import_pdf').run({ pdf }, f.ctx))
    expect(d.split).toEqual([
      { name: 'Upper', on: false },
      { name: 'Lower', on: false },
    ])
    expect(d.folders).toEqual(['Meal 1'])
    expect(listed(d)).toEqual(['Meal 1/Oats (1 cup)', 'Meal 1/Yogurt (1 cup)', '/Water (2 l)'])
    // A kept food keeps its id, by folder and text.
    expect(row(d, 'Oats (1 cup)').id).toBe(oats)
    expect(allCells(d).some((c) => c.done)).toBe(false)
    expect(f.asked[0]).toMatchObject({ effort: 'medium', aboutOwner: true })
    expect(f.asked[0]?.messages[0]?.content).toContainEqual({
      type: 'document',
      mediaType: 'application/pdf',
      data: pdf,
    })
    expect(f.asked[0]?.system).not.toMatch(/jasmine/i)
  })

  it('refuses a PDF reply without a split or meals', async () => {
    const s = await setup()
    const f = s.make({ json: () => ({ split: [], meals: [], foods: [], pins: [] }) })
    await expect(s.action('meal.import_pdf').run({ pdf: 'JVBERg==' }, f.ctx)).rejects.toMatchObject(
      {
        message: 'AI reply missing split or meals',
      },
    )
  })

  it('answers adherence questions over the plan, the history and the week, as v0.1 sends them', async () => {
    const s = await setup()
    const f = s.make({ reply: () => ({ text: 'You skip eggs on Mondays.' }) })
    expect(await s.action('meal.ask').run({ question: 'What do I miss?' }, f.ctx)).toEqual({
      ok: true,
      answer: 'You skip eggs on Mondays.',
    })
    const content = textOf(f.asked[0]?.messages[0]?.content)
    expect(content).toMatch(/^PLAN:\n\{"split":\["Push"/)
    expect(content).toContain('\n\nHISTORY (1 days):\n{"date":"2026-03-02"')
    expect(content).toContain('\n\nCURRENT WEEK STATE:\n{"week":"2026-03-02"')
    expect(content).toMatch(/\n\nQUESTION: What do I miss\?$/)
  })
})

describe('Telegram commands, as v0.1’s', () => {
  it('ticks a meal from "meal 2" and its forms with no AI, and Undo unticks what it ticked (#1436)', async () => {
    const s = await setup()
    const f = s.make()
    const meal = s.command('meal')
    for (const text of ['meal 2', 'Ate meal 2', 'had meal 2.', 'MEAL 2 done', '  meal 2  ']) {
      expect(await meal.claim?.(text, f.ctx), text).toBe('2')
    }
    for (const text of [
      'meal 2 was huge',
      'meal',
      'meal two',
      'my meal 2',
      '/meal 2',
      'meal 2 3',
    ]) {
      expect(await meal.claim?.(text, f.ctx), text).toBeNull()
    }
    const first = await meal.run('1', f.ctx)
    expect(first).toEqual({
      text: 'Meal 1 ticked. 4 of 5 foods today.',
      buttons: [[{ text: '↩ Undo', command: '/meal undo 2026-03-04 1 0,1' }]],
    })
    expect((await meal.run('1', f.ctx)).text).toBe('Meal 1 was already ticked. 4 of 5 foods today.')
    // Rice was ticked already, so the message ticks Chicken alone; Greens is optional and stays.
    const second = await meal.run('2', f.ctx)
    expect(second.text).toBe('Meal 2 ticked. 5 of 5 foods today.')
    expect(second.buttons?.[0]?.[0]?.command).toBe('/meal undo 2026-03-04 2 0')
    expect((await meal.run('5', f.ctx)).text).toBe(
      'No Meal 5 on today’s list. Today’s meals: 1 and 2.',
    )
    // Undo unticks exactly what that message ticked: Chicken, never Rice.
    expect((await meal.run('undo 2026-03-04 2 0', f.ctx)).text).toBe(
      '↩ Undone. 4 of 5 foods today.',
    )
    const d = await s.dash()
    expect(cell(d, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    expect(cell(d, 'Chicken (6 oz)', 'Wed')?.done).toBe(false)
    expect(cell(d, 'Greens (optional)', 'Wed')?.done).not.toBe(true)
    // No AI, and the button fits Telegram's button data.
    expect(f.asked).toEqual([])
    expect(
      new TextEncoder().encode('wb:/meal undo 2026-03-04 12 0,1,2,3,4,5,6,7').length,
    ).toBeLessThanOrEqual(64)
  })

  it('reads a folder the PDF import names "Meal 4 - post workout" as meal 4', () => {
    for (const folder of ['Meal 4', 'Meal 4 - post workout', 'meal 4: post', 'Meal 4 (post)']) {
      expect(mealNumber(folder), folder).toBe(4)
    }
    for (const folder of ['Meal 41x', 'Meals 4', 'Meal four', 'Snacks', null]) {
      expect(mealNumber(folder), String(folder)).toBeNull()
    }
  })

  it('/meal lists the day; /check ticks; /endday ends it; /plan needs a change', async () => {
    const s = await setup()
    const ctx = s.make().ctx
    expect((await s.command('meal').run('', ctx)).text.split('\n').slice(0, 3)).toEqual([
      '**Meals — Wed** (2026-03-04) · 2/5 checked',
      '**Meal 1**',
      '⬜ Oats (1 cup)',
    ])
    expect((await s.command('check').run('oats', ctx)).text).toBe(
      '✅ Ticked Oats (1 cup) for Wed 2026-03-04.',
    )
    expect((await s.command('check').run('pizza', ctx)).text).toBe(
      "⚠️ No item matching 'pizza' due on Wed.",
    )
    expect((await s.command('check').run('', ctx)).text).toBe('Usage: /check <item>')
    expect((await s.command('endday').run('', ctx)).text).toBe(
      '✅ Ended Wed: 3 of 5 foods. Now on Thu.',
    )
    expect((await s.command('failday').run('', ctx)).text).toBe(
      '❌ Counted Thu 2026-03-05 as a fail day. 1 fail day in the last 7 days.',
    )
    expect((await s.command('failday').run('UNDO', ctx)).text).toBe(
      '↩️ Thu 2026-03-05 is no longer a fail day. 0 fail days in the last 7 days.',
    )
    // A past day by its name: the day ended is Wednesday, so yesterday is Tuesday.
    expect((await s.command('failday').run('yesterday', ctx)).text).toBe(
      '❌ Counted Tue 2026-03-03 as a fail day. 1 fail day in the last 7 days.',
    )
    expect((await s.command('failday').run('undo Tuesday', ctx)).text).toBe(
      '↩️ Tue 2026-03-03 is no longer a fail day. 0 fail days in the last 7 days.',
    )
    // A day after today, and one the calendar doesn't have (#1494): nothing stored.
    for (const arg of ['maybe', '2026-03-09', '2026-02-30', 'mon tue']) {
      expect((await s.command('failday').run(arg, ctx)).text).toMatch(/^Usage: \/failday, /)
    }
    expect(await ctx.db.select().from(failDays)).toEqual([])
    expect((await s.command('plan').run(' ', ctx)).text).toBe('Usage: /plan <change>')
    expect(s.plugin.commands.map((c) => c.command)).toEqual([
      'meal',
      'meals',
      'check',
      'endday',
      'failday',
      'extra',
      'plan',
      'mealedit',
    ])
    for (const c of s.plugin.commands) expect(c.description).toMatch(/^[A-Z]/)
    // The two aliases still answer, but only their main commands are listed (#1499).
    expect(s.plugin.commands.filter((c) => c.listed !== false).map((c) => c.command)).toEqual([
      'meal',
      'check',
      'endday',
      'failday',
      'extra',
      'plan',
    ])
  })
})

describe('the export', () => {
  it('writes v0.1’s three files from the tables', async () => {
    const s = await setup()
    const f = s.make({ files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(f.job)
    expect(exported(f.files, 'meal-plan.json')).toEqual(PLAN)
    expect(exportedTracker(f.files)).toEqual(TRACKER)
    const lines = new TextDecoder().decode(f.files.get('meal-history.jsonl')).split('\r\n')
    expect(lines.filter((l) => l !== '').map((l) => JSON.parse(l) as unknown)).toEqual(HISTORY)
  })
})

describe('logs', () => {
  it('carry counts, never plan items', async () => {
    const lines: string[] = []
    const log = {
      debug: (o: object) => lines.push(JSON.stringify(o)),
      info: (o: object) => lines.push(JSON.stringify(o)),
      warn: (o: object) => lines.push(JSON.stringify(o)),
      error: (o: object) => lines.push(JSON.stringify(o)),
    }
    const s = await setup({ log })
    await s.run('meal.check', { item: 'oats' })
    await s.run('meal.end_day', {})
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.join('\n')).not.toMatch(/Oats|Chicken|Vitamin|Push/)
  })
})

describe('Silas’s tools, with no AI (#138)', () => {
  /** A synthetic ended day: Oats always done, Eggs only on perfect days. */
  const day = (date: string, perfect: boolean, trained: string[] = []) => ({
    date,
    perfect,
    trained,
    items: [
      { group: 'Meal 1', item: 'Oats (1 cup)', due: true, checked: true, optional: false },
      { group: 'Meal 1', item: 'Eggs (3)', due: true, checked: perfect, optional: false },
      { group: 'Meal 2', item: 'Greens (optional)', due: true, checked: false, optional: true },
    ],
  })

  it('offers the data tools, and keeps the AI ones for the widget and /plan', () => {
    const tools = mealPlugin()
      .actions.filter((a) => a.contract.tool)
      .map((a) => a.contract.name)
    expect(tools).toEqual(expect.arrayContaining(['meal.history', 'meal.change_plan']))
    expect(tools).not.toContain('meal.ask')
    expect(tools).not.toContain('meal.edit_plan')
  })

  it('meal.history counts perfect days, streaks, misses, weekdays and training', async () => {
    const s = await setup()
    const days = [
      day('2026-02-23', true, ['Push']),
      day('2026-02-24', true),
      day('2026-02-25', false, ['Pull', 'Pull']),
      day('2026-02-26', true, ['Push']),
    ]
    await s.db.insert(history).values(days.map((record) => ({ date: record.date, record })))
    // The fixture's 2026-03-02, ended again: it counts once, with its last record.
    const again = day('2026-03-02', false)
    await s.db.insert(history).values({ date: again.date, record: again })
    // A record with an impossible date is skipped, not a crash.
    const odd = day('2026-13-01', true)
    await s.db.insert(history).values({ date: odd.date, record: odd })
    const all = await s.run('meal.history', {})
    expect(all).toMatchObject({
      ok: true,
      from: '2026-02-23',
      to: '2026-03-02',
      days: 5,
      leftOut: 0,
      perfectDays: 3,
      streak: 2,
      bestStreak: 2,
      items: [
        { item: 'Meal 1: Oats (1 cup)', done: 5, due: 5 },
        { item: 'Meal 1: Eggs (3)', done: 3, due: 5 },
        { item: 'Meal 2: Greens (optional)', done: 0, due: 5, optional: true },
      ],
      missedMost: [{ item: 'Meal 1: Eggs (3)', missed: 2 }],
      weekdays: [
        { day: 'Mon', days: 2, perfect: 1, done: 3, due: 4 },
        { day: 'Tue', days: 1, perfect: 1, done: 2, due: 2 },
        { day: 'Wed', days: 1, perfect: 0, done: 1, due: 2 },
        { day: 'Thu', days: 1, perfect: 1, done: 2, due: 2 },
      ],
      trainedDays: 3,
      training: [
        { split: 'Push', days: 2 },
        { split: 'Pull', days: 1 },
      ],
    })
    expect(await s.run('meal.history', { from: '2026-02-24', to: '2026-02-25' })).toMatchObject({
      days: 2,
      perfectDays: 1,
    })
  })

  it('meal.history stays small: 120 days of a long plan fit a tool result', async () => {
    const s = await setup()
    const long = Array.from({ length: 80 }, (_, i) => ({
      group: `Meal ${String(i % 6)}`,
      item: `Synthetic food number ${String(i)} with a long description (${String(i)} oz)`,
      due: true,
      checked: i % 3 === 0,
      optional: false,
    }))
    const records = Array.from({ length: 150 }, (_, i) => {
      const date = new Date(Date.UTC(2025, 8, 1 + i)).toISOString().slice(0, 10)
      return { date, record: { date, perfect: i % 2 === 0, trained: ['Legs'], items: long } }
    })
    await s.db.insert(history).values(records)
    const out = await s.run('meal.history', { from: '2025-01-01' })
    expect(out).toMatchObject({ days: 120, leftOut: 31 })
    expect(JSON.stringify(out).length).toBeLessThan(8000)
    expect((out as { moreItems: number }).moreItems).toBeGreaterThan(0)
  })

  it('meal.change_plan swaps one item by name, keeps its tick, and saves as an edit does', async () => {
    const s = await setup()
    const before = await s.dash()
    const riceId = row(before, 'Rice (1 cup)').id
    const eggsId = row(before, 'Eggs (3)').id
    expect((await s.db.select().from(checks)).map((c) => c.item)).toContain(eggsId)
    expect(
      await s.run('meal.change_plan', {
        changes: [
          { op: 'rename_item', item: 'rice', text: 'Quinoa (1 cup)' },
          { op: 'remove_item', item: 'Eggs (3)' },
          { op: 'add_item', group: 'meal 1', text: 'Yogurt (1 cup)' },
          { op: 'reschedule_pin', item: 'fish', days: ['Tue', 'Sat'] },
        ],
      }),
    ).toEqual({
      ok: true,
      result:
        'Changed Rice (1 cup) to Quinoa (1 cup) in Meal 2; removed Eggs (3) from Meal 1; added Yogurt (1 cup) to Meal 1; Fish oil (2 caps) is now due on Tue/Sat.',
    })
    const after = await s.dash()
    expect(row(after, 'Quinoa (1 cup)').id).toBe(riceId)
    expect(cell(after, 'Quinoa (1 cup)', 'Wed')?.done).toBe(true)
    expect(after.foods.map((r) => r.text)).not.toContain('Eggs (3)')
    // As an edit: the removed item's ticks go.
    expect((await s.db.select().from(checks)).map((c) => c.item)).not.toContain(eggsId)
    expect((await s.db.select().from(planVersions)).at(-1)?.source).toBe('change')
  })

  it('meal.change_plan refuses a name that fits several, lists them, and saves nothing', async () => {
    const s = await setup()
    const versions = (await s.db.select().from(planVersions)).length
    await expect(
      s.run('meal.change_plan', {
        changes: [
          { op: 'add_item', group: 'Meal 2', text: 'Rice cakes (2)' },
          { op: 'remove_item', item: 'rice' },
        ],
      }),
    ).rejects.toMatchObject({
      code: 'ambiguous',
      message:
        'Change 2 (remove_item): "rice" fits more than one food: Meal 2: Rice (1 cup); Meal 2: Rice cakes (2). Name one exactly. Nothing was saved.',
    })
    await expect(
      s.run('meal.change_plan', { changes: [{ op: 'move_item', item: 'pizza', group: 'Meal 1' }] }),
    ).rejects.toMatchObject({ code: 'no_match', status: 404 })
    // Two foods with one text in one folder could never be named apart; "Pins" is the pins' place.
    for (const change of [
      { op: 'rename_item', item: 'oats', text: 'eggs (3)' },
      { op: 'move_item', item: 'Meal 2: Rice (1 cup)', group: 'Meal 1' },
      { op: 'add_group', group: 'pins' },
      { op: 'add_folder', folder: 'meal 1' },
    ]) {
      const twin =
        change.op === 'move_item' ? [{ op: 'add_item', group: 'Meal 1', text: 'Rice (1 cup)' }] : []
      await expect(s.run('meal.change_plan', { changes: [...twin, change] })).rejects.toMatchObject(
        { code: 'exists' },
      )
    }
    expect(await s.db.select().from(planVersions)).toHaveLength(versions)
  })
})
