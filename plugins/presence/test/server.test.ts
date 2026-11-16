// Presence with a fake clock and a fake probe: arriving and leaving, the pause, the setup step,
// the delete and the prunes, and that no address leaves the secret. Synthetic devices only
// ("Device A"), with documentation addresses (RFC 7042, RFC 5737).
import type { PluginContext, PluginDb, PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  forget,
  kept,
  setPaused,
  setSettings,
  status,
  type Kept,
  type Status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import plugin, {
  DERIVED_KEEP_MS,
  DEVICES_SECRET,
  presencePlugin,
  RAW_KEEP_MS,
  SETUP_STEP,
} from '../server/index.ts'
import type { Device, Probe } from '../server/probe.ts'
import { changes, sightings } from '../server/schema.ts'

const T0 = new Date('2026-01-02T03:04:00.000Z')
const MAC = '00-00-5e-00-53-01'
const IP = '192.0.2.10'
const NAMED = JSON.stringify([
  { id: 'Device A', mac: MAC.toUpperCase().replaceAll('-', ':'), ip: IP },
])
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000)

/** A fake probe: sees the named devices while `here` is true; counts its looks. */
class FakeProbe implements Probe {
  here = false
  looks = 0
  during: (() => Promise<void>) | null = null
  fail = false
  async look(devices: readonly Device[]): Promise<string[]> {
    this.looks++
    await this.during?.()
    // A real probe's failure can carry the command line: it must never reach a log.
    if (this.fail) throw new Error(`Command failed: ping -n 1 -w 500 ${IP} (${MAC})`)
    return this.here ? devices.map((d) => d.id) : []
  }
}

/** One home: a database, the secret, a fake probe, and every emit and log line it makes. */
function home(opts: { named?: string | null; db?: PluginDb; probe?: FakeProbe } = {}) {
  const db = opts.db ?? testDb(plugin.migrations)
  const stored = new Map<string, string>()
  const named = opts.named === undefined ? NAMED : opts.named
  if (named !== null) stored.set(DEVICES_SECRET, named)
  const probe = opts.probe ?? new FakeProbe()
  const def = presencePlugin({ probe })
  const emitted: { topic: string; payload: unknown }[] = []
  const dropped: string[] = []
  const lines: string[] = []
  const line = (obj: object, msg?: string) => lines.push(JSON.stringify({ obj, msg }))
  const log: PluginLogger = { debug: line, info: line, warn: line, error: line }
  const at = (now: Date) => {
    const fake = fakeContext({ now, db, secrets: stored, log })
    // One shared record across the contexts of a moving clock.
    const ctx: PluginContext = {
      ...fake.ctx,
      emit: (event, payload) => {
        fake.ctx.emit(event, payload)
        emitted.push(fake.emitted.at(-1) ?? { topic: '', payload: null })
      },
      dropRetained: (event) => {
        dropped.push(event.topic)
      },
    }
    return ctx
  }
  const job = (name: string) => {
    const found = def.jobs.find((j) => j.name === name)
    if (found === undefined) throw new Error('no such job')
    return found
  }
  const run = async (name: string, now: Date) => {
    await job(name).run({ ...at(now), scheduledFor: now })
  }
  const call = async <C extends { name: string; output: z.ZodType }>(
    contract: C,
    input: object,
    now = T0,
  ): Promise<z.output<C['output']>> => {
    const action = def.actions.find((a) => a.contract.name === contract.name)
    if (action === undefined) throw new Error('no such action')
    return contract.output.parse(await action.run(input, at(now))) as z.output<C['output']>
  }
  const statusOf = async (now = T0) => await def.status?.(at(now))
  return { db, def, probe, emitted, dropped, lines, at, run, call, statusOf, stored }
}

const topics = (e: { topic: string }[]) => e.map((x) => x.topic)

