// The nudges the portals ship: the weigh-in lock nudge (#490) and the meal reminder (#782) on
// core's engine with a fake clock and the example's stand-in lights (never the lights portal),
// the kill switch's setting, and `cli nudges release`. Synthetic portals, rooms, weights, foods
// and an invented time only.
import { defineAction, defineManifest, definePlugin, implement, SDK_API_VERSION } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { fakeLights } from '../../../plugins/example/server/lights.ts'
import { cue, lock, unlock, unlockAll } from '../../../plugins/hue/contract.ts'
import { mealPlugin } from '../../../plugins/meal/server/index.ts'
import { weightPlugin } from '../../../plugins/weight/server/index.ts'
import { startCore } from '../src/core.ts'
import { nudgeOutcomes, nudges } from '../src/db/schema/core.ts'
import {
  NudgeSettingsStore,
  releaseActionFits,
  stepActionFits,
  STEP_INPUTS,
} from '../src/nudges/settings.ts'
import { withDatabase } from '../src/ops/database.ts'
import { releaseLocks } from '../src/ops/nudges.ts'
import { examplePlugin, tempHome, testApp, testConfig } from './helpers.ts'

const DAY = '2030-01-02'
let clock = new Date(`${DAY}T07:00:00.000Z`)
const at = (hhmm: string) => {
  clock = new Date(`${DAY}T${hhmm}:00.000Z`)
}

/** A stand-in kill switch: records each call, answers a count. */
const released: unknown[] = []
const zorbLights = definePlugin({
  manifest: defineManifest({
    id: 'zorblights',
    name: 'Zorblights',
    version: '0.1.0',
    description: 'A test portal with a kill switch.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(
      defineAction({
        name: 'zorblights.releaseAll',
        description: 'Ends every stand-in lock.',
        input: z.object({}),
        output: z.object({ released: z.int().min(0) }),
        mutates: true,
        tool: false,
      }),
      (input) => {
        released.push(input)
        return { released: 2 }
      },
    ),
  ],
})

beforeEach(() => {
  fakeLights.reset()
  released.length = 0
  at('07:00')
})

describe('the weigh-in nudge', () => {
  const setup = async () => {
    const weight = weightPlugin()
    const t = await testApp({ plugins: [examplePlugin, weight], nudges: true, now: () => clock })
    await t.nudgeSettings?.update(
      { lockAction: 'example.fakeLock', unlockAction: 'example.fakeUnlock' },
      stepActionFits(t.host),
      clock,
    )
    await t.masters.update(examplePlugin, { may: { 'example.fakeLock': 'auto' } })
    const row = async () =>
      (await t.db.orm.select().from(nudges).where(eq(nudges.name, 'weight.weighIn')))[0]
    return { t, weight, row }
  }

  it('ships off: with only its time set, nothing starts and nothing locks', async () => {
    const { t, weight, row } = await setup()
    await t.masters.update(weight, { wants: { weighInBy: '07:30' } })
    at('07:30')
    await t.nudges?.tick()
    expect(await row()).toBeUndefined()
    expect(fakeLights.calls).toEqual([])
    // On, with its lock still off: it starts, and still locks nothing.
    await t.masters.update(weight, { nudges: { 'weight.weighIn': { on: true } } })
    await t.nudges?.tick()
    expect(await row()).toMatchObject({ state: 'open', lockOpen: false })
    expect(fakeLights.calls).toEqual([])
  })

  it('locks at its time and ends with acted when weight.logged arrives for that day', async () => {
    const { t, weight, row } = await setup()
    await t.masters.update(weight, {
      wants: { weighInBy: '07:30' },
      nudges: { 'weight.weighIn': { on: true, lock: { on: true, room: '1' } } },
    })
    await t.nudges?.tick()
    expect(fakeLights.calls).toEqual([])
    at('07:30')
    await t.nudges?.tick()
    expect(fakeLights.calls).toEqual([
      {
        action: 'lock',
        input: { room: '1', key: `weight.weighIn:${DAY}`, fadeMinutes: 10, colour: '#ff0000' },
      },
    ])
    expect(await row()).toMatchObject({ day: DAY, state: 'open', lockOpen: true })
    at('07:41')
    expect((await t.host.call('weight.log', { weight: 123.4 })).ok).toBe(true)
    await vi.waitFor(async () => {
      expect(await row()).toMatchObject({ state: 'ended', outcome: 'acted', endedBy: 'event' })
    })
    expect(fakeLights.calls.at(-1)).toEqual({
      action: 'unlock',
      input: { key: `weight.weighIn:${DAY}` },
    })
  })
})

