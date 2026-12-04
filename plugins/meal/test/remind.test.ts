// The meal reminder (#782): the master's wants and nudge, `met` and `nudgeText` on synthetic
// rows in the tables' real shapes, and the pure text builder. No clock: the run's day is given.
import { masterProblems, MAX_NUDGE_TEXT_CHARS } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { PINS, todayCheck } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { mealPlugin } from '../server/index.ts'
import { fromLegacy } from '../server/plan.ts'
import { reminderText, untickedOf } from '../server/remind.ts'
import { checks } from '../server/schema.ts'
import { dueOn, type Entry } from '../server/week.ts'
import { seed } from './fixtures.ts'

/** The fixture's week of Monday 2026-03-02, on Wednesday. */
const WED = '2026-03-04'
const REMIND: { name: string; value: unknown } = { name: 'remindAt', value: '20:00' }

async function setup(wants: Record<string, unknown> = {}) {
  const plugin = mealPlugin()
  const db = testDb(plugin.migrations)
  const plan = await seed(db)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-04T20:00:00.000Z'),
    owner: { timeZone: 'UTC' },
    wants: { remindAt: '20:00', remindOptional: false, ...wants },
  })
  const knows = plugin.knows
  if (knows?.met === undefined || knows.nudgeText === undefined) throw new Error('no hooks')
  const met = (day: string, want = REMIND) => knows.met?.(want, day, ctx)
  const text = (day: string) => knows.nudgeText?.({ nudge: 'meal.unticked', key: day, day }, ctx)
  const idOf = (name: string) =>
    plan.foods.find((f) => f.text === name)?.id ?? plan.pins.find((p) => p.name === name)?.id ?? ''
  const tick = (name: string, done = true) =>
    ctx.db
      .insert(checks)
      .values({ day: 'Wed', item: idOf(name), done })
      .onConflictDoUpdate({ target: [checks.day, checks.item], set: { done } })
  const untick = (name: string) =>
    ctx.db.delete(checks).where(and(eq(checks.day, 'Wed'), eq(checks.item, idOf(name))))
  return { plugin, ctx, met, text, tick, untick }
}

describe('the meal master', () => {
  it('passes masterProblems; the nudge ships off and both wants ship as no goal', () => {
    const plugin = mealPlugin()
    const master = manifest.master
    if (master === undefined) throw new Error('no master')
    expect(
      masterProblems('meal', master, {
        actions: plugin.actions.map((a) => ({
          name: a.contract.name,
          mutates: a.contract.mutates,
        })),
        commands: plugin.commands.map((c) => c.command),
        events: plugin.events.map((e) => e.topic),
        active: true,
      }),
    ).toEqual([])
    expect(master.wants?.parse({})).toEqual({
      remindAt: null,
      remindOptional: false,
      trainingAt: null,
      trainingAskAfter: null,
      cheatDay: null,
    })
    expect(master.nudges?.map((n) => n.name)).toEqual(['meal.unticked', 'meal.training'])
    expect(master.nudges?.[1]).toMatchObject({
      startAt: { want: 'trainingAt' },
      resolveOn: { topic: 'meal.trained', want: 'trainingAt' },
    })
    expect(master.nudges?.[0]).toMatchObject({
      startAt: { want: 'remindAt' },
      resolveOn: { topic: 'meal.checked', want: 'remindAt' },
      window: 120,
    })
  })
})

describe('met', () => {
  it('is true for an ended day and for a complete day in progress, false with something unticked', async () => {
    const { met, tick, untick } = await setup()
    // Monday has a history record; Wednesday is in progress with Rice and Vitamin D ticked.
    expect(await met('2026-03-02')).toBe(true)
    expect(await met(WED)).toBe(false)
    await tick('Oats (1 cup)')
    await tick('Eggs (3)')
    expect(await met(WED)).toBe(false)
    await tick('Chicken (6 oz)')
    // Greens (optional) alone unticked: complete.
    expect(await met(WED)).toBe(true)
    // An unticked pin due that day counts.
    await untick('Vitamin D (1 cap)')
    expect(await met(WED)).toBe(false)
    await tick('Vitamin D (1 cap)')
    expect(await met(WED)).toBe(true)
    // A day the portal isn't on, another want, or no time set: false.
    expect(await met('2026-03-03')).toBe(false)
    expect(await met(WED, { name: 'remindOptional', value: true })).toBe(false)
    expect(await met(WED, { name: 'remindAt', value: null })).toBe(false)
  })
})