describe('the Presence portal', () => {
  it('arrives on one sighting; 11 minutes without one change nothing; at 12 it leaves', async () => {
    const h = home()
    h.probe.here = true
    await h.run('presence.check', T0)
    expect(h.emitted).toEqual([
      { topic: 'presence.state', payload: { home: true, since: T0.toISOString() } },
      { topic: 'presence.arrived', payload: { at: T0.toISOString() } },
      { topic: 'presence.updated', payload: { at: T0.toISOString() } },
    ])
    h.emitted.length = 0
    h.probe.here = false
    for (let m = 1; m <= 11; m++) await h.run('presence.check', minutes(m))
    expect(h.emitted).toEqual([])
    expect((await h.call(status, {})).home).toBe(true)
    await h.run('presence.check', minutes(12))
    // It left at the last sighting.
    expect(h.emitted).toEqual([
      { topic: 'presence.state', payload: { home: false, since: T0.toISOString() } },
      { topic: 'presence.left', payload: { at: T0.toISOString() } },
      { topic: 'presence.updated', payload: { at: minutes(12).toISOString() } },
    ])
    expect(await h.call(status, {})).toMatchObject({ home: false, since: T0.toISOString() })
    // Back again: one sighting is enough.
    h.emitted.length = 0
    h.probe.here = true
    await h.run('presence.check', minutes(30))
    expect(topics(h.emitted)).toEqual(['presence.state', 'presence.arrived', 'presence.updated'])
  })

  it('takes the away time from its setting', async () => {
    const h = home()
    await h.call(setSettings, { awayAfterMinutes: 20 })
    h.probe.here = true
    await h.run('presence.check', T0)
    h.probe.here = false
    await h.run('presence.check', minutes(19))
    expect((await h.call(status, {})).home).toBe(true)
    await h.run('presence.check', minutes(20))
    expect(await h.call(status, {})).toMatchObject({ home: false, awayAfterMinutes: 20 })
  })

  it('puts the stored state on the bus at its first check after a start, once', async () => {
    const before = home()
    before.probe.here = true
    await before.run('presence.check', T0)
    // Core started again: a new plugin on the same database, and the probe fails this time.
    const probe = new FakeProbe()
    probe.fail = true
    const after = home({ db: before.db, probe })
    await after.run('presence.check', minutes(1))
    await after.run('presence.check', minutes(2))
    expect(after.emitted).toEqual([
      { topic: 'presence.state', payload: { home: true, since: T0.toISOString() } },
    ])
    expect(await after.statusOf()).toMatchObject({ state: 'failing' })
  })

  it('never asks the probe while paused, and publishes nothing then', async () => {
    const h = home()
    await h.call(setPaused, { paused: true })
    h.probe.here = true
    await h.run('presence.check', T0)
    expect(h.probe.looks).toBe(0)
    expect(h.emitted).toEqual([])
    await h.call(setPaused, { paused: false })
    await h.run('presence.check', minutes(1))
    expect(h.probe.looks).toBe(1)
    expect((await h.call(status, {})).home).toBe(true)
  })

  it('drops a reading that comes back after a pause, unread', async () => {
    const h = home()
    h.probe.here = true
    h.probe.during = async () => {
      await h.call(setPaused, { paused: true })
    }
    await h.run('presence.check', T0)
    expect(h.probe.looks).toBe(1)
    expect(h.emitted).toEqual([])
    expect(await h.call(kept, {})).toMatchObject({ sightings: { count: 0 }, changes: { count: 0 } })
  })

  it('needs setup with no devices or a secret that is not a list of them, and looks for nothing', async () => {
    const none = home({ named: null })
    expect(await none.statusOf()).toEqual({ state: 'needs-setup', step: SETUP_STEP })
    expect((await none.call(status, {})).setup).toBe(SETUP_STEP)
    await none.run('presence.check', T0)
    expect(none.probe.looks).toBe(0)
    // An address that would smuggle an argument onto ping's command line is refused.
    const bad = home({ named: JSON.stringify([{ id: 'Device A', mac: MAC, ip: '-t' }]) })
    expect(await bad.statusOf()).toMatchObject({ state: 'needs-setup' })
    await bad.run('presence.check', T0)
    expect(bad.probe.looks).toBe(0)
    expect(await home().statusOf()).toEqual({ state: 'ready' })
  })

  it('forgets every sighting and change, drops its retained state, and keeps the settings', async () => {
    const h = home()
    await h.call(setSettings, { awayAfterMinutes: 30 })
    h.probe.here = true
    await h.run('presence.check', T0)
    expect((await h.call(kept, {})).changes.count).toBe(1)
    const left: Kept = await h.call(forget, {}, minutes(1))
    const empty = { count: 0, oldest: null, newest: null }
    expect(left).toEqual({ sightings: empty, changes: empty, recent: [] })
    expect(h.dropped).toEqual(['presence.state'])
    expect(await h.call(status, {})).toMatchObject({
      home: false,
      since: null,
      awayAfterMinutes: 30,
    })
    expect(h.stored.get(DEVICES_SECRET)).toBe(NAMED)
  })

  it('prunes sightings after 24 hours and changes after 400 days, and reads no older sighting', async () => {
    const h = home()
    const old = (ms: number) => new Date(T0.getTime() - ms).toISOString()
    const row = { createdAt: old(RAW_KEEP_MS * 2), updatedAt: old(RAW_KEEP_MS * 2) }
    const sighting = (id: string, deviceId: string, ms: number) =>
      h.db.insert(sightings).values({ id, deviceId, seenAt: old(ms), ...row })
    const change = (id: string, kind: 'arrived' | 'left', ms: number) =>
      h.db.insert(changes).values({ id, kind, at: old(ms), day: old(ms).slice(0, 10), ...row })
    await h.db.batch([
      sighting('s-old', 'Device A', RAW_KEEP_MS + 60_000),
      sighting('s-new', 'Device B', RAW_KEEP_MS - 60_000),
      change('c-old', 'left', DERIVED_KEEP_MS + 60_000),
      change('c-new', 'arrived', DERIVED_KEEP_MS - 60_000),
      change('c-home', 'arrived', RAW_KEEP_MS + 60_000),
    ])
    // Not pruned yet, the day-old sighting of Device A still isn't read: no sighting for the away
    // time while looking makes it away, then, at the time it decided.
    await h.run('presence.check', T0)
    expect((await h.call(status, {})).home).toBe(true)
    await h.run('presence.check', minutes(12))
    expect(await h.call(status, {})).toMatchObject({
      home: false,
      since: minutes(12).toISOString(),
    })
    await h.run('presence.prune', T0)
    const after = await h.call(kept, {})
    // What is just inside each limit stays.
    expect(after.sightings).toMatchObject({ count: 1, oldest: old(RAW_KEEP_MS - 60_000) })
    expect(after.changes).toEqual({
      count: 3,
      oldest: old(DERIVED_KEEP_MS - 60_000),
      newest: minutes(12).toISOString(),
    })
    expect(after.recent.map((r) => r.kind)).toEqual(['left', 'arrived', 'arrived'])
  })

  it('counts the away time from the end of a pause or of failed looks, never across them', async () => {
    const h = home()
    h.probe.here = true
    await h.run('presence.check', T0)
    h.probe.here = false
    await h.call(setPaused, { paused: true }, minutes(1))
    await h.call(setPaused, { paused: false }, minutes(60))
    await h.run('presence.check', minutes(60))
    await h.run('presence.check', minutes(71))
    expect((await h.call(status, {})).home).toBe(true)
    // Failed looks are a break too.
    h.probe.fail = true
    await h.run('presence.check', minutes(72))
    h.probe.fail = false
    await h.run('presence.check', minutes(80))
    await h.run('presence.check', minutes(91))
    expect((await h.call(status, {})).home).toBe(true)
    await h.run('presence.check', minutes(92))
    // Twelve minutes of looking with no sighting: it left at the last sighting.
    expect(await h.call(status, {})).toMatchObject({ home: false, since: T0.toISOString() })
  })

  it('is failing while its prune fails', async () => {
    const db = testDb(plugin.migrations)
    const broken = new Proxy(db, {
      get: (target, key) =>
        key === 'batch'
          ? () => Promise.reject(new Error('disk full'))
          : (Reflect.get(target, key, target) as unknown),
    })
    const h = home({ db: broken })
    await expect(h.run('presence.prune', T0)).rejects.toThrow('The prune of old readings failed')
    expect(await h.statusOf()).toMatchObject({ state: 'failing' })
  })

  it('lets no address reach an event, a log line, a table or an answer', async () => {
    const h = home()
    h.probe.here = true
    await h.run('presence.check', T0)
    h.probe.here = false
    await h.run('presence.check', minutes(12))
    h.probe.fail = true
    await h.run('presence.check', minutes(13))
    const answers: (Status | Kept)[] = [await h.call(status, {}), await h.call(kept, {})]
    await h.call(setPaused, { paused: true })
    answers.push(await h.call(forget, {}))
    const tables = [await h.db.select().from(sightings), await h.db.select().from(changes)]
    const everything = JSON.stringify([h.emitted, h.lines, answers, tables, await h.statusOf()])
    expect(h.lines.length).toBeGreaterThan(2)
    for (const form of [MAC, MAC.replaceAll('-', ':'), IP, '00-00-5e', '00:00:5e', '192.0.2']) {
      expect(everything.toLowerCase()).not.toContain(form)
    }
  })

  it("is off by default, offers Silas no tool, and keeps the owner's actions to the owner", () => {
    expect(manifest.offByDefault).toBe(true)
    expect(manifest.devOnly).toBeUndefined()
    expect(plugin.actions.filter((a) => a.contract.tool)).toEqual([])
    for (const name of [
      'presence.kept',
      'presence.forget',
      'presence.setPaused',
      'presence.setSettings',
    ]) {
      const action = plugin.actions.find((a) => a.contract.name === name)
      expect(action?.contract.automatable, name).toBe(false)
      expect(manifest.master?.may?.[name], name).toBe('never')
    }
    const check = plugin.jobs.find((j) => j.name === 'presence.check')
    expect(check).toMatchObject({ schedule: '* * * * *', quiet: true, catchUp: false })
  })
})
