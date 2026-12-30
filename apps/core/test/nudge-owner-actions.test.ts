// The owner's four lock-rule actions from a portal's window (ADR-0037 decision 2, conditions 1 to
// 5 and 9): only the `http` door with an allow-listed portal's exact scope or the admin token,
// lock nudges only, a time that can fire, and an audit row for every call, refusals included,
// never with the input. Synthetic portals only.
import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  ownerOf,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { LockWhy } from '../src/nudges/settings.ts'
import { startCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { EventBus } from '../src/events/bus.ts'
import { nudgeViews } from '../src/http/routes/nudges.ts'
import { MasterStore } from '../src/masters/masters.ts'
import { NudgeOwnerActions } from '../src/nudges/owner-actions.ts'
import { LockPauseSwitch } from '../src/nudges/pause.ts'
import { NudgeSettingsStore } from '../src/nudges/settings.ts'
import type { AuditRow, CallAudit } from '../src/plugins/audit.ts'
import { ownersDoorCaller, PluginHost, type Caller } from '../src/plugins/host.ts'
import {
  PluginRegistry,
  PORTAL_CODE_READS,
  PORTAL_CORE_ACTIONS,
  usesTargets,
} from '../src/plugins/registry.ts'
import {
  fakeAi,
  MemoryLedger,
  randomToken,
  silentLogger,
  tempHome,
  testConfig,
  testProfile,
} from './helpers.ts'
import {
  goal,
  goalsPortal,
  LOCK_NUDGE,
  OTHER_NUDGE,
  otherGoal,
  PLAIN_NUDGE,
  CODE_NUDGE,
  scorePortal,
} from './lock-fixture.ts'

const ROW_KEYS = ['action', 'at', 'callerId', 'callerKind', 'causeId', 'depth', 'ms', 'outcome']

const LIGHTS = [
  { id: '11', kind: 'color' },
  { id: '12', kind: 'color' },
  { id: '13', kind: 'white' },
]

/** "Zorblamp": a lights portal with a master and a lock write, whose `may` a rule can move. */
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
        input: z.object({ key: z.string() }),
        output: z.object({ locked: z.boolean() }),
        mutates: true,
        tool: false,
      }),
      () => ({ locked: true }),
    ),
  ],
})

async function setup(
  lights: () => Promise<typeof LIGHTS | null> = () => Promise.resolve(LIGHTS),
  lock: { why: LockWhy | null } = { why: null },
  extra: PluginDef[] = [],
) {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  const masters = await MasterStore.open(db)
  const rows: AuditRow[] = []
  const audit = {
    record: (row: AuditRow) => {
      rows.push(row)
      return Promise.resolve()
    },
  } as unknown as CallAudit
  const registry = new PluginRegistry([goal, scorePortal(), lamp, ...extra])
  const bus = new EventBus(silentLogger())
  // The pause of the lock rules (ADR-0097), with an engine that only counts what it was asked.
  const paused = { runs: 0 }
  const pause = new LockPauseSwitch({
    settings: new NudgeSettingsStore(db),
    engine: () => ({
      pauseLocks: () => {
        paused.runs++
        return Promise.resolve(2)
      },
    }),
    bus,
    log: silentLogger(),
  })
  const host = new PluginHost(registry, {
    bus,
    log: silentLogger(),
    ai: fakeAi({ ledger: new MemoryLedger() }).ai,
    profile: () => testProfile(),
    audit,
    // As core wires it: core's action a portal names reads its `may` from that portal's master.
    ownerMay: async (action, portal) => {
      await masters.refresh()
      return masters.values(portal ?? ownerOf(action)).may[action]
    },
    extraActions: [
      new NudgeOwnerActions({
        plugins: () => registry.plugins,
        masters,
        lights,
        // The lock's state as the test sets it; the write itself is the real one.
        lock: () => Promise.resolve({ action: 'zorblamp.lock', why: lock.why }),
        // The same next start as GET /v1/nudges, in a UTC day, one per owner goal (ADR-0094).
        nudges: () =>
          nudgeViews(
            { db, plugins: () => registry.plugins, masters, timeZone: () => 'UTC' },
            { goals: true },
          ),
        pause,
        log: silentLogger(),
      }),
    ],
  })
  return { db, host, masters, rows, bus, paused }
}

const door = ownersDoorCaller('red-light')

/**
 * The rows as text without their time stamps, for "never with the input": a clock that reads
 * 10:00 or 10:30 UTC puts that string in `at`, and that is not the input (#759).
 */
const withoutTimes = (rows: AuditRow[]): string =>
  JSON.stringify(rows.map((r) => ({ ...r, at: '' })))

/** Runs `body` with the clock reading `iso` (only `Date`; timers stay real). */
async function at(iso: string, body: () => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(iso))
  try {
    await body()
  } finally {
    vi.useRealTimers()
  }
}

