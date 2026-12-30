// Owner goals under one lock nudge (ADR-0094, #1471): each goal starts at its own time within its
// nudge's day, which turns at 04:00 here; its lock holds its own lights under its own key; its
// item's event resolves it alone; an open run expires at the turn, not at midnight, and lets go; a
// goal already done dodges with its key, and one the portal doesn't know starts nothing. The store
// keeps one light, one rule across every nudge's list and every goal. A synthetic portal and
// lights portal on a fake clock, in UTC; invented ids only. Removing a goal (#1472) ends its run
// at once and lets its light go.
import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { nudges } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import type { BusEvent } from '../src/events/bus.ts'
import { cleanValues, MasterSettingError, MasterStore } from '../src/masters/masters.ts'
import { ADMIN } from '../src/auth/scopes.ts'
import { NudgeOwnerActions } from '../src/nudges/owner-actions.ts'
import { stepActionFits } from '../src/nudges/settings.ts'
import { ownersDoorCaller, servedBy } from '../src/plugins/host.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'
import { goal, goalsPortal, LOCK_NUDGE } from './lock-fixture.ts'

const NUDGE = 'zorbulon.daily'
const state = { known: new Set<string>(), done: new Set<string>() }
const zorbulon = goalsPortal('zorbulon', state)
let clock = new Date('2030-01-02T22:00:00.000Z')
const locks: { lights: readonly string[]; key: string }[] = []
const unlocks: string[] = []

/** "Zorblamp": a lights portal whose lock takes single lights under a key. */
const lamp = definePlugin({
  manifest: defineManifest({
    id: 'zorblamp',
    name: 'Zorblamp',
    version: '0.0.0',
    description: 'A synthetic lights portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({}),
  }),
  actions: [
    implement(
      defineAction({
        name: 'zorblamp.lock',
        description: 'test',
        input: z.object({
          room: EventId.optional(),
          lights: z.array(EventId).min(1).max(50).optional(),
          key: z.string().min(1),
          fadeMinutes: z.int(),
          colour: z.string(),
        }),
        output: z.object({ locked: z.boolean() }),
        mutates: true,
        tool: false,
      }),
      (input) => {
        locks.push({ lights: input.lights ?? [], key: input.key })
        return { locked: true }
      },
    ),
    implement(
      defineAction({
        name: 'zorblamp.unlock',
        description: 'test',
        input: z.object({ key: z.string().min(1) }),
        output: z.object({ released: z.boolean() }),
        mutates: true,
        tool: false,
      }),
      (input) => {
        unlocks.push(input.key)
        return { released: true }
      },
    ),
  ],
})

const at = (iso: string) => {
  clock = new Date(iso)
}
const tick = (t: TestApp) => t.nudges?.tick() ?? Promise.reject(new Error('no engine'))
const runs = async (t: TestApp) =>
  (await t.db.orm.select().from(nudges).where(eq(nudges.name, NUDGE))).map((r) => ({
    key: r.key,
    day: r.day,
    state: r.state,
    outcome: r.outcome,
    endedBy: r.endedBy,
  }))

/** Two goals at 23:00 on one nudge, each with its own bulb; the lock at Auto. */
async function setup(): Promise<{ t: TestApp; seen: BusEvent[] }> {
  const t = await testApp({ plugins: [zorbulon, lamp], nudges: true, now: () => clock })
  await t.nudgeSettings?.update(
    { lockAction: 'zorblamp.lock', unlockAction: 'zorblamp.unlock' },
    stepActionFits(t.host),
    clock,
  )
  await t.masters.update(lamp, { may: { 'zorblamp.lock': 'auto' } })
  await t.masters.update(zorbulon, {
    nudges: {
      [NUDGE]: {
        on: true,
        lock: { on: true },
        goals: {
          'item-a': { title: 'Item A', time: '23:00', addLight: 'bulb-a' },
          'item-b': { title: 'Item B', time: '23:00', addLight: 'bulb-b' },
        },
      },
    },
  })
  const seen: BusEvent[] = []
  t.bus.subscribe(['core.*'], (e) => {
    if (e.topic.startsWith('core.nudge')) seen.push(e)
  })
  return { t, seen }
}

beforeEach(() => {
  locks.length = 0
  unlocks.length = 0
  state.known = new Set(['item-a', 'item-b'])
  state.done = new Set()
  at('2030-01-02T22:00:00.000Z')
})

