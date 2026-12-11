// The day's training: meal.train from chat words, the question meal.check adds late in the day,
// and the `meal.training` nudge's `met` and text. Synthetic plan (fixtures.ts): the split is Push,
// Pull, Legs, Rest; Wednesday 2026-03-04 is in progress with Push logged.
import type { ActionImpl } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { check, dashboard, today } from '../contract.ts'
import { mealPlugin } from '../server/index.ts'
import { state } from '../server/schema.ts'
import { pastTime, trainingFrom } from '../server/training.ts'
import { seed } from './fixtures.ts'

const WED = '2026-03-04'
const AT = (hhmm: string) => new Date(`${WED}T${hhmm}:00.000Z`)

async function setup() {
  const plugin = mealPlugin()
  const db = testDb(plugin.migrations)
  await seed(db)
  const make = (o: FakeContextOptions = {}) =>
    fakeContext({ now: AT('18:00'), db, owner: { timeZone: 'UTC' }, ...o })
  const action = (name: string): ActionImpl => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return a
  }
  const run = async (name: string, input: object, o: FakeContextOptions = {}) => {
    const f = make(o)
    const out = await action(name).run(action(name).contract.input.parse(input), f.ctx)
    return { out, emitted: f.emitted }
  }
  return { plugin, db, make, run }
}

describe('meal.train', () => {
  it('logs split days from the words said, in the split’s order, and sends meal.trained', async () => {
    const s = await setup()
    const { out, emitted } = await s.run('meal.train', { split: ['legs day', 'pull'] })
    expect(out).toEqual({
      ok: true,
      result: 'Logged Pull + Legs for Wed 2026-03-04.',
      trained: ['Pull', 'Legs'],
    })
    expect(emitted.filter((e) => e.topic === 'meal.trained').map((e) => e.payload)).toEqual([
      { date: WED, day: 'Wed', logged: true, rest: false, at: AT('18:00').toISOString() },
    ])
    const d = dashboard.output.parse((await s.run('meal.dashboard', {})).out)
    expect(d.trained).toEqual(['Pull', 'Legs'])
    // Push was logged before and is taken off the day, so its chip goes off with it.
    expect(d.split.filter((c) => c.on).map((c) => c.name)).toEqual(['Pull', 'Legs'])
    expect(today.output.parse((await s.run('meal.today', {})).out).trained).toEqual([
      'Pull',
      'Legs',
    ])
  })

  it('keeps the training a tick in the same turn logged (the tick never writes the state back)', async () => {
    const s = await setup()
    const [checked, trained] = await Promise.all([
      s.run('meal.check', { item: 'eggs' }),
      s.run('meal.train', { split: ['pull'] }),
    ])
    expect(checked.out).toMatchObject({ ok: true })
    expect(trained.out).toMatchObject({ trained: ['Pull'] })
    const d = dashboard.output.parse((await s.run('meal.dashboard', {})).out)
    expect(d.trained).toEqual(['Pull'])
  })

  it('takes a rest word as Rest, and refuses a name that fits no split day', async () => {
    const s = await setup()
    const rest = await s.run('meal.train', { split: ['day off'] })
    expect(rest.out).toMatchObject({ trained: ['Rest'] })
    expect(rest.emitted.find((e) => e.topic === 'meal.trained')?.payload).toMatchObject({
      rest: true,
    })
    await expect(s.run('meal.train', { split: ['cardio'] })).rejects.toMatchObject({
      code: 'not_found',
      message: 'No split day matches "cardio". The split: Push, Pull, Legs, Rest.',
    })
    // With no split at all, Rest is still a choice and other names are kept as said.
    expect(trainingFrom(['rest', 'Swim'], [])).toEqual(['Rest', 'Swim'])
    expect(() => trainingFrom(['chest'], ['Chest & Calves', 'Chest & Arms'])).toThrow(
      /fits more than one/,
    )
    expect(trainingFrom(['back'], ['Back & Traps', 'Arms'])).toEqual(['Back & Traps'])
  })
})

describe('the training question on meal.check', () => {
  const wants = { trainingAskAfter: '17:00' }

  it('asks once a day from the time set while nothing is logged, and never before it', async () => {
    const s = await setup()
    await s.db.update(state).set({ trained: [] }).where(eq(state.id, 1))
    const tick = async (item: string, now: Date) =>
      check.output.parse((await s.run('meal.check', { item }, { now, wants })).out)
    expect((await tick('oats', AT('16:59'))).ask).toBeUndefined()
    const late = await tick('eggs', AT('17:00'))
    expect(late.ask).toMatch(/^The day's training isn't logged yet\./)
    expect(late.ask).toContain('(Push, Pull, Legs, Rest)')
    expect((await tick('chicken', AT('19:00'))).ask).toBeUndefined()
  })

  it('stays quiet when training is logged or no time is set', async () => {
    const s = await setup()
    // The fixture has Push logged for Wednesday.
    const logged = await s.run('meal.check', { item: 'oats' }, { now: AT('20:00'), wants })
    expect(check.output.parse(logged.out).ask).toBeUndefined()
    await s.db.update(state).set({ trained: [] }).where(eq(state.id, 1))
    const unset = await s.run('meal.check', { item: 'eggs' }, { now: AT('20:00') })
    expect(check.output.parse(unset.out).ask).toBeUndefined()
  })

  it('counts the hours after midnight as the same meal day, up to the 04:00 turn', () => {
    expect(pastTime(new Date('2026-03-05T01:00:00Z'), 'UTC', '17:00')).toBe(true)
    expect(pastTime(new Date('2026-03-05T04:30:00Z'), 'UTC', '17:00')).toBe(false)
    expect(pastTime(AT('16:00'), 'UTC', '17:00')).toBe(false)
  })
})

describe('the meal.training nudge', () => {
  const WANT = { name: 'trainingAt', value: '21:00' }

  it('asks with the split listed while nothing is logged, and goes quiet once it is', async () => {
    const s = await setup()
    const { ctx } = s.make({ now: AT('21:00') })
    const knows = s.plugin.knows
    const met = () => knows?.met?.(WANT, WED, ctx)
    const text = () => knows?.nudgeText?.({ nudge: 'meal.training', key: WED, day: WED }, ctx)
    expect(await met()).toBe(true)
    expect(await text()).toBe('')
    await s.db.update(state).set({ trained: [] }).where(eq(state.id, 1))
    expect(await met()).toBe(false)
    expect(await text()).toBe(
      "**Did you hit the gym today?** Push · Pull · Legs · Rest\nReply with the day you trained, or Rest, and I'll log it.",
    )
    // Monday ended with its history record: nothing to ask.
    expect(await knows?.met?.(WANT, '2026-03-02', ctx)).toBe(true)
  })
})
