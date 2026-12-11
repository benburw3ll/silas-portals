// Extra food (#1344): logging it, the fail day it makes when the day ends, a past day's, the
// counts meal.extras answers with, and /extra. Synthetic foods only.
import { ActionError, type ActionImpl } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import {
  dashboard as dashboardContract,
  extrasRead,
  recent as recentContract,
  today as todayContract,
} from '../contract.ts'
import { eatenAtOn, recordWithExtras } from '../server/extras.ts'
import { mealPlugin } from '../server/index.ts'
import { extras, failDays, history } from '../server/schema.ts'
import { seed } from './fixtures.ts'

// Wednesday 2026-03-04, 18:00 UTC; the owner is in UTC. Monday ended perfect.
const NOW = new Date('2026-03-04T18:00:00.000Z')
const at = (time: string) => ({ now: new Date(`2026-03-04T${time}:00.000Z`) })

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
  /** Runs an action on the shared context, or at another moment with `o`. */
  const run = async (name: string, input: object = {}, o?: FakeContextOptions) =>
    await action(name).run(
      action(name).contract.input.parse(input),
      o === undefined ? f.ctx : fakeContext({ now: NOW, db, ...o }).ctx,
    )
  const add = async (input: object, o?: FakeContextOptions) =>
    (await run('meal.add_extra', input, o)) as {
      result: string
      id: string
      date: string
      extras: number
      failed: boolean
    }
  const sent = (topic: string) => f.emitted.filter((e) => e.topic === topic).map((e) => e.payload)
  return { plugin, db, f, action, run, add, sent }
}