describe('the meal reminder', () => {
  /** The reminder's tracked outcome row for the day (#146): what the outcome stats count. */
  const outcomeOf = async (t: { db: { orm: Awaited<ReturnType<typeof testApp>>['db']['orm'] } }) =>
    (await t.db.orm.select().from(nudgeOutcomes).where(eq(nudgeOutcomes.name, 'meal.unticked')))[0]
  const FOODS = ['oats (80 g)', 'eggs (3)', 'rice (200 g)', 'chicken (150 g)']
  const setup = async (remindAt = '20:00') => {
    const meal = mealPlugin()
    const t = await testApp({ plugins: [examplePlugin, meal], nudges: true, now: () => clock })
    await t.telegramStore.update({ mode: 'on', chatId: 7 })
    await t.masters.update(meal, {
      wants: { remindAt },
      nudges: { 'meal.unticked': { on: true } },
    })
    // A synthetic plan: four foods in two meals and a pin due every day.
    const made = await t.host.call('meal.change_plan', {
      changes: [
        { op: 'add_group', group: 'Meal 1' },
        { op: 'add_item', group: 'Meal 1', text: FOODS[0] },
        { op: 'add_item', group: 'Meal 1', text: FOODS[1] },
        { op: 'add_group', group: 'Meal 2' },
        { op: 'add_item', group: 'Meal 2', text: FOODS[2] },
        { op: 'add_item', group: 'Meal 2', text: FOODS[3] },
        { op: 'add_pin', text: 'fish oil (2 caps)', everyDays: 1 },
      ],
    })
    expect(made.ok).toBe(true)
    const check = async (item: string) => {
      expect((await t.host.call('meal.check', { item })).ok).toBe(true)
    }
    const row = async () =>
      (await t.db.orm.select().from(nudges).where(eq(nudges.name, 'meal.unticked')))[0]
    const sent = () => t.fakeTelegram.delivered
    return { t, check, row, sent }
  }

  it('names what is still unticked at the time set, and ends acted when the day completes', async () => {
    const { t, check, row, sent } = await setup()
    await check('oats')
    await check('eggs')
    at('19:59')
    await t.nudges?.tick()
    expect(await row()).toBeUndefined()
    at('20:00')
    await t.nudges?.tick()
    expect(await row()).toMatchObject({ day: DAY, state: 'open', step: 1 })
    expect(sent()).toHaveLength(1)
    const text = sent()[0]?.text ?? ''
    expect(text).toContain('3 of 5 left')
    expect(text).toContain('rice (200 g)')
    expect(text).toContain('chicken (150 g)')
    expect(text).toContain('Pins: fish oil (2 caps)')
    expect(text).not.toContain('oats')
    expect(JSON.stringify(sent()[0])).toMatch(/Done.*Snooze.*Not today/)
    at('20:10')
    await check('rice')
    await check('chicken')
    await vi.waitFor(async () => {
      expect(await row()).toMatchObject({ state: 'open' })
    })
    await check('fish oil')
    await vi.waitFor(async () => {
      expect(await row()).toMatchObject({ state: 'ended', outcome: 'acted', endedBy: 'event' })
    })
    // Ending the complete day after leaves it acted (#1216).
    at('20:20')
    expect((await t.host.call('meal.end_day', {})).ok).toBe(true)
    expect(await row()).toMatchObject({ state: 'ended', outcome: 'acted', endedBy: 'event' })
    expect(await outcomeOf(t)).toMatchObject({ day: DAY, outcome: 'acted' })
  })

  it('is dodged on a complete day, and the repeat is skipped once the day was ended', async () => {
    const complete = await setup()
    for (const food of [...FOODS, 'fish oil']) await complete.check(food)
    at('20:00')
    await complete.t.nudges?.tick()
    expect(await complete.row()).toMatchObject({ state: 'ended', outcome: 'dodged' })
    expect(complete.sent()).toEqual([])

    at('07:00')
    const { t, check, row, sent } = await setup()
    await check('oats')
    await check('eggs')
    at('20:00')
    await t.nudges?.tick()
    expect(sent()).toHaveLength(1)
    at('20:30')
    expect((await t.host.call('meal.end_day', {})).ok).toBe(true)
    // End day ends the open run at once (#1216): dismissed by its portal, never left to its
    // window to count as ignored.
    expect(await row()).toMatchObject({ state: 'ended', outcome: 'dismissed', endedBy: 'portal' })
    expect(await outcomeOf(t)).toMatchObject({ day: DAY, outcome: 'dismissed' })
    at('21:30')
    await t.nudges?.tick()
    expect(sent()).toHaveLength(1)
    at('22:00')
    await t.nudges?.tick()
    expect(await row()).toMatchObject({ state: 'ended', outcome: 'dismissed', endedBy: 'portal' })
    expect(await outcomeOf(t)).toMatchObject({ outcome: 'dismissed' })
    expect(sent()).toHaveLength(1)
  })

  it('ends a run set before the day turns, keyed the calendar day after, when that day ends (#1216)', async () => {
    const { t, check, row, sent } = await setup('00:30')
    await check('oats')
    const after = '2030-01-03'
    clock = new Date(`${after}T00:30:00.000Z`)
    await t.nudges?.tick()
    // The meal day is still DAY until 04:00; the run is keyed by the calendar day it started on.
    expect(await row()).toMatchObject({ day: after, state: 'open' })
    expect(sent()).toHaveLength(1)
    clock = new Date(`${after}T01:00:00.000Z`)
    expect((await t.host.call('meal.end_day', {})).ok).toBe(true)
    expect(await row()).toMatchObject({ state: 'ended', outcome: 'dismissed', endedBy: 'portal' })
    expect(await outcomeOf(t)).toMatchObject({ outcome: 'dismissed' })
  })

  it('sends the message at its time, with no hour holding it', async () => {
    const { t, check, sent } = await setup()
    await check('oats')
    at('20:00')
    await t.nudges?.tick()
    expect(sent()).toHaveLength(1)
    expect(sent()[0]?.text).toContain('4 of 5 left')
  })
})

