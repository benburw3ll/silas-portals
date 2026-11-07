import type { ActionImpl } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import {
  dashboard as dashboardContract,
  recent as recentContract,
  today as todayContract,
  type Dashboard,
} from '../contract.ts'
import type { TrackerFile } from '../server/export.ts'
import { mealPlugin } from '../server/index.ts'
import { checks, history, planVersions } from '../server/schema.ts'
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
  const found = d.groups.flatMap((g) => g.rows).find((r) => r.text === text)
  if (found === undefined) throw new Error(text)
  return found
}
const cell = (d: Dashboard, text: string, day: string) =>
  row(d, text).cells.find((c) => c.day === day)

describe('the dashboard', () => {
  it('shows the week, the split, the streak and each group’s rows', async () => {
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
    expect(d.groups.map((g) => g.name)).toEqual(['Meal 1', 'Meal 2', 'Pins'])
  })
})

describe('reading (v0.1’s meal_today and meal_plan)', () => {
  it('lists the meal day in progress by group, pins due included', async () => {
    const s = await setup()
    const out = todayContract.output.parse(await s.run('meal.today', {}))
    expect(out).toMatchObject({ ok: true, day: 'Wed', date: '2026-03-04' })
    expect(
      out.groups.map((g) => [g.group, g.items.map((i) => `${i.item}:${String(i.done)}`)]),
    ).toEqual([
      ['Meal 1', ['Oats (1 cup):false', 'Eggs (3):false']],
      ['Meal 2', ['Chicken (6 oz):false', 'Rice (1 cup):true', 'Greens (optional):false']],
      ['Pins', ['Vitamin D (1 cap):true']],
    ])
  })

  it('gives the plan in v0.1’s shape', async () => {
    const s = await setup()
    expect(await s.run('meal.plan', {})).toEqual({ ok: true, plan: PLAN })
  })
})

