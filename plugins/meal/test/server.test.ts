import type { ActionImpl } from '@widgetbutler/sdk'
import { fakeContext, type FakeContextOptions } from '@widgetbutler/sdk/testing'
import { testDb } from '@widgetbutler/sdk/testing/db'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  dashboard as dashboardContract,
  today as todayContract,
  type Dashboard,
} from '../contract.ts'
import { parseHistory, parsePlan, parseTracker } from '../server/legacy.ts'
import { mealPlugin } from '../server/index.ts'
import { planVersions } from '../server/schema.ts'
import { files, HISTORY, PLAN, TRACKER } from './fixtures.ts'

// Wednesday 2026-03-04, 18:00 UTC; the owner is in UTC.
/** A message's content as text (these are all plain strings). */
const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : JSON.stringify(content)

const NOW = new Date('2026-03-04T18:00:00.000Z')

let tmp: string | null = null
afterEach(async () => {
  if (tmp !== null) await rm(tmp, { recursive: true, force: true })
  tmp = null
})

async function legacyRoot(content = files()): Promise<string> {
  tmp = await mkdtemp(join(tmpdir(), 'wb-meal-'))
  await mkdir(join(tmp, 'data'), { recursive: true })
  for (const [name, text] of Object.entries(content)) await writeFile(join(tmp, 'data', name), text)
  return tmp
}

async function setup(opts: FakeContextOptions & { write?: boolean } = {}) {
  const plugin = mealPlugin()
  const db = testDb(plugin.migrations)
  const root = await legacyRoot()
  const make = (o: FakeContextOptions = {}) =>
    fakeContext({ now: NOW, db, legacyRoot: root, mode: 'shadow', ...opts, ...o })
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
  // Import v0.1's files once (as the shadow job does), then work in the mode asked for.
  await dash()
  const w: FakeContextOptions = { mode: 'write' }
  return { plugin, db, root, make, action, run, dash, command, w }
}

const row = (d: Dashboard, text: string) => {
  const found = d.groups.flatMap((g) => g.rows).find((r) => r.text === text)
  if (found === undefined) throw new Error(text)
  return found
}
const cell = (d: Dashboard, text: string, day: string) =>
  row(d, text).cells.find((c) => c.day === day)