describe('the step and kill-switch actions', () => {
  /** A write that takes no input and answers a count beside something else: not a kill switch. */
  const wipe = defineAction({
    name: 'zorblights.wipe',
    description: 'Wipes stand-in rows.',
    input: z.object({}),
    output: z.object({ released: z.int(), wiped: z.int() }),
    mutates: true,
    tool: false,
  })
  const lights = { lock, unlock, cue, unlockAll, wipe } as const
  const host = {
    action: (name: string) => {
      const contract = Object.values(lights).find((c) => c.name === name)
      return contract === undefined ? undefined : ({ contract } as never)
    },
  }

  it('takes the lights portal’s own lock, unlock and cue for their steps', () => {
    const fits = stepActionFits(host)
    expect(fits('hue.lock', STEP_INPUTS.lockAction)).toBe(true)
    expect(fits('hue.unlock', STEP_INPUTS.unlockAction)).toBe(true)
    expect(fits('hue.cue', STEP_INPUTS.cueAction)).toBe(true)
  })

  it('takes only a write with no input that answers a count as the kill switch', async () => {
    const fits = releaseActionFits(host)
    expect(fits('hue.unlockAll')).toBe(true)
    for (const name of ['hue.unlock', 'hue.lock', 'hue.cue', 'zorblights.wipe', 'core.unknown']) {
      expect(fits(name)).toBe(false)
    }
    const t = await testApp({ plugins: [examplePlugin, zorbLights], nudges: true })
    const patch = (body: unknown) =>
      t.call('PATCH', '/v1/nudges/settings', { token: t.admin, body })
    for (const unlockAllAction of ['example.fakeUnlock', 'example.echo', 'example.addNote']) {
      expect((await patch({ unlockAllAction })).status).toBe(400)
    }
    const res = await patch({ unlockAllAction: 'zorblights.releaseAll' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ unlockAllAction: 'zorblights.releaseAll' })
  })
})

describe('cli nudges release', () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  it('runs the named kill switch once, and refuses one that isn’t running', async () => {
    const home = await tempHome()
    cleanup = home.cleanup
    const config = testConfig(home.home, { devPlugins: true })
    const plugins = [examplePlugin, zorbLights]
    const core = await startCore(config, { stdout: false, plugins })
    await core.stop('test')
    // The default, hue.unlockAll, isn't in this home.
    await expect(releaseLocks(config, plugins)).rejects.toThrow(/hue\.unlockAll/)
    expect(released).toEqual([])
    await withDatabase(config, (db) =>
      new NudgeSettingsStore(db).update(
        { unlockAllAction: 'zorblights.releaseAll' },
        () => true,
        clock,
        () => true,
      ),
    )
    expect(await releaseLocks(config, plugins)).toEqual({
      action: 'zorblights.releaseAll',
      released: 2,
    })
    expect(released).toEqual([{}])
  })
})