describe('nudges.setTime and nudges.switchOff in the host', () => {
  it('refuses every caller but the door, before reading the input, and audits each', async () => {
    const t = await setup()
    const callers: (Caller | undefined)[] = [
      undefined,
      { kind: 'plugin', id: 'red-light' },
      { kind: 'automation', id: 'zorbgoal.auto' },
      { kind: 'nudge', id: LOCK_NUDGE },
      { kind: 'assistant', id: 'loop' },
      { kind: 'telegram', id: 'terminal' },
      { kind: 'core', id: 'shell' },
      { kind: 'http', id: 'bar' },
      { kind: 'http', id: 'zorbgoal' },
      // The door's ids, but not a caller the door made: a token named so, say.
      { kind: 'http', id: 'red-light' },
      { kind: 'http', id: 'admin' },
    ]
    for (const name of [
      'nudges.setTime',
      'nudges.switchOff',
      'nudges.clearLight',
      'nudges.setLight',
      'nudges.allowLock',
      'nudges.setBack',
      'nudges.pause',
    ]) {
      for (const caller of callers) {
        let read = false
        const input = {
          get nudge() {
            read = true
            return LOCK_NUDGE
          },
          time: '10:00',
          get light() {
            read = true
            return '11'
          },
          get paused() {
            read = true
            return true
          },
        }
        const outcome = await t.host.call(name, input, caller === undefined ? {} : { caller })
        expect(outcome, `${name} ${caller?.kind ?? 'none'}`).toMatchObject({
          ok: false,
          error: 'not_allowed',
        })
        expect(read).toBe(false)
      }
    }
    expect(t.rows).toHaveLength(77)
    expect(t.rows.every((r) => r.outcome === 'not_allowed')).toBe(true)
    // Nothing was paused, and no run was ended.
    expect(t.paused.runs).toBe(0)
    expect(t.rows[1]).toMatchObject({ callerKind: 'plugin', callerId: 'red-light' })
    await t.masters.refresh()
    expect(t.masters.values('zorbgoal').wants).toEqual({})
    expect(t.masters.values('zorblamp').may).toEqual({})
    t.db.close()
  })

  it('takes a time at any hour: 02:00, and one inside the nudge’s own old quiet hours', async () => {
    const t = await setup()
    await t.masters.update(goal, {
      nudges: { [LOCK_NUDGE]: { on: true, lock: { on: true, room: '7' } } },
    })
    for (const time of ['02:00', '23:15', '12:30']) {
      const set = await t.host.call('nudges.setTime', { nudge: LOCK_NUDGE, time }, { caller: door })
      expect(set, time).toEqual({ ok: true, output: { nudge: LOCK_NUDGE, time } })
      await t.masters.refresh()
      expect(t.masters.values('zorbgoal').wants, time).toEqual({ doneBy: time })
    }
    t.db.close()
  })

  it('changes only the want, or only the switch, for the door, and audits it without the input', () =>
    at('2026-01-05T10:30:15.000Z', async () => {
      const t = await setup()
      await t.masters.update(goal, {
        wants: { doneBy: '09:00' },
        nudges: { [LOCK_NUDGE]: { on: true, lock: { on: true, room: '7' } } },
      })
      const set = await t.host.call(
        'nudges.setTime',
        { nudge: LOCK_NUDGE, time: '10:30' },
        { caller: door },
      )
      expect(set).toEqual({ ok: true, output: { nudge: LOCK_NUDGE, time: '10:30' } })
      const off = await t.host.call('nudges.switchOff', { nudge: LOCK_NUDGE }, { caller: door })
      expect(off).toEqual({ ok: true, output: { nudge: LOCK_NUDGE, on: false } })
      await t.masters.refresh()
      expect(t.masters.values('zorbgoal')).toMatchObject({
        wants: { doneBy: '10:30' },
        nudges: { [LOCK_NUDGE]: { on: false, lock: { on: true, room: null } } },
      })
      expect(t.rows.map((r) => [r.callerKind, r.callerId, r.action, r.outcome])).toEqual([
        ['http', 'red-light', 'nudges.setTime', 'ok'],
        ['http', 'red-light', 'nudges.switchOff', 'ok'],
      ])
      for (const r of t.rows) expect(Object.keys(r).sort()).toEqual(ROW_KEYS)
      expect(t.rows.every((r) => r.at.includes('10:30'))).toBe(true)
      expect(withoutTimes(t.rows)).not.toContain('10:30')
      t.db.close()
    }))

  it('clears one light for the door, in a master whose portal is off too, and audits it', async () => {
    const t = await setup()
    await t.masters.update(goal, {
      nudges: { [LOCK_NUDGE]: { on: true, lock: { on: true, room: '7', addLight: '11' } } },
    })
    // A portal that isn't running: its stored rule can still be deleted.
    await t.masters.update(otherGoal, {
      nudges: { [OTHER_NUDGE]: { on: true, lock: { on: true, addLight: '21' } } },
    })
    const clear = (light: string) => t.host.call('nudges.clearLight', { light }, { caller: door })
    // With a room left, the nudge stays on; with neither, it switches off.
    expect(await clear('11')).toEqual({ ok: true, output: { light: '11', cleared: true } })
    expect(await clear('21')).toEqual({ ok: true, output: { light: '21', cleared: true } })
    expect(await clear('31')).toEqual({ ok: true, output: { light: '31', cleared: false } })
    await t.masters.refresh()
    expect(t.masters.values('zorbgoal').nudges[LOCK_NUDGE]).toMatchObject({
      on: true,
      lock: { room: '7', lights: [] },
    })
    expect(t.masters.values('zorbother').nudges[OTHER_NUDGE]).toMatchObject({
      on: false,
      lock: { on: true, room: null, lights: [] },
    })
    expect(t.rows.map((r) => [r.callerKind, r.callerId, r.action, r.outcome])).toEqual([
      ['http', 'red-light', 'nudges.clearLight', 'ok'],
      ['http', 'red-light', 'nudges.clearLight', 'ok'],
      ['http', 'red-light', 'nudges.clearLight', 'ok'],
    ])
    // Delete of a room rule keeps the nudge on while it still drives a light.
    await t.masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { addLight: '12' } } } })
    const off = await t.host.call('nudges.switchOff', { nudge: LOCK_NUDGE }, { caller: door })
    expect(off).toEqual({ ok: true, output: { nudge: LOCK_NUDGE, on: true } })
    expect(t.masters.values('zorbgoal').nudges[LOCK_NUDGE]?.lock).toMatchObject({
      room: null,
      lights: ['12'],
    })
    t.db.close()
  })

  it('refuses a nudge without a lock step, and a null or malformed time', async () => {
    const t = await setup()
    const tries: [string, object, string][] = [
      ['nudges.switchOff', { nudge: PLAIN_NUDGE }, 'not_a_lock_nudge'],
      ['nudges.setTime', { nudge: PLAIN_NUDGE, time: '10:00' }, 'not_a_lock_nudge'],
      ['nudges.setTime', { nudge: 'zorbgoal.gone', time: '10:00' }, 'not_a_lock_nudge'],
      ['nudges.setTime', { nudge: LOCK_NUDGE, time: null }, 'invalid_input'],
      ['nudges.setTime', { nudge: LOCK_NUDGE, time: '9:00' }, 'invalid_input'],
      ['nudges.setTime', { nudge: CODE_NUDGE, time: '10:00' }, 'bad_time'],
    ]
    for (const [name, input, error] of tries) {
      const outcome = await t.host.call(name, input, { caller: door })
      expect(outcome, JSON.stringify(input)).toMatchObject({ ok: false, error })
    }
    expect(t.rows.map((r) => r.outcome)).toEqual(tries.map(([, , e]) => e))
    await t.masters.refresh()
    expect(t.masters.values('zorbgoal')).toEqual({ wants: {}, may: {}, nudges: {}, memory: null })
    t.db.close()
  })

  it('sets one light rule for the door in one write, and audits it without the input', () =>
    at('2026-01-05T10:00:30.000Z', async () => {
      const t = await setup()
      const set = await t.host.call(
        'nudges.setLight',
        { nudge: LOCK_NUDGE, time: '10:00', light: '11' },
        { caller: door },
      )
      expect(set).toEqual({ ok: true, output: { nudge: LOCK_NUDGE, time: '10:00', light: '11' } })
      await t.masters.refresh()
      expect(t.masters.values('zorbgoal')).toMatchObject({
        wants: { doneBy: '10:00' },
        nudges: { [LOCK_NUDGE]: { on: true, lock: { on: true, room: null, lights: ['11'] } } },
      })
      expect(t.rows.map((r) => [r.callerKind, r.callerId, r.action, r.outcome])).toEqual([
        ['http', 'red-light', 'nudges.setLight', 'ok'],
      ])
      expect(t.rows.every((r) => r.at.includes('10:00'))).toBe(true)
      expect(withoutTimes(t.rows)).not.toContain('10:00')
      t.db.close()
    }))

  it('setLight on an Ask lock moves it to Auto then sets the rule; Never or none refuses, writing nothing (#673)', async () => {
    const lock: { why: LockWhy | null } = { why: 'ask' }
    const t = await setup(undefined, lock)
    const input = { nudge: LOCK_NUDGE, time: '10:00', light: '11' }
    expect(await t.host.call('nudges.setLight', input, { caller: door })).toMatchObject({
      ok: true,
    })
    await t.masters.refresh()
    expect(t.masters.values('zorblamp').may).toEqual({ 'zorblamp.lock': 'auto' })
    expect(t.masters.values('zorbgoal').nudges[LOCK_NUDGE]?.lock.lights).toEqual(['11'])
    // Never, or no lock to run: refused with the plain line, nothing written.
    for (const why of ['never', 'missing'] as const) {
      lock.why = why
      const out = await t.host.call('nudges.setLight', { ...input, light: '12' }, { caller: door })
      expect(out).toMatchObject({ ok: false, error: 'lock_not_allowed' })
    }
    // An Ask read before the owner's Never landed: the write reads it again and keeps Never.
    await t.masters.update(lamp, { may: { 'zorblamp.lock': 'never' } })
    lock.why = 'ask'
    const late = await t.host.call('nudges.setLight', { ...input, light: '12' }, { caller: door })
    expect(late).toMatchObject({ ok: false, error: 'lock_not_allowed' })
    await t.masters.refresh()
    expect(t.masters.values('zorblamp').may).toEqual({ 'zorblamp.lock': 'never' })
    expect(t.masters.values('zorbgoal').nudges[LOCK_NUDGE]?.lock.lights).toEqual(['11'])
    t.db.close()
  })

  it('allowLock moves Ask to Auto alone, answers a ready lock without a write, and refuses Never (#673)', async () => {
    const lock: { why: LockWhy | null } = { why: 'ask' }
    const t = await setup(undefined, lock)
    const allow = () => t.host.call('nudges.allowLock', {}, { caller: door })
    expect(await allow()).toEqual({ ok: true, output: { allowed: true } })
    await t.masters.refresh()
    expect(t.masters.values('zorblamp')).toEqual({
      wants: {},
      may: { 'zorblamp.lock': 'auto' },
      nudges: {},
      memory: null,
    })
    expect(t.masters.values('zorbgoal')).toEqual({ wants: {}, may: {}, nudges: {}, memory: null })
    lock.why = null
    expect(await allow()).toEqual({ ok: true, output: { allowed: true } })
    for (const why of ['never', 'missing'] as const) {
      lock.why = why
      expect(await allow()).toMatchObject({ ok: false, error: 'lock_not_allowed' })
    }
    expect(t.rows.map((r) => [r.callerKind, r.callerId, r.action, r.outcome])).toEqual([
      ['http', 'red-light', 'nudges.allowLock', 'ok'],
      ['http', 'red-light', 'nudges.allowLock', 'ok'],
      ['http', 'red-light', 'nudges.allowLock', 'lock_not_allowed'],
      ['http', 'red-light', 'nudges.allowLock', 'lock_not_allowed'],
    ])
    t.db.close()
  })

  it('setBack writes one bulb’s entry for the door, in a master whose portal is off too, refuses a light with no rule, and audits each (#674)', async () => {
    const t = await setup()
    await t.masters.update(goal, {
      nudges: { [LOCK_NUDGE]: { on: true, lock: { on: true, addLight: '11' } } },
    })
    await t.masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { addLight: '12' } } } })
    await t.masters.update(otherGoal, {
      nudges: { [OTHER_NUDGE]: { on: true, lock: { on: true, addLight: '21' } } },
    })
    const before = structuredClone(t.masters.values('zorbgoal'))
    const back = (light: string, minutes: number | null) =>
      t.host.call('nudges.setBack', { light, minutes }, { caller: door })
    expect(await back('12', 30)).toEqual({ ok: true, output: { light: '12', minutes: 30 } })
    expect(await back('21', null)).toEqual({ ok: true, output: { light: '21', minutes: null } })
    expect(await back('31', 5)).toMatchObject({ ok: false, error: 'no_rule' })
    expect(await back('11', 121)).toMatchObject({ ok: false, error: 'invalid_input' })
    await t.masters.refresh()
    // Only that one entry changed.
    const after = t.masters.values('zorbgoal')
    expect(after).toEqual({
      ...before,
      nudges: {
        [LOCK_NUDGE]: {
          ...before.nudges[LOCK_NUDGE],
          lock: { ...before.nudges[LOCK_NUDGE]?.lock, backAfter: { '11': 5, '12': 30 } },
        },
      },
    })
    expect(t.masters.values('zorbother').nudges[OTHER_NUDGE]?.lock.backAfter).toEqual({
      '21': null,
    })
    expect(t.rows.map((r) => [r.callerKind, r.callerId, r.action, r.outcome])).toEqual([
      ['http', 'red-light', 'nudges.setBack', 'ok'],
      ['http', 'red-light', 'nudges.setBack', 'ok'],
      ['http', 'red-light', 'nudges.setBack', 'no_rule'],
      ['http', 'red-light', 'nudges.setBack', 'invalid_input'],
    ])
    t.db.close()
  })

  it('refuses setLight for an unknown nudge, a gone, white or ruled light', async () => {
    const t = await setup()
    // Light 12 already has a rule in another master; the store refuses a second one.
    await t.masters.update(otherGoal, {
      nudges: { [OTHER_NUDGE]: { on: true, lock: { on: true, addLight: '12' } } },
    })
    const before = JSON.stringify(t.masters.values('zorbgoal'))
    const tries: [object, string][] = [
      [{ nudge: 'zorbgoal.gone', time: '10:00', light: '11' }, 'not_a_lock_nudge'],
      [{ nudge: PLAIN_NUDGE, time: '10:00', light: '11' }, 'not_a_lock_nudge'],
      [{ nudge: CODE_NUDGE, time: '10:00', light: '11' }, 'bad_time'],
      [{ nudge: LOCK_NUDGE, time: '10:00', light: '99' }, 'bad_light'],
      [{ nudge: LOCK_NUDGE, time: '10:00', light: '13' }, 'bad_light'],
      [{ nudge: LOCK_NUDGE, time: '10:00', light: '12' }, 'refused'],
    ]
    for (const [input, error] of tries) {
      const outcome = await t.host.call('nudges.setLight', input, { caller: door })
      expect(outcome, JSON.stringify(input)).toMatchObject({ ok: false, error })
    }
    await t.masters.refresh()
    expect(JSON.stringify(t.masters.values('zorbgoal'))).toBe(before)
    t.db.close()
    // A lights portal that can't list its lights refuses too, writing nothing.
    const unlisted = await setup(() => Promise.resolve(null))
    const outcome = await unlisted.host.call(
      'nudges.setLight',
      { nudge: LOCK_NUDGE, time: '10:00', light: '11' },
      { caller: door },
    )
    expect(outcome).toMatchObject({ ok: false, error: 'bad_light' })
    await unlisted.masters.refresh()
    expect(unlisted.masters.values('zorbgoal').nudges).toEqual({})
    unlisted.db.close()
  })
})