describe('writing', () => {
  it('ticks the first item due today that contains the words, as v0.1’s check', async () => {
    const s = await setup()
    expect(await s.run('meal.check', { item: 'chick' })).toEqual({
      ok: true,
      result: 'Checked Chicken (6 oz) for Wed 2026-03-04.',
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
      result: 'Ended Wed (2026-03-04). Perfect day: True. Streak: 3. Now on Thu.',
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
      result: 'Ended Thu (2026-03-05). Perfect day: False. Streak: 0. Now on Fri.',
    })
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

  it('turns the day at 04:00, and a new week starts with no ticks', async () => {
    const s = await setup()
    // 03:00 on Monday still counts as Sunday; 05:00 is Monday of the next week.
    expect(await s.dash({ now: new Date('2026-03-09T03:00:00.000Z') })).toMatchObject({
      week: '2026-03-02',
      cur: 'Sun',
    })
    const d = await s.dash({ now: new Date('2026-03-09T05:00:00.000Z') })
    expect(d).toMatchObject({ week: '2026-03-09', cur: 'Mon' })
    expect(d.groups.flatMap((g) => g.rows.flatMap((x) => x.cells)).some((c) => c.done)).toBe(false)
  })

  it('clears the week’s ticks without touching history', async () => {
    const s = await setup()
    expect(await s.run('meal.clear_week')).toEqual({
      ok: true,
      result: 'Cleared every tick for the week of 2026-03-02.',
    })
    const d = await s.dash()
    expect(d.groups.flatMap((g) => g.rows.flatMap((x) => x.cells)).some((c) => c.done)).toBe(false)
    expect(d.loggedDays).toBe(1)
  })

  it('rolls the week over after Sunday, and clears its ticks', async () => {
    const s = await setup()
    for (let i = 0; i < 5; i++) await s.run('meal.end_day', {})
    const d = await s.dash()
    expect(d).toMatchObject({ week: '2026-03-09', cur: 'Mon' })
    expect(d.groups.flatMap((g) => g.rows.flatMap((r) => r.cells)).some((c) => c.done)).toBe(false)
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

  it('moves a food to another meal, ticks and all', async () => {
    const s = await setup()
    const rice = row(await s.dash(), 'Rice (1 cup)').id
    const d = (await s.run('meal.move', { id: rice, to: 'Meal 1' })) as Dashboard
    expect(d.groups[0]?.rows.map((r) => r.text)).toEqual([
      'Oats (1 cup)',
      'Eggs (3)',
      'Rice (1 cup)',
    ])
    expect(cell(d, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    expect((await s.run('meal.plan', {})) as { plan: typeof PLAN }).toMatchObject({
      plan: {
        groups: [
          { items: ['Oats (1 cup)', 'Eggs (3)', 'Rice (1 cup)'] },
          { items: ['Chicken (6 oz)', 'Greens (optional)'] },
        ],
      },
    })
  })
})

describe('the AI', () => {
  it('edits the plan, keeping ticks by id, refusing invented ids, dropping removed items’ ticks', async () => {
    const s = await setup()
    const d = await s.dash()
    const id = (t: string) => row(d, t).id
    const f = s.make({
      json: () => ({
        summary: 'Swapped chicken for turkey.',
        plan: {
          split: PLAN.split,
          groups: [
            { name: 'Meal 1', items: [{ id: id('Oats (1 cup)'), text: 'Oats (1 cup)' }] },
            {
              name: 'Meal 2',
              items: [
                { id: null, text: 'Turkey (6 oz)' },
                { id: id('Rice (1 cup)'), text: 'Rice (1 cup)' },
                { id: 'invented', text: 'Greens (optional)' },
              ],
            },
          ],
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
    expect(row(after, 'Greens (optional)').id).not.toBe('invented')
    expect((await s.run('meal.plan', {})) as { plan: typeof PLAN }).toMatchObject({
      plan: { pins: PLAN.pins },
    })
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
        plan: { split: [], groups: [{ name: 'Meal 1', items: [] }], pins: [] },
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
    release()
    await expect(first).rejects.toThrow('stopped')
  })

  it('reads a plan from the coach’s PDF, and starts the split and ticks afresh', async () => {
    const s = await setup()
    const f = s.make({
      json: () => ({
        split: ['Upper', 'Lower'],
        groups: [{ name: 'Meal 1', items: ['Oats (1 cup)', 'Yogurt (1 cup)'] }],
        pins: [{ name: 'Iron (1 tab)', days: null, everyDays: 2, start: '2026-03-04' }],
      }),
    })
    const pdf = Buffer.from('%PDF-1.7 synthetic').toString('base64')
    const d = dashboardContract.output.parse(await s.action('meal.import_pdf').run({ pdf }, f.ctx))
    expect(d.split).toEqual([
      { name: 'Upper', on: false },
      { name: 'Lower', on: false },
    ])
    expect(d.groups.flatMap((g) => g.rows.flatMap((r) => r.cells)).some((c) => c.done)).toBe(false)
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
    const f = s.make({ json: () => ({ split: [], groups: [], pins: [] }) })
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
  it('/meal lists the day; /check ticks; /endday ends it; /plan needs a change', async () => {
    const s = await setup()
    const ctx = s.make().ctx
    expect((await s.command('meal').run('', ctx)).text.split('\n').slice(0, 3)).toEqual([
      '**Meals — Wed** (2026-03-04) · 2/6 checked',
      '**Meal 1**',
      '⬜ Oats (1 cup)',
    ])
    expect((await s.command('check').run('oats', ctx)).text).toBe(
      '✅ Checked Oats (1 cup) for Wed 2026-03-04.',
    )
    expect((await s.command('check').run('pizza', ctx)).text).toBe(
      "⚠️ No item matching 'pizza' due on Wed.",
    )
    expect((await s.command('check').run('', ctx)).text).toBe('Usage: /check <item>')
    expect((await s.command('endday').run('', ctx)).text).toMatch(
      /^✅ Ended Wed \(2026-03-04\)\. Perfect day: False\./,
    )
    expect((await s.command('plan').run(' ', ctx)).text).toBe('Usage: /plan <change>')
    expect(s.plugin.commands.map((c) => c.command)).toEqual([
      'meal',
      'meals',
      'check',
      'endday',
      'plan',
      'mealedit',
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
    expect(after.groups.flatMap((g) => g.rows.map((r) => r.text))).not.toContain('Eggs (3)')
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
        'Change 2 (remove_item): "rice" fits more than one item: Meal 2: Rice (1 cup); Meal 2: Rice cakes (2). Name one exactly. Nothing was saved.',
    })
    await expect(
      s.run('meal.change_plan', { changes: [{ op: 'move_item', item: 'pizza', group: 'Meal 1' }] }),
    ).rejects.toMatchObject({ code: 'no_match', status: 404 })
    // Two items with one text in one group could never be named apart; "Pins" is the pins' place.
    for (const change of [
      { op: 'rename_item', item: 'oats', text: 'eggs (3)' },
      { op: 'move_item', item: 'Meal 2: Rice (1 cup)', group: 'Meal 1' },
      { op: 'add_group', group: 'pins' },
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