describe('extra food on the day in progress', () => {
  it('is listed, and End day makes the day a fail day with the extras in its record', async () => {
    const s = await setup()
    // Everything due ticked: without the extra, Wednesday would be perfect.
    for (const item of ['oats', 'eggs', 'chicken']) await s.run('meal.check', { item })
    const input = { food: '  Zorbulon   cookies (2) ', reason: 'craving' }
    expect(await s.action('meal.add_extra').describe?.(input, s.f.ctx)).toBe(
      'Log "Zorbulon cookies (2)" as extra food on Wed 2026-03-04 (craving)',
    )
    const first = await s.add(input)
    expect(first).toMatchObject({
      result:
        'Logged Zorbulon cookies (2) as extra food for Wed 2026-03-04. Wed 2026-03-04 counts as a fail day when it ends.',
      date: '2026-03-04',
      extras: 1,
      failed: false,
    })
    // Eaten earlier, said later; a time still to come is refused.
    await s.add({ food: 'Frobnut bar', time: '13:30' }, at('18:05'))
    await expect(s.add({ food: 'Wibble cake', time: '23:00' })).rejects.toThrow(ActionError)

    const listed = [
      { id: first.id, food: 'Zorbulon cookies (2)', reason: 'craving', time: '18:00' },
      { food: 'Frobnut bar', reason: null, time: '13:30' },
    ]
    const dash = dashboardContract.output.parse(await s.run('meal.dashboard'))
    expect(dash).toMatchObject({ failed: false, failDays: 0, extras: listed })
    expect(todayContract.output.parse(await s.run('meal.today')).extras).toMatchObject(listed)
    expect(await s.plugin.knows?.dailyLine('2026-03-04', s.f.ctx)).toBe(
      '5 of 5 meal items checked off. 2 extra foods.',
    )
    // The event carries the id and the day, never the food; no fail day until the day ends.
    expect(s.sent('meal.extraLogged')).toEqual([
      { extraId: first.id, date: '2026-03-04', day: 'Wed', logged: true, at: NOW.toISOString() },
    ])
    expect(s.sent('meal.dayFailed')).toEqual([])

    expect(await s.run('meal.end_day')).toMatchObject({
      result: 'Ended Wed: 5 of 5 foods. A fail day: 2 extra foods. Now on Thu.',
    })
    const record = (await s.db.select().from(history)).at(-1)?.record as Record<string, unknown>
    expect(record).toMatchObject({
      date: '2026-03-04',
      perfect: false,
      failed: true,
      extras: [
        { food: 'Zorbulon cookies (2)', reason: 'craving', at: '2026-03-04T18:00:00' },
        { food: 'Frobnut bar', reason: null, at: '2026-03-04T13:30:00' },
      ],
    })
    expect(Object.keys(record).slice(-3)).toEqual(['failed', 'extras', 'items'])
    expect((await s.db.select().from(failDays)).map((r) => r.date)).toEqual(['2026-03-04'])
    expect(s.sent('meal.dayFailed')).toMatchObject([
      { date: '2026-03-04', day: 'Wed', failed: true },
    ])
    expect(await s.plugin.knows?.dailyLine('2026-03-04', s.f.ctx)).toBe(
      '5 of 5 meal items checked off. 2 extra foods. A fail day.',
    )
  })

  it('removing the only extra leaves the day no fail day', async () => {
    const s = await setup()
    const { id } = await s.add({ food: 'Glimmer chips' })
    expect(await s.action('meal.remove_extra').describe?.({ id }, s.f.ctx)).toBe(
      'Remove "Glimmer chips" from the extra food of Wed 2026-03-04',
    )
    expect(await s.run('meal.remove_extra', { id })).toMatchObject({
      result:
        "Removed Glimmer chips from Wed 2026-03-04's extra food. Wed 2026-03-04 no longer ends as a fail day.",
      extras: 0,
    })
    expect(s.sent('meal.extraLogged')).toMatchObject([{ logged: true }, { logged: false }])
    // Gone: nothing to name, and nothing to remove.
    expect(await s.action('meal.remove_extra').describe?.({ id }, s.f.ctx)).toBeNull()
    await expect(s.run('meal.remove_extra', { id })).rejects.toThrow('No extra food with that id.')
    await s.run('meal.end_day')
    expect(await s.db.select().from(failDays)).toEqual([])
    expect((await s.db.select().from(history)).at(-1)?.record).not.toHaveProperty('extras')
  })

  it('the 04:00 turn logs a day with an extra and no tick, as a fail day', async () => {
    const s = await setup()
    await s.run('meal.end_day')
    // Thursday: nothing ticked, one extra. Saturday's first read turns the days over.
    await s.add({ food: 'Quibble pie (1 slice)', reason: 'social' })
    const sat = { now: new Date('2026-03-07T10:00:00.000Z') }
    const r = recentContract.output.parse(await s.run('meal.recent', {}, sat))
    const thu = r.days.find((d) => d.date === '2026-03-05')
    expect(thu).toMatchObject({
      state: 'failed',
      extras: [{ food: 'Quibble pie (1 slice)', reason: 'social', time: '18:00' }],
    })
    expect((await s.db.select().from(history)).at(-1)?.record).toMatchObject({
      date: '2026-03-05',
      auto: true,
      failed: true,
      doneCount: 0,
      extras: [{ food: 'Quibble pie (1 slice)' }],
    })
    expect((await s.db.select().from(failDays)).map((d) => d.date)).toEqual(['2026-03-05'])
  })
})

describe('extra food on a day already ended', () => {
  it('makes that day a fail day at once, never perfect; removing it leaves the fail day', async () => {
    const s = await setup()
    const dash = async () => dashboardContract.output.parse(await s.run('meal.dashboard'))
    expect(await dash()).toMatchObject({ streak: 2, failDays: 0 })
    const monday = await s.add({ food: 'Wibble cake (1 slice)', date: '2026-03-02' })
    expect(monday).toMatchObject({
      result:
        'Logged Wibble cake (1 slice) as extra food for Mon 2026-03-02. Mon 2026-03-02 is a fail day now.',
      extras: 1,
      failed: true,
    })
    const record = async () => (await s.db.select().from(history))[0]?.record as object
    // No time said for a past day: none is kept.
    expect(await record()).toMatchObject({
      date: '2026-03-02',
      perfect: false,
      failed: true,
      extras: [{ food: 'Wibble cake (1 slice)', reason: null, at: null }],
    })
    expect(await dash()).toMatchObject({ streak: 1, failed: false, failDays: 1, extras: [] })
    expect(s.sent('meal.dayFailed')).toMatchObject([{ date: '2026-03-02', failed: true }])

    expect(await s.run('meal.remove_extra', { id: monday.id })).toMatchObject({
      result:
        "Removed Wibble cake (1 slice) from Mon 2026-03-02's extra food. Mon 2026-03-02 stays a fail day until that is taken back.",
    })
    expect(await record()).toMatchObject({ failed: true })
    expect(await record()).not.toHaveProperty('extras')
    // A day that hasn't come is refused, and nothing is kept.
    await expect(s.add({ food: 'Frobnut bar', date: '2026-03-09' })).rejects.toThrow(
      "hasn't come yet",
    )
    expect(await s.db.select().from(extras)).toEqual([])
  })
})