describe('nudges.pause (ADR-0097)', () => {
  it('pauses and resumes from Red Light’s window, ends the runs once, says so in the list, and is audited', () =>
    at('2026-11-19T08:00:00.000Z', async () => {
      const t = await setup()
      const news: unknown[] = []
      t.bus.subscribe(['core.lockPauseChanged'], (e) => news.push(e.payload))
      const since = '2026-11-19T08:00:00.000Z'
      const on = await t.host.call('nudges.pause', { paused: true }, { caller: door })
      expect(on).toMatchObject({ ok: true, output: { paused: true, since, released: 2 } })
      expect(t.paused.runs).toBe(1)
      expect(await t.host.call('nudges.list', {}, { caller: door })).toMatchObject({
        ok: true,
        output: { paused: { since } },
      })
      // Asked again it changes nothing: the time it began stays, and no run is ended twice.
      vi.setSystemTime(new Date('2026-11-19T09:00:00.000Z'))
      const again = await t.host.call('nudges.pause', { paused: true }, { caller: door })
      expect(again).toMatchObject({ ok: true, output: { paused: true, since, released: 0 } })
      expect(t.paused.runs).toBe(1)
      const off = await t.host.call('nudges.pause', { paused: false }, { caller: door })
      expect(off).toMatchObject({ ok: true, output: { paused: false, since: null, released: 0 } })
      expect(await t.host.call('nudges.list', {}, { caller: door })).toMatchObject({
        ok: true,
        output: { paused: null },
      })
      // One piece of news per change, with the switch and the time only.
      expect(news).toEqual([
        { paused: true, at: since },
        { paused: false, at: '2026-11-19T09:00:00.000Z' },
      ])
      // Each write is audited, never with its input; no master was touched.
      const writes = t.rows.filter((r) => r.action === 'nudges.pause')
      expect(writes).toHaveLength(3)
      expect(writes.every((r) => r.outcome === 'ok' && r.callerId === 'red-light')).toBe(true)
      await t.masters.refresh()
      expect(t.masters.values('zorbgoal')).toMatchObject({ wants: {}, nudges: {} })
      t.db.close()
    }))

  it('is refused to To-do’s window: the pause is the whole home’s', async () => {
    const t = await setup()
    const todo = await t.host.call(
      'nudges.pause',
      { paused: true },
      { caller: ownersDoorCaller('todo') },
    )
    expect(todo).toMatchObject({ ok: false, error: 'not_allowed' })
    expect(t.paused.runs).toBe(0)
    expect(await t.host.call('nudges.list', {}, { caller: door })).toMatchObject({
      output: { paused: null },
    })
    t.db.close()
  })
})