describe('shadow mode', () => {
  it('imports v0.1’s files, gives items ids, and matches them', async () => {
    const s = await setup()
    const d = await s.dash()
    expect(d).toMatchObject({
      week: '2026-03-02',
      cur: 'Wed',
      date: '2026-03-04',
      streak: 2,
      mode: 'shadow',
      loggedDays: 1,
    })
    expect(d.parity).toMatchObject({ state: 'match', parts: [] })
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

  it('importing again changes nothing, and keeps every id', async () => {
    const s = await setup()
    const before = await s.dash()
    await writeFile(join(s.root, 'data', 'meal-tracker.json'), files()['meal-tracker.json'] + ' ')
    const after = await s.dash()
    expect(after.groups).toEqual(before.groups)
    expect(s.db.select().from(planVersions).all()).toHaveLength(1)
  })

  it('follows v0.1: a tick there shows here, and an edited plan keeps its ids', async () => {
    const s = await setup()
    const oats = row(await s.dash(), 'Oats (1 cup)').id
    const plan = {
      ...PLAN,
      groups: [{ name: 'Meal 1', items: ['Toast (2)', 'Oats (1 cup)'] }, ...PLAN.groups.slice(1)],
    }
    const tracker = { ...TRACKER, checks: { ...TRACKER.checks, 'Wed|Meal 1|Oats (1 cup)': true } }
    await writeFile(join(s.root, 'data', 'meal-plan.json'), files(plan)['meal-plan.json'])
    await writeFile(
      join(s.root, 'data', 'meal-tracker.json'),
      files(plan, tracker)['meal-tracker.json'],
    )
    const d = await s.dash()
    expect(row(d, 'Oats (1 cup)').id).toBe(oats)
    expect(cell(d, 'Oats (1 cup)', 'Wed')?.done).toBe(true)
    expect(d.parity?.state).toBe('match')
  })

  it('names the part that differs, never its values', async () => {
    const s = await setup()
    // A time with no tick can't be kept: v0.1 never writes one, but parity must say so.
    const tracker = {
      ...TRACKER,
      times: { ...TRACKER.times, 'Thu|Meal 1|Eggs (3)': '2026-03-05T08:00:00' },
    }
    await writeFile(
      join(s.root, 'data', 'meal-tracker.json'),
      files(PLAN, tracker)['meal-tracker.json'],
    )
    expect((await s.dash()).parity).toMatchObject({ state: 'differs', parts: ['tracker'] })
  })

  it('makes no AI call in shadow mode', async () => {
    const s = await setup()
    const f = s.make({ json: () => ({}) })
    await expect(
      s.action('meal.ask').run({ question: 'How am I doing?' }, f.ctx),
    ).rejects.toMatchObject({ code: 'read_only' })
    expect(f.asked).toEqual([])
  })
})

describe('reading (v0.1’s meal_today and meal_plan)', () => {
  it('lists the meal day in progress by group, pins due included', async () => {
    const s = await setup()
    const out = todayContract.output.parse(await s.run('meal.today', {}, s.w))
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
    expect(await s.run('meal.plan', {}, s.w)).toEqual({ ok: true, plan: PLAN })
  })
})

describe('writing (write mode)', () => {
  it('ticks the first item due today that contains the words, as v0.1’s check', async () => {
    const s = await setup()
    expect(await s.run('meal.check', { item: 'chick' }, s.w)).toEqual({
      ok: true,
      result: 'Checked Chicken (6 oz) for Wed.',
    })
    expect(cell(await s.dash(s.w), 'Chicken (6 oz)', 'Wed')?.done).toBe(true)
    await expect(s.run('meal.check', { item: 'fish oil' }, s.w)).rejects.toMatchObject({
      message: "No item matching 'fish oil' due on Wed.",
    })
  })

  it('toggles any cell of the week from the widget, keeping unticked cells as v0.1', async () => {
    const s = await setup()
    const eggs = row(await s.dash(s.w), 'Eggs (3)').id
    expect(
      cell(
        (await s.run('meal.toggle', { day: 'Fri', id: eggs, done: true }, s.w)) as Dashboard,
        'Eggs (3)',
        'Fri',
      )?.done,
    ).toBe(true)
    await s.run('meal.toggle', { day: 'Fri', id: eggs, done: false }, s.w)
    const f = s.make({ ...s.w, files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(f.job)
    const tracker = parseTracker(new TextDecoder().decode(f.files.get('meal-tracker.json')))
    expect(tracker.checks['Fri|Meal 1|Eggs (3)']).toBe(false)
    expect(tracker.times['Fri|Meal 1|Eggs (3)']).toBeUndefined()
  })

  it('ends the day: perfect only with everything due but the optional, logged, streak kept', async () => {
    const s = await setup()
    for (const item of ['oats', 'eggs', 'chicken']) await s.run('meal.check', { item }, s.w)
    expect(await s.run('meal.end_day', {}, s.w)).toEqual({
      ok: true,
      result: 'Ended Wed (2026-03-04). Perfect day: True. Streak: 3. Now on Thu.',
    })
    const d = await s.dash(s.w)
    expect(d).toMatchObject({ cur: 'Thu', streak: 3, loggedDays: 2 })
    expect(d.split.find((x) => x.name === 'Push')?.on).toBe(true)
    expect(await s.run('meal.end_day', {}, s.w)).toMatchObject({
      result: 'Ended Thu (2026-03-05). Perfect day: False. Streak: 0. Now on Fri.',
    })
  })

  it('rolls the week over after Sunday, and clears its ticks', async () => {
    const s = await setup()
    for (let i = 0; i < 5; i++) await s.run('meal.end_day', {}, s.w)
    const d = await s.dash(s.w)
    expect(d).toMatchObject({ week: '2026-03-09', cur: 'Mon' })
    expect(d.groups.flatMap((g) => g.rows.flatMap((r) => r.cells)).some((c) => c.done)).toBe(false)
  })

  it('switches split chips, keeps what was trained, and starts over when all are on', async () => {
    const s = await setup()
    const chips = async (name: string) =>
      ((await s.run('meal.split', { name }, s.w)) as Dashboard).split
        .filter((c) => c.on)
        .map((c) => c.name)
    expect(await chips('Pull')).toEqual(['Push', 'Pull'])
    expect(await chips('Push')).toEqual(['Pull'])
    await chips('Push')
    await chips('Legs')
    expect(await chips('Rest')).toEqual([])
    const f = s.make({ ...s.w, files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(f.job)
    expect(
      parseTracker(new TextDecoder().decode(f.files.get('meal-tracker.json'))).trained,
    ).toEqual(['Pull', 'Push', 'Legs', 'Rest'])
  })

  it('moves a food to another meal, ticks and all', async () => {
    const s = await setup()
    const rice = row(await s.dash(s.w), 'Rice (1 cup)').id
    const d = (await s.run('meal.move', { id: rice, to: 'Meal 1' }, s.w)) as Dashboard
    expect(d.groups[0]?.rows.map((r) => r.text)).toEqual([
      'Oats (1 cup)',
      'Eggs (3)',
      'Rice (1 cup)',
    ])
    expect(cell(d, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    expect((await s.run('meal.plan', {}, s.w)) as { plan: typeof PLAN }).toMatchObject({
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
    const d = await s.dash(s.w)
    const id = (t: string) => row(d, t).id
    const f = s.make({
      ...s.w,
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
    const after = await s.dash(s.w)
    expect(cell(after, 'Rice (1 cup)', 'Wed')?.done).toBe(true)
    expect(row(after, 'Greens (optional)').id).not.toBe('invented')
    expect((await s.run('meal.plan', {}, s.w)) as { plan: typeof PLAN }).toMatchObject({
      plan: { pins: PLAN.pins },
    })
    // Eggs are gone, and so is their Monday cell.
    const out = s.make({ ...s.w, files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(out.job)
    expect(
      Object.keys(
        parseTracker(new TextDecoder().decode(out.files.get('meal-tracker.json'))).checks,
      ),
    ).not.toContain('Mon|Meal 1|Eggs (3)')
  })

  it('runs one edit at a time', async () => {
    const s = await setup()
    let release = (): void => undefined
    const f = s.make({
      ...s.w,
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
      ...s.w,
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
    const f = s.make({ ...s.w, json: () => ({ split: [], groups: [], pins: [] }) })
    await expect(s.action('meal.import_pdf').run({ pdf: 'JVBERg==' }, f.ctx)).rejects.toMatchObject(
      {
        message: 'AI reply missing split or meals',
      },
    )
  })

  it('answers adherence questions over the plan, the history and the week, as v0.1 sends them', async () => {
    const s = await setup()
    const f = s.make({ ...s.w, reply: () => ({ text: 'You skip eggs on Mondays.' }) })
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
    const ctx = s.make(s.w).ctx
    expect((await s.command('meal').run('', ctx)).text.split('\n').slice(0, 3)).toEqual([
      '**Meals — Wed** (2026-03-04) · 2/6 checked',
      '**Meal 1**',
      '⬜ Oats (1 cup)',
    ])
    expect((await s.command('check').run('oats', ctx)).text).toBe(
      '✅ Checked Oats (1 cup) for Wed.',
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

describe('the rollback export', () => {
  it('writes v0.1’s three files from the tables, which v0.1 reads back the same', async () => {
    const s = await setup()
    const f = s.make({ ...s.w, files: new Map() })
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(f.job)
    const text = (name: string) => new TextDecoder().decode(f.files.get(name))
    expect(parsePlan(text('meal-plan.json'))).toEqual(PLAN)
    expect(parseTracker(text('meal-tracker.json'))).toEqual(TRACKER)
    expect(parseHistory(text('meal-history.jsonl'))).toEqual(HISTORY)
  })

  it('writes nothing in shadow mode', async () => {
    const s = await setup()
    const f = s.make({ files: new Map() })
    expect(s.plugin.jobs.find((j) => j.name === 'meal.export')?.mode).toBe('write')
    await s.plugin.jobs.find((j) => j.name === 'meal.export')?.run(f.job)
    expect(f.files.size).toBe(0)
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
    await s.run('meal.check', { item: 'oats' }, s.w)
    await s.run('meal.end_day', {}, s.w)
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.join('\n')).not.toMatch(/Oats|Chicken|Vitamin|Push/)
  })
})