describe('a time said with no date', () => {
  it('from before End day goes on the day that was ended, a fail day at once', async () => {
    const s = await setup()
    for (const item of ['oats', 'eggs', 'chicken']) await s.run('meal.check', { item })
    // Wednesday ended perfect at 18:00; Thursday is in progress, a day ahead of the clock.
    await s.run('meal.end_day')
    const input = { food: 'Wibble cake', time: '15:00' }
    expect(await s.action('meal.add_extra').describe?.(input, s.f.ctx)).toBe(
      'Log "Wibble cake" as extra food on Wed 2026-03-04 (at 15:00)',
    )
    expect(await s.add(input, at('18:30'))).toMatchObject({
      result:
        'Logged Wibble cake as extra food for Wed 2026-03-04. Wed 2026-03-04 is a fail day now.',
      date: '2026-03-04',
      failed: true,
    })
    expect((await s.db.select().from(history)).at(-1)?.record).toMatchObject({
      date: '2026-03-04',
      perfect: false,
      failed: true,
      extras: [{ food: 'Wibble cake', at: '2026-03-04T15:00:00' }],
    })
    // One eaten after the day was ended counts on the day in progress.
    expect(await s.add({ food: 'Frobnut bar', time: '18:15' }, at('18:30'))).toMatchObject({
      date: '2026-03-05',
      failed: false,
    })
  })

  it('before 04:00, said the day after, goes on the meal day before', async () => {
    const s = await setup()
    // 18:00 on Wednesday: 01:30 was last night, which Tuesday's meal day ran through.
    expect(await s.add({ food: 'Glimmer chips', time: '01:30' })).toMatchObject({
      result:
        'Logged Glimmer chips as extra food for Tue 2026-03-03. Tue 2026-03-03 is a fail day now.',
      date: '2026-03-03',
    })
    const [row] = await s.db.select().from(extras)
    expect(row).toMatchObject({ day: '2026-03-03', eatenAt: '2026-03-04T01:30:00.000Z' })
    // Tuesday was a perfect day: it left the streak with the fail day.
    expect(await s.run('meal.dashboard')).toMatchObject({ streak: 0, failDays: 1 })
  })
})

describe('meal.extras', () => {
  it('lists the extras newest first, with counts by reason, weekday and hour', async () => {
    const s = await setup()
    await s.add({ food: 'Zorbulon cookies', date: '2026-03-02', time: '21:15', reason: 'bored' })
    await s.add(
      { food: 'Frobnut bar', date: '2026-03-03', time: '21:40', reason: 'bored' },
      at('18:01'),
    )
    // Half past one at night still counts on Tuesday's meal day.
    await s.add({ food: 'Glimmer chips', date: '2026-03-03', time: '01:30' }, at('18:02'))
    await s.add({ food: 'Quibble pie' }, at('18:03'))
    const all = extrasRead.output.parse(await s.run('meal.extras'))
    expect(all).toMatchObject({
      today: '2026-03-04',
      days: 30,
      count: 4,
      daysWithExtras: 3,
      more: 0,
      reasons: [
        { reason: 'bored', count: 2 },
        { reason: 'none', count: 2 },
      ],
      hours: [
        { hour: 1, count: 1 },
        { hour: 18, count: 1 },
        { hour: 21, count: 2 },
      ],
    })
    expect(all.weekdays.filter((w) => w.count > 0)).toEqual([
      { day: 'Mon', count: 1 },
      { day: 'Tue', count: 2 },
      { day: 'Wed', count: 1 },
    ])
    expect(all.extras.map((e) => `${e.day} ${e.date} ${e.food} ${String(e.time)}`)).toEqual([
      'Wed 2026-03-04 Quibble pie 18:03',
      'Tue 2026-03-03 Glimmer chips 01:30',
      'Tue 2026-03-03 Frobnut bar 21:40',
      'Mon 2026-03-02 Zorbulon cookies 21:15',
    ])
    // The window: today and the day before.
    expect(await s.run('meal.extras', { days: 2 })).toMatchObject({ count: 3, daysWithExtras: 2 })
  })
})