describe('nudges.list (#740)', () => {
  it("answers Red Light's own code the lock rules only, eight fields each, and the lock, as a read", () =>
    at('2026-11-19T08:00:00.000Z', async () => {
      const t = await setup()
      // A bulb's rule, a room's rule on the lock nudge its code starts (no time), and the plain
      // nudge switched on: it has no lock step, so it is no rule.
      const rule = { nudge: LOCK_NUDGE, time: '10:00', light: '11' }
      expect(await t.host.call('nudges.setLight', rule, { caller: door })).toMatchObject({
        ok: true,
      })
      await t.masters.update(goal, {
        nudges: {
          [CODE_NUDGE]: { on: true, lock: { on: true, room: '7' } },
          [PLAIN_NUDGE]: { on: true },
        },
      })
      const rows = t.rows.length
      const code = t.host.context('red-light', new AbortController().signal)
      const own = { key: null, lights: ['11'], backAfter: { '11': 5 } }
      const room = { key: null, lights: [], backAfter: {} }
      expect(await code.call('nudges.list', {})).toEqual({
        rules: [
          {
            name: LOCK_NUDGE,
            goal: 'Example Goal',
            time: '10:00',
            nextStart: '2026-11-19T10:00:00.000Z',
            on: true,
            ...own,
          },
          {
            name: CODE_NUDGE,
            goal: 'Example From Code',
            time: null,
            nextStart: null,
            on: true,
            ...room,
          },
        ],
        lock: { ready: true, why: null },
        paused: null,
      })
      // Its window reads it too; a read that succeeds leaves no audit row.
      expect(await t.host.call('nudges.list', {}, { caller: door })).toMatchObject({ ok: true })
      expect(t.rows).toHaveLength(rows)
      // The owner's Never in Red Light's master stops it, and the refusal is audited.
      await t.masters.update(scorePortal(), { may: { 'nudges.list': 'never' } })
      await expect(code.call('nudges.list', {})).rejects.toThrow(/Never/)
      expect(t.rows.slice(rows)).toMatchObject([
        { action: 'nudges.list', callerKind: 'plugin', callerId: 'red-light' },
      ])
      t.db.close()
    }))

  it('is refused to any other portal and every other caller, before reading the input', async () => {
    const t = await setup()
    const callers: (Caller | undefined)[] = [
      undefined,
      { kind: 'plugin', id: 'zorbgoal' },
      { kind: 'plugin', id: 'zorblamp' },
      { kind: 'automation', id: 'zorbgoal.auto' },
      { kind: 'nudge', id: LOCK_NUDGE },
      { kind: 'assistant', id: 'loop' },
      { kind: 'telegram', id: 'terminal' },
      { kind: 'core', id: 'shell' },
      // Red Light's id, but not a caller the door made.
      { kind: 'http', id: 'red-light' },
    ]
    for (const caller of callers) {
      let read = false
      const input = {
        get any() {
          read = true
          return 1
        },
      }
      const outcome = await t.host.call(
        'nudges.list',
        input,
        caller === undefined ? {} : { caller },
      )
      expect(outcome, `${caller?.kind ?? 'none'} ${caller?.id ?? ''}`).toMatchObject({
        ok: false,
        error: 'not_allowed',
      })
      expect(read).toBe(false)
    }
    expect(t.rows.map((r) => r.outcome)).toEqual(callers.map(() => 'not_allowed'))
    t.db.close()
  })
})