describe('nudgeText', () => {
  it('lists the unticked foods and due pins in list order, optional ones only when asked', async () => {
    const { text, untick } = await setup()
    await untick('Vitamin D (1 cap)')
    expect(await text(WED)).toBe(
      [
        '**Still unticked today** · 4 of 5 left',
        '- Oats (1 cup)',
        '- Eggs (3)',
        '- Chicken (6 oz)',
        'Pins: Vitamin D (1 cap)',
        '/check <food> ticks one; /meal shows the day.',
      ].join('\n'),
    )
    const optional = await setup({ remindOptional: true })
    expect(await optional.text(WED)).toContain('- Greens (optional)\n')
    expect(await optional.text(WED)).toContain('· 3 of 5 left')
  })

  it('before the 04:00 turn, a run on the calendar’s today is about the meal day still in progress', async () => {
    // Thursday 01:00 on the calendar; the meal day is still Wednesday, with Rice ticked.
    const plugin = mealPlugin()
    const db = testDb(plugin.migrations)
    await seed(db)
    const { ctx } = fakeContext({
      db,
      now: new Date('2026-03-05T01:00:00.000Z'),
      owner: { timeZone: 'UTC' },
      wants: { remindAt: '01:00', remindOptional: false },
    })
    const run = { nudge: 'meal.unticked', key: '2026-03-05', day: '2026-03-05' }
    expect(await plugin.knows?.met?.(REMIND, '2026-03-05', ctx)).toBe(false)
    expect(await plugin.knows?.nudgeText?.(run, ctx)).toContain('- Oats (1 cup)\n')
    // A past day is taken as it is: the day in progress by its own date.
    expect(await plugin.knows?.met?.(REMIND, WED, ctx)).toBe(false)
    expect(await plugin.knows?.nudgeText?.({ ...run, key: WED, day: WED }, ctx)).toContain(
      '- Oats (1 cup)\n',
    )
  })

  it("answers '' for an ended or complete day, null for a day the portal isn't on, and only for its nudge", async () => {
    const { ctx, plugin, text, tick } = await setup()
    expect(await text('2026-03-02')).toBe('')
    expect(await text('2026-03-03')).toBeNull()
    for (const name of ['Oats (1 cup)', 'Eggs (3)', 'Chicken (6 oz)']) await tick(name)
    expect(await text(WED)).toBe('')
    expect(await plugin.knows?.nudgeText?.({ nudge: 'meal.other', key: WED, day: WED }, ctx)).toBe(
      null,
    )
  })
})

describe('meal.today_check (#1419)', () => {
  it('is logged once anything is logged today, and allTicked once every item that isn’t optional is', async () => {
    const plugin = mealPlugin()
    const db = testDb(plugin.migrations)
    const plan = await seed(db)
    const check = plugin.actions.find((a) => a.contract.name === 'meal.today_check')
    if (check === undefined) throw new Error('no meal.today_check')
    expect(check.contract).toMatchObject({ check: true, tool: false, mutates: false })
    const ask = async (now = '2026-03-04T20:00:00.000Z') =>
      todayCheck.output.parse(
        await check.run(
          {},
          fakeContext({ db, now: new Date(now), owner: { timeZone: 'UTC' } }).ctx,
        ),
      )
    const idOf = (name: string) =>
      plan.foods.find((f) => f.text === name)?.id ?? plan.pins.find((p) => p.name === name)?.id
    const tick = (name: string) =>
      db.insert(checks).values({
        day: 'Wed',
        item: idOf(name) ?? '',
        done: true,
        checkedAt: '2026-03-04T08:00:00',
      })
    // Wednesday, the meal day in progress, with nothing on it yet.
    await db.delete(checks).where(eq(checks.day, 'Wed'))
    expect(await ask()).toEqual({ logged: false, allTicked: false })
    await tick('Oats (1 cup)')
    expect(await ask()).toEqual({ logged: true, allTicked: false })
    for (const name of ['Eggs (3)', 'Chicken (6 oz)', 'Rice (1 cup)']) await tick(name)
    // The pin due on Wednesday counts too.
    expect((await ask()).allTicked).toBe(false)
    await tick('Vitamin D (1 cap)')
    // Greens (optional) alone unticked: every item that isn't optional is.
    expect(await ask()).toEqual({ logged: true, allTicked: true })
    // An ended day stands by its record, not by having ended: Monday's had everything ticked.
    expect(await ask('2026-03-02T20:00:00.000Z')).toEqual({ logged: true, allTicked: true })
  })
})

describe('the text builder', () => {
  const entries = (foods: string[], pins: string[] = []): Entry[] =>
    dueOn(
      fromLegacy(
        {
          split: [],
          groups: [{ name: 'List', items: foods }],
          pins: pins.map((name) => ({ name, days: ['Wed'] })),
        },
        null,
      ),
      '2026-03-02',
      'Wed',
    )

  it('counts non-optional entries and keeps the list in order', () => {
    const due = entries(
      ['rice (200 g)', 'greens (optional)', 'chicken (150 g)'],
      ['fish oil (2 caps)'],
    )
    const done = new Set([due[2]?.id ?? ''])
    expect(untickedOf(due, done, false)).toMatchObject({ left: 2, of: 3 })
    expect(untickedOf(due, done, false).foods.map((e) => e.text)).toEqual(['rice (200 g)'])
    expect(untickedOf(due, done, true).foods.map((e) => e.text)).toEqual([
      'rice (200 g)',
      'greens (optional)',
    ])
    expect(untickedOf(due, done, false).pins.map((e) => e.text)).toEqual(['fish oil (2 caps)'])
    expect(due.find((e) => e.group === PINS)?.pin).toBe(true)
  })

  it('stays within the limit for a long plan and says how many more', () => {
    const foods = Array.from({ length: 60 }, (_, i) => `food ${String(i + 1)} (100 g)`)
    const u = untickedOf(entries(foods, ['fish oil (2 caps)']), new Set(), false)
    const text = reminderText(u)
    expect(text.length).toBeLessThanOrEqual(MAX_NUDGE_TEXT_CHARS)
    expect(text).toMatch(/^\*\*Still unticked today\*\* · 61 of 61 left\n- food 1 \(100 g\)\n/)
    const more = /… and (\d+) more\n/.exec(text)
    const shown = text.split('\n').filter((l) => l.startsWith('- ')).length
    expect(more).not.toBeNull()
    // Every entry is either listed or counted: the pins line went with the cut.
    expect(shown + Number(more?.[1])).toBe(61)
    expect(text).not.toContain('Pins:')
    expect(text.endsWith('/check <food> ticks one; /meal shows the day.')).toBe(true)
  })
})