describe('/extra', () => {
  it('logs a food on the meal day, and lists the day’s when sent alone', async () => {
    const s = await setup()
    const command = s.plugin.commands.find((c) => c.command === 'extra')
    if (command === undefined) throw new Error('no /extra')
    expect((await command.run('', s.f.ctx)).text).toBe(
      'No extra food logged for Wed (2026-03-04). /extra <food> logs one.',
    )
    expect((await command.run(' Frobnut  bar ', s.f.ctx)).text).toBe(
      '➕ Logged Frobnut bar as extra food for Wed 2026-03-04. Wed 2026-03-04 counts as a fail day when it ends.',
    )
    expect((await command.run('', s.f.ctx)).text).toBe(
      '**Extra food — Wed** (2026-03-04)\n• Frobnut bar · 18:00',
    )
  })
})

describe('the cheat meal', () => {
  const ON_WED = { wants: { cheatDay: 'Wed' } }

  it('on its weekday never makes the day a fail day, and the day can still be perfect', async () => {
    const s = await setup()
    for (const item of ['oats', 'eggs', 'chicken', 'vitamin', 'fish']) {
      await s.run('meal.check', { item }).catch(() => undefined)
    }
    expect(await s.add({ food: 'Zorbulon stew' }, ON_WED)).toMatchObject({
      result:
        "Logged Zorbulon stew as the cheat meal for Wed 2026-03-04. It doesn't count against Wed 2026-03-04.",
      failed: false,
      cheat: true,
    })
    expect(await s.run('meal.end_day')).toMatchObject({
      result: 'Ended Wed: a perfect day, 3 in a row. Now on Thu.',
    })
    expect(await s.db.select().from(failDays)).toEqual([])
    expect((await s.db.select().from(history)).at(-1)?.record).toMatchObject({
      perfect: true,
      extras: [{ food: 'Zorbulon stew', cheat: true }],
    })
    expect(await s.plugin.knows?.dailyLine('2026-03-04', s.f.ctx)).toBe(
      '5 of 5 meal items checked off. A cheat meal.',
    )
    // Said by the owner, whatever the weekday: cheat wins over the setting both ways.
    expect(await s.add({ food: 'Frobnut bar', cheat: false }, ON_WED)).toMatchObject({
      cheat: false,
    })
  })

  it('a past extra turned into the cheat meal takes the fail day back, and turned back puts it on', async () => {
    const s = await setup()
    const { id } = await s.add({ food: 'Wibble cake', date: '2026-03-02' })
    expect((await s.db.select().from(failDays)).map((r) => r.date)).toEqual(['2026-03-02'])
    expect(await s.run('meal.mark_cheat', { id, cheat: true })).toMatchObject({
      result: "Wibble cake is the cheat meal now. Mon 2026-03-02 isn't a fail day.",
      failed: false,
    })
    expect(await s.db.select().from(failDays)).toEqual([])
    expect((await s.db.select().from(history))[0]?.record).toMatchObject({
      perfect: true,
      extras: [{ food: 'Wibble cake', cheat: true }],
    })
    expect(await s.run('meal.mark_cheat', { id, cheat: false })).toMatchObject({ failed: true })
    expect((await s.db.select().from(failDays)).map((r) => r.date)).toEqual(['2026-03-02'])
    // A day the owner marked stays a fail day, and one they took back stays taken back.
    await s.run('meal.fail_day', { failed: false, date: '2026-03-02' })
    await s.add({ food: 'Frobnut bar', date: '2026-03-02', cheat: true })
    expect(await s.run('meal.mark_cheat', { id, cheat: true })).toMatchObject({ failed: false })
    await s.run('meal.fail_day', { failed: true, date: '2026-03-02' })
    await s.run('meal.mark_cheat', { id, cheat: false })
    expect(await s.run('meal.mark_cheat', { id, cheat: true })).toMatchObject({ failed: true })
  })
})