describe('owner goals from a portal’s window (ADR-0094)', () => {
  const DAILY = 'todo.daily'
  const TODO_USES = [
    'nudges.setLight',
    'nudges.setTime',
    'nudges.clearLight',
    'nudges.setBack',
    'nudges.allowLock',
    'nudges.list',
    'nudges.removeGoal',
  ]
  /** A synthetic portal with To-do's id, whose `todo.daily` holds the owner's goals. */
  const todo = goalsPortal('todo', { known: new Set(), done: new Set() }, TODO_USES)
  const todoDoor = ownersDoorCaller('todo')

  it('sets, moves, renames and lists a goal by its key, with its lights and minutes', () =>
    at('2026-11-19T08:00:00.000Z', async () => {
      const t = await setup(undefined, undefined, [todo])
      const call = (name: string, input: object, caller = todoDoor) =>
        t.host.call(name, input, { caller })
      const a = { nudge: DAILY, time: '23:00', light: '11', key: 'item-a', title: 'Item A' }
      expect(await call('nudges.setLight', a)).toEqual({
        ok: true,
        output: { nudge: DAILY, time: '23:00', light: '11', key: 'item-a' },
      })
      const b = { nudge: DAILY, time: '22:00', light: '12', key: 'item-b', title: 'Item B' }
      expect(await call('nudges.setLight', b)).toMatchObject({ ok: true })
      // No key on a goals nudge, a key on a plain lock nudge, a new goal with no title: refused.
      const tries: [string, object, string][] = [
        ['nudges.setLight', { nudge: DAILY, time: '23:00', light: '12' }, 'bad_goal'],
        ['nudges.setLight', { ...b, key: 'item-c', title: undefined }, 'refused'],
        ['nudges.setTime', { nudge: DAILY, time: '21:00', key: 'item-gone' }, 'no_rule'],
      ]
      for (const [name, input, error] of tries) {
        expect(await call(name, input), JSON.stringify(input)).toMatchObject({ ok: false, error })
      }
      const keyed = { nudge: LOCK_NUDGE, time: '10:00', light: '12', key: 'item-b' }
      expect(await call('nudges.setLight', keyed, door)).toMatchObject({ error: 'bad_goal' })
      // A title without a key is refused; with one, it renames that goal and moves only it.
      const titled = { nudge: LOCK_NUDGE, time: '10:00', title: 'Item X' }
      expect(await call('nudges.setTime', titled, door)).toMatchObject({ error: 'bad_goal' })
      const move = { nudge: DAILY, time: '21:30', key: 'item-a', title: 'Item A2' }
      expect(await call('nudges.setTime', move)).toEqual({
        ok: true,
        output: { nudge: DAILY, time: '21:30', key: 'item-a' },
      })
      expect(await call('nudges.setBack', { light: '11', minutes: 30 })).toMatchObject({ ok: true })
      // To-do's own code lists its own rules only, each goal with its key, lights and minutes.
      const code = t.host.context('todo', new AbortController().signal)
      expect(await code.call('nudges.list', {})).toEqual({
        rules: [
          {
            name: DAILY,
            goal: 'Item A2',
            time: '21:30',
            nextStart: '2026-11-19T21:30:00.000Z',
            on: true,
            key: 'item-a',
            lights: ['11'],
            backAfter: { '11': 30 },
          },
          {
            name: DAILY,
            goal: 'Item B',
            time: '22:00',
            nextStart: '2026-11-19T22:00:00.000Z',
            on: true,
            key: 'item-b',
            lights: ['12'],
            backAfter: { '12': 5 },
          },
        ],
        lock: { ready: true, why: null },
        paused: null,
      })
      t.db.close()
    }))

  it('refuses To-do another portal’s nudge and a light another rule holds, audited, writing nothing', async () => {
    const t = await setup(undefined, undefined, [todo])
    const rule = { nudge: LOCK_NUDGE, time: '10:00', light: '12' }
    expect(await t.host.call('nudges.setLight', rule, { caller: door })).toMatchObject({ ok: true })
    // Another portal's goal holds light 13, in a master whose portal isn't running.
    const other = goalsPortal('zorbulon', { known: new Set(), done: new Set() })
    const z = { 'item-z': { title: 'Item Z', time: '20:00', addLight: '13' } }
    await t.masters.update(other, { nudges: { 'zorbulon.daily': { on: true, goals: z } } })
    const before = JSON.stringify(t.masters.values('zorbgoal'))
    const tries: [string, object][] = [
      ['nudges.setLight', { ...rule, light: '11' }],
      ['nudges.setTime', { nudge: LOCK_NUDGE, time: '11:00' }],
      ['nudges.removeGoal', { nudge: LOCK_NUDGE, key: 'item-a' }],
      ['nudges.setLight', { nudge: DAILY, time: '23:00', light: '12', key: 'item-a', title: 'A' }],
      ['nudges.setLight', { nudge: DAILY, time: '23:00', light: '13', key: 'item-a', title: 'A' }],
      ['nudges.clearLight', { light: '12' }],
      ['nudges.clearLight', { light: '13' }],
      ['nudges.setBack', { light: '12', minutes: 30 }],
      ['nudges.switchOff', { nudge: DAILY }],
    ]
    for (const [name, input] of tries) {
      const outcome = await t.host.call(name, input, { caller: todoDoor })
      expect(outcome, name).toMatchObject({ ok: false, error: 'not_allowed' })
    }
    expect(t.rows.slice(1).map((r) => [r.callerId, r.action, r.outcome])).toEqual(
      tries.map(([name]) => ['todo', name, 'not_allowed']),
    )
    await t.masters.refresh()
    expect(JSON.stringify(t.masters.values('zorbgoal'))).toBe(before)
    expect(t.masters.values('todo').nudges).toEqual({})
    expect(t.masters.values('zorbulon').nudges['zorbulon.daily']?.goals).toMatchObject({
      'item-z': { lights: ['13'] },
    })
    // Its list leaves out the other portal's rule.
    const code = t.host.context('todo', new AbortController().signal)
    expect(await code.call('nudges.list', {})).toMatchObject({ rules: [] })
    t.db.close()
  })
})