describe('owner goals in the engine (ADR-0094)', () => {
  it('locks each goal’s own lights at 23:00; its key’s event at 00:30 resolves it alone, as acted', async () => {
    const { t, seen } = await setup()
    at('2030-01-02T22:59:00.000Z')
    await tick(t)
    expect(await runs(t)).toEqual([])
    at('2030-01-02T23:00:00.000Z')
    await tick(t)
    expect(locks.map((l) => l.lights)).toEqual([['bulb-a'], ['bulb-b']])
    // Each goal's lock goes by its own key, which never carries the goal's key itself.
    const [a, b] = locks.map((l) => l.key)
    expect(a).not.toBe(b)
    expect(locks.map((l) => l.key).join()).not.toMatch(/item-/)
    expect(seen.map((e) => [e.topic, (e.payload as { key?: string }).key])).toEqual([
      ['core.nudgeStarted', 'item-a'],
      ['core.nudgeStarted', 'item-b'],
    ])
    // Midnight ends nothing: the day turns at 04:00.
    at('2030-01-03T00:30:00.000Z')
    await tick(t)
    expect((await runs(t)).map((r) => r.state)).toEqual(['open', 'open'])
    await t.nudges?.resolveBy('zorbulon.itemDone', {
      itemId: 'item-a',
      day: '2030-01-02',
      at: clock.toISOString(),
    })
    expect(await runs(t)).toEqual([
      { key: 'item-a', day: '2030-01-02', state: 'ended', outcome: 'acted', endedBy: 'event' },
      { key: 'item-b', day: '2030-01-02', state: 'open', outcome: null, endedBy: null },
    ])
    expect(unlocks).toEqual([a])
    expect(seen.at(-1)).toMatchObject({
      topic: 'core.nudgeEnded',
      payload: { nudge: NUDGE, key: 'item-a', day: '2030-01-02', outcome: 'acted', by: 'event' },
    })
  })

  it('expires an open goal run at 04:00, not midnight, and lets go; a done goal dodges with its key', async () => {
    const { t, seen } = await setup()
    state.done.add('item-a/2030-01-02')
    // A goal the portal no longer has starts nothing (goalMet null).
    await t.masters.update(zorbulon, {
      nudges: {
        [NUDGE]: { goals: { 'item-gone': { title: 'Item C', time: '22:30', addLight: 'bulb-c' } } },
      },
    })
    at('2030-01-02T23:00:00.000Z')
    await tick(t)
    expect(await runs(t)).toEqual([
      { key: 'item-a', day: '2030-01-02', state: 'ended', outcome: 'dodged', endedBy: null },
      { key: 'item-b', day: '2030-01-02', state: 'open', outcome: null, endedBy: null },
    ])
    expect(seen[0]).toMatchObject({
      topic: 'core.nudgeDodged',
      payload: { nudge: NUDGE, key: 'item-a', day: '2030-01-02' },
    })
    expect(locks.map((l) => l.lights)).toEqual([['bulb-b']])
    for (const iso of ['2030-01-03T00:00:00.000Z', '2030-01-03T03:59:00.000Z']) {
      at(iso)
      await tick(t)
      expect((await runs(t))[1]?.state, iso).toBe('open')
    }
    expect(unlocks).toEqual([])
    at('2030-01-03T04:00:00.000Z')
    await tick(t)
    expect((await runs(t))[1]).toMatchObject({ state: 'ended', outcome: 'expired' })
    expect(unlocks).toEqual([locks[0]?.key])
    expect(seen.at(-1)).toMatchObject({
      topic: 'core.nudgeEnded',
      payload: { key: 'item-b', day: '2030-01-02', outcome: 'expired', by: 'window' },
    })
  })
})

describe('an open goal whose item is gone (ADR-0094)', () => {
  it('ends at the next tick and lets its bulb go, while the other goal holds', async () => {
    const { t } = await setup()
    at('2030-01-02T23:00:00.000Z')
    await tick(t)
    const [a] = locks.map((l) => l.key)
    // The portal took the item away without its goal (Silas's remove): goalMet answers null.
    state.known.delete('item-a')
    at('2030-01-02T23:05:00.000Z')
    await tick(t)
    expect((await runs(t)).map((r) => [r.key, r.state, r.outcome, r.endedBy])).toEqual([
      ['item-a', 'ended', 'dismissed', 'off'],
      ['item-b', 'open', null, null],
    ])
    expect(unlocks).toEqual([a])
  })
})