describe('the estimate', () => {
  const cookies = { name: 'zorbulon cookie', amount: 2, kcalEach: 200 }

  it('splits the words into foods with calories, and the same words again need no AI', async () => {
    const s = await setup()
    // A minute apart: logged in the same millisecond, two extras sort by their random ids.
    await s.add({ food: '2 zorbulon cookies' }, at('17:58'))
    await s.add({ food: 'skipped the wibble class' }, at('17:59'))
    const asked: unknown[] = []
    const json = (request: { messages: readonly { content: unknown }[] }) => {
      asked.push(JSON.parse(String(request.messages[0]?.content)))
      // Newest first: the one that names no food gets none.
      return {
        entries: [
          { n: 0, foods: [] },
          { n: 1, foods: [cookies] },
        ],
      }
    }
    expect(await s.run('meal.estimate_extras', {}, { json })).toEqual({ ok: true, estimated: 2 })
    await s.add({ food: '2 Zorbulon Cookies' })
    expect(await s.run('meal.estimate_extras', {}, { json })).toEqual({ ok: true, estimated: 1 })
    expect(asked).toEqual([
      [
        { n: 0, text: 'skipped the wibble class' },
        { n: 1, text: '2 zorbulon cookies' },
      ],
    ])
    const read = extrasRead.output.parse(await s.run('meal.extras', { days: 30 }))
    expect(read.extras.map((e) => e.kcal)).toEqual([400, 0, 400])
    expect(read.foods).toEqual([{ name: 'zorbulon cookie', count: 2, kcal: 800 }])
    expect(read.weeks.at(-1)).toMatchObject({
      week: '2026-03-02',
      extraKcal: 800,
      cheatKcal: 0,
      unestimated: 0,
    })
    expect(await s.plugin.knows?.dailyLine('2026-03-04', s.f.ctx)).toMatch(
      /3 extra foods, about 800 calories\.$/,
    )
  })

  it('that fails leaves the words as they were, for the next one', async () => {
    const s = await setup()
    await s.add({ food: '2 zorbulon cookies' })
    await expect(s.run('meal.estimate_extras')).rejects.toThrow()
    expect(await s.db.select().from(extras)).toMatchObject([
      { food: '2 zorbulon cookies', foods: null },
    ])
    const json = () => ({ entries: [{ n: 0, foods: [cookies] }] })
    expect(await s.run('meal.estimate_extras', {}, { json })).toEqual({ ok: true, estimated: 1 })
  })
})

describe('the times and the record', () => {
  it('a time is taken on the owner’s clock, and before 04:00 on the next calendar day', () => {
    const zone = 'America/New_York'
    expect(eatenAtOn('2026-03-04', '20:15', zone).toISOString()).toBe('2026-03-05T01:15:00.000Z')
    expect(eatenAtOn('2026-03-04', '01:30', zone).toISOString()).toBe('2026-03-05T06:30:00.000Z')
    // The night the clocks go forward: 03:30 on the 8th is already summer time.
    expect(eatenAtOn('2026-03-07', '03:30', zone).toISOString()).toBe('2026-03-08T07:30:00.000Z')
  })

  it('a record gets its extras before its items, and loses them with none left', () => {
    const one = [{ food: 'Frobnut bar', reason: null, at: null }]
    const withOne = recordWithExtras({ date: '2026-03-02', failed: true, items: [] }, one)
    expect(Object.keys(withOne)).toEqual(['date', 'failed', 'extras', 'items'])
    expect(recordWithExtras(withOne, [])).toEqual({ date: '2026-03-02', failed: true, items: [] })
    // A v0.1 line with no items gets them last.
    expect(Object.keys(recordWithExtras({ date: '2026-03-02' }, one))).toEqual(['date', 'extras'])
  })
})