describe('the allow-list', () => {
  const portal = (id: string, uses: string[]): PluginDef =>
    definePlugin({
      manifest: defineManifest({
        id,
        name: id,
        version: '0.0.0',
        description: 'test',
        apiVersion: SDK_API_VERSION,
        uses,
      }),
    })

  // Fourteen actions since ADR-0094 (`nudges.removeGoal`, and To-do beside Red Light on every
  // `nudges.*` but `switchOff`); thirteen since #1262 (`automations.eventsFor`, a read); twelve
  // since #740: `nudges.list`, a read for Red Light's due view (ADR-0037's note), the one pair
  // its portal's own code may call too.
  // Fifteen since ADR-0097: `nudges.pause`, the pause of every lock rule, Red Light's alone.
  it('is these pairs, and grows only with an ADR (ADR-0037, ADR-0068, ADR-0094, ADR-0097)', () => {
    expect([...PORTAL_CODE_READS]).toEqual(['nudges.list'])
    expect([...PORTAL_CORE_ACTIONS].map(([n, p]) => [n, [...p]])).toEqual([
      ['nudges.setTime', ['red-light', 'todo']],
      ['nudges.switchOff', ['red-light']],
      ['nudges.clearLight', ['red-light', 'todo']],
      ['nudges.setLight', ['red-light', 'todo']],
      ['nudges.allowLock', ['red-light', 'todo']],
      ['nudges.setBack', ['red-light', 'todo']],
      ['nudges.list', ['red-light', 'todo']],
      ['nudges.removeGoal', ['red-light', 'todo']],
      ['nudges.pause', ['red-light']],
      ['automations.checkOwn', ['hue']],
      ['automations.saveOwn', ['hue']],
      ['automations.switchOwn', ['hue']],
      ['automations.removeOwn', ['hue']],
      ['automations.ownFor', ['hue']],
      ['automations.eventsFor', ['hue']],
    ])
  })

  it('admits its portal and refuses a near name, another portal and the id nudges', () => {
    expect(() => new PluginRegistry([scorePortal()])).not.toThrow()
    expect(usesTargets([scorePortal()])).toEqual([])
    expect(() => new PluginRegistry([scorePortal(['nudges.setTimeX'])])).toThrow(/core's/)
    expect(() => new PluginRegistry([portal('zorbulon', ['nudges.setTime'])])).toThrow(/core's/)
    expect(() => new PluginRegistry([portal('zorbulon', ['nudges.list'])])).toThrow(/core's/)
    expect(() => portal('zorbulon', ['nudges.*'])).toThrow(/exact/)
    expect(() => new PluginRegistry([portal('nudges', [])])).toThrow(/reserved/)
    expect(usesTargets([portal('zorbulon', ['nudges.setTime'])])).toHaveLength(1)
  })
})

describe('POST /v1/actions/nudges.setTime', () => {
  it('opens only for the exact scope or admin, meets Never in the portal master, and audits', async () => {
    const home = await tempHome()
    const admin = randomToken()
    const core = await startCore(testConfig(home.home, { bootstrapToken: admin }), {
      stdout: false,
      plugins: [goal, scorePortal()],
    })
    const tokens = {
      widget: ['plugin:red-light'],
      wild: ['plugin:*'],
      other: ['plugin:zorbgoal'],
      named: ['plugin:zorbgoal'],
    }
    const minted: Record<string, string> = {}
    for (const [name, scopes] of Object.entries(tokens)) {
      minted[name] = randomToken()
      // "named" is called red-light, which must not count: only the scope decides.
      core.tokens.addEphemeral(minted[name], name === 'named' ? 'red-light' : name, scopes)
    }
    const api = async (path: string, token: string, body?: object, method = 'POST') => {
      const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1${path}`, {
        method: body === undefined ? 'GET' : method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      return { status: res.status, body: (await res.json()) as Record<string, unknown> }
    }
    const set = (token: string, time: string) =>
      api('/actions/nudges.setTime', token, { nudge: LOCK_NUDGE, time })
    try {
      for (const name of ['wild', 'other', 'named']) {
        expect((await set(minted[name] ?? '', '10:00')).status, name).toBe(403)
      }
      expect((await set(minted.widget ?? '', '10:00')).status).toBe(200)
      expect((await set(admin, '10:15')).status).toBe(200)
      // They ship at auto, shown so in the naming portal's master, where the owner sets Never.
      const before = JSON.stringify((await api('/masters', admin)).body)
      expect(before).toContain(
        `{"action":"nudges.setTime","label":"Change a lock rule's time","mutates":true,"may":"auto"}`,
      )
      const never = await api(
        '/masters/red-light',
        admin,
        { may: { 'nudges.setTime': 'never' } },
        'PATCH',
      )
      expect(never.status).toBe(200)
      expect(await set(minted.widget ?? '', '10:30')).toMatchObject({
        status: 409,
        body: { error: 'not_allowed' },
      })
      const off = await api('/actions/nudges.switchOff', minted.widget ?? '', { nudge: LOCK_NUDGE })
      expect(off).toEqual({ status: 200, body: { output: { nudge: LOCK_NUDGE, on: false } } })
      const audit = (await api('/audit?limit=20', admin)).body.rows as AuditRow[]
      expect(audit.map((r) => [r.callerKind, r.callerId, r.outcome]).reverse()).toEqual([
        ['http', 'none', 'forbidden'],
        ['http', 'none', 'forbidden'],
        ['http', 'none', 'forbidden'],
        ['http', 'red-light', 'ok'],
        ['http', 'admin', 'ok'],
        ['http', 'red-light', 'not_allowed'],
        ['http', 'red-light', 'ok'],
      ])
      const wants = (await api('/masters', admin)).body
      expect(JSON.stringify(wants)).toContain('10:15')
    } finally {
      await core.stop('test done')
      await home.cleanup()
    }
  })
})