describe('nudges.removeGoal (ADR-0094, #1472)', () => {
  it('takes a goal away, ends its open run at once and lets its light go; the last one switches the nudge off', async () => {
    const { t, seen } = await setup()
    at('2030-01-02T23:00:00.000Z')
    await tick(t)
    const [a] = locks.map((l) => l.key)
    const owner = new NudgeOwnerActions({
      plugins: () => [zorbulon, lamp],
      masters: t.masters,
      lights: () => Promise.resolve([]),
      lock: () => Promise.resolve({ action: 'zorblamp.lock', why: null }),
      nudges: () => Promise.resolve([]),
      engine: () => t.nudges,
      pause: {
        get: () => Promise.resolve({ paused: false, since: null }),
        set: (paused) => Promise.resolve({ paused, since: null, released: 0 }),
      },
      log: silentLogger(),
    })
    // As the owner's door serves it: the admin token's caller.
    const ctx = servedBy(
      t.host.context('zorbulon', new AbortController().signal),
      ownersDoorCaller(ADMIN),
    )
    const remove = (key: string) =>
      owner.action('nudges.removeGoal')?.run({ nudge: NUDGE, key }, ctx)
    expect(await remove('item-a')).toEqual({ nudge: NUDGE, key: 'item-a', removed: true })
    expect(unlocks).toEqual([a])
    expect((await runs(t)).map((r) => [r.key, r.state, r.outcome, r.endedBy])).toEqual([
      ['item-a', 'ended', 'dismissed', 'off'],
      ['item-b', 'open', null, null],
    ])
    expect(seen.at(-1)).toMatchObject({ topic: 'core.nudgeEnded', payload: { key: 'item-a' } })
    expect(t.masters.values('zorbulon').nudges[NUDGE]).toMatchObject({ on: true })
    expect(Object.keys(t.masters.values('zorbulon').nudges[NUDGE]?.goals ?? {})).toEqual(['item-b'])
    // Gone already: nothing written, nothing ended.
    expect(await remove('item-a')).toEqual({ nudge: NUDGE, key: 'item-a', removed: false })
    expect(await remove('item-b')).toMatchObject({ removed: true })
    expect(unlocks).toHaveLength(2)
    expect(t.masters.values('zorbulon').nudges[NUDGE]).toMatchObject({ on: false, goals: {} })
  })
})

describe('owner goals in the masters (ADR-0094)', () => {
  async function store() {
    const db = openDatabase(':memory:')
    await migrate(db.sqlite, [CORE_MIGRATIONS])
    return { db, masters: await MasterStore.open(db) }
  }

  it('refuses a light another nudge or another goal holds, writing nothing', async () => {
    const { masters } = await store()
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { addLight: 'bulb-1' } } } })
    await masters.update(zorbulon, {
      nudges: {
        [NUDGE]: { goals: { 'item-a': { title: 'Item A', time: '23:00', addLight: 'bulb-2' } } },
      },
    })
    const tries = [
      // Another portal's nudge holds bulb-1.
      { 'item-b': { title: 'Item B', time: '22:00', addLight: 'bulb-1' } },
      // Another goal of the same nudge holds bulb-2.
      { 'item-b': { title: 'Item B', time: '22:00', addLight: 'bulb-2' } },
    ]
    for (const goals of tries) {
      const add = masters.update(zorbulon, { nudges: { [NUDGE]: { goals } } })
      await expect(add).rejects.toThrow(new MasterSettingError('that light already has a rule'))
    }
    // And a nudge's own list can't take a goal's light.
    const back = masters.update(goal, {
      nudges: { [LOCK_NUDGE]: { lock: { addLight: 'bulb-2' } } },
    })
    await expect(back).rejects.toThrow(new MasterSettingError('that light already has a rule'))
    await masters.refresh()
    expect(Object.keys(masters.values('zorbulon').nudges[NUDGE]?.goals ?? {})).toEqual(['item-a'])
    expect(masters.values('zorbgoal').nudges[LOCK_NUDGE]?.lock.lights).toEqual(['bulb-1'])
    // A goal's light cleared takes the goal with it; a home saved before goals reads none.
    expect(await masters.clearLight('bulb-2')).toEqual({
      portal: 'zorbulon',
      nudge: NUDGE,
      key: 'item-a',
    })
    expect(masters.values('zorbulon').nudges[NUDGE]).toMatchObject({ on: false, goals: {} })
    expect(cleanValues({ nudges: { [NUDGE]: { on: true } } }).nudges[NUDGE]?.goals).toEqual({})
  })
})
