// A rule's change to a light a lock holds waits for the lock to end (#1257, ADR-0068 decision 1
// and condition 7), with the fake bridge and a fake clock. Invented rooms, lights and a scene.
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { dashboard, paint } from '../contract.ts'
import { huePlugin } from '../server/index.ts'
import { xyFor } from '../server/paint.ts'
import { afterLock, lockRooms } from '../server/schema.ts'
import { fakeBridge, secrets, type FakeGroup, type FakeLight } from './fake-bridge.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')
const at = (minutes: number) => ({ now: new Date(T0.getTime() + minutes * 60_000) })
/** A call an automation's run made. */
const rule = (minutes: number): FakeContextOptions => ({
  ...at(minutes),
  automation: 'core.lights1',
})
const KEY_A = 'zorbulon:2026-03-01'
const KEY_B = 'quixel:2026-03-01'
const ANY = { name: 'any', state: { on: true } }
const RED = xyFor('#ff0000', ANY)
const GREEN = xyFor('#00ff00', ANY)

/** Room A: two colour lights (one on in whites, one off) and two white-only ones; Room B: one. */
function setup() {
  const lights: Record<string, FakeLight> = {
    '21': {
      name: 'Lamp one',
      state: { on: true, bri: 200, colormode: 'ct', ct: 300, xy: [0.45, 0.41], reachable: true },
    },
    '22': {
      name: 'Lamp two',
      state: { on: false, bri: 150, colormode: 'xy', xy: [0.3, 0.3], reachable: true },
    },
    '23': { name: 'Lamp three', state: { on: true, bri: 180, colormode: 'ct', ct: 366 } },
    '24': { name: 'Lamp four', state: { on: false, bri: 90, colormode: 'ct', ct: 250 } },
    '25': {
      name: 'Lamp five',
      state: { on: true, bri: 120, colormode: 'xy', xy: [0.2, 0.3], reachable: true },
    },
  }
  const groups: Record<string, FakeGroup> = {
    '7': { name: 'Room A', type: 'Room', lights: ['21', '22', '23', '24'] },
    '8': { name: 'Room B', type: 'Room', lights: ['25'] },
  }
  const bridge = fakeBridge({
    lights,
    groups,
    scenes: {
      s9: {
        name: 'Evening',
        type: 'GroupScene',
        group: '7',
        lastupdated: '2026-01-01T00:00:00',
        lightstates: {
          '21': { on: true, bri: 50, xy: [0.15, 0.06] },
          '22': { on: true, bri: 60, xy: [0.5, 0.4] },
        },
      },
    },
  })
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const db = testDb(plugin.migrations)
  const lines: unknown[] = []
  const log = (level: string) => (obj: object, msg?: string) => lines.push({ level, obj, msg })
  const make = (o: FakeContextOptions = {}) =>
    fakeContext({
      now: T0,
      secrets: secrets(),
      db,
      log: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
      ...o,
    })
  const run = async (name: string, input: object, o: FakeContextOptions = {}) => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return await a.run(a.contract.input.parse(input), make(o).ctx)
  }
  const poll = async (o: FakeContextOptions = {}) => {
    await plugin.jobs.find((j) => j.name === 'hue.poll')?.run(make(o).job)
  }
  const puts = () => bridge.calls.filter((c) => c.method === 'PUT')
  const putsSince = (n: number) => puts().slice(n)
  const state = (id: string) => bridge.light(id).state
  const kept = () => db.select().from(afterLock)
  return { db, lines, run, poll, puts, putsSince, state, kept }
}

describe('a rule on a locked light (#1257)', () => {
  it("keeps an automation's change to a locked light, sends nothing, and the poll counts no change", async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    await s.poll(at(1))
    const n = s.puts().length
    const out = dashboard.output.parse(
      await s.run('hue.apply', { kind: 'light', id: '21', ct: 400 }, rule(2)),
    )
    expect(out.error).toBeNull()
    expect(s.putsSince(n)).toEqual([])
    expect(await s.kept()).toEqual([
      {
        light: '21',
        state: { on: true, colormode: 'ct', ct: 400 },
        keptAt: at(2).now.toISOString(),
      },
    ])
    // The light still shows the lock: no set-back, at once or later.
    for (const m of [3, 4, 10]) await s.poll(at(m))
    expect(s.putsSince(n)).toEqual([])
    expect(s.state('21').xy).toEqual(RED)
    // Logs carry counts only.
    expect(s.lines).toContainEqual({
      level: 'info',
      obj: { kept: 1, sent: 0 },
      msg: "a rule's change waits for the lock",
    })
  })

  it('gives the light its kept state when the lock ends, and the others their snapshot', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    await s.run('hue.apply', { kind: 'light', id: '21', ct: 400 }, rule(1))
    const n = s.puts().length
    expect(await s.run('hue.unlock', { key: KEY_A }, at(2))).toEqual({
      released: true,
      restored: 3,
    })
    expect(s.putsSince(n).map((c) => [c.path, c.body])).toEqual([
      ['/lights/21/state', { on: true, bri: 200, ct: 400, transitiontime: 20 }],
      ['/lights/22/state', { on: false, bri: 150, xy: [0.3, 0.3], transitiontime: 20 }],
      ['/lights/23/state', { on: true, bri: 180, ct: 366, transitiontime: 20 }],
    ])
    await s.poll(at(2.1))
    expect(await s.db.select().from(lockRooms)).toEqual([])
    expect(await s.kept()).toEqual([])
  })

  it('changes the free lights of a room now and its locked light after the lock, a scene too', async () => {
    const s = setup()
    await s.run('hue.lock', { lights: ['21'], key: KEY_A, fadeMinutes: 0 })
    const n = s.puts().length
    await s.run('hue.apply', { kind: 'room', id: '7', on: true, bri: 100 }, rule(1))
    // The free lights one by one, never the room's group write.
    expect(s.putsSince(n).map((c) => c.path)).toEqual([
      '/lights/22/state',
      '/lights/23/state',
      '/lights/24/state',
    ])
    expect([s.state('22').bri, s.state('23').bri, s.state('24').on]).toEqual([100, 100, true])
    // A scene goes light by light, from its light states.
    const set = await s.run('hue.set', { target: 'Room A', scene: 'Evening' }, rule(2))
    expect(set).toMatchObject({ ok: true, type: 'group' })
    expect(s.state('22')).toMatchObject({ on: true, bri: 60, xy: [0.5, 0.4] })
    expect(s.state('21').xy).toEqual(RED)
    await s.run('hue.unlock', { key: KEY_A }, at(3))
    expect(s.state('21')).toMatchObject({ on: true, bri: 50, colormode: 'xy', xy: [0.15, 0.06] })
  })

  it("sets back the owner's own change to a locked light as today: the body, Silas, a dimmer", async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    await s.poll(at(1))
    const n = s.puts().length
    // Silas and the body: sent to the bridge, and the refresh each ends with sets them back.
    await s.run('hue.paint', { lights: [{ light: 'Lamp one', color: '#0000ff' }] }, at(2))
    await s.run('hue.apply', { kind: 'light', id: '22', on: false }, at(2))
    expect(s.putsSince(n).map((c) => c.path)).toEqual([
      '/lights/21/state',
      '/lights/21/state',
      '/lights/22/state',
      '/lights/22/state',
    ])
    expect([s.state('21').xy, s.state('22').on]).toEqual([RED, true])
    // A dimmer changes the light on the bridge: the poll sets it back.
    s.state('23').bri = 254
    await s.poll(at(3))
    expect(s.state('23').bri).toBe(1)
    expect(await s.kept()).toEqual([])
    // Nothing kept: the lock ends on the snapshot.
    await s.run('hue.unlock', { key: KEY_A }, at(4))
    expect(s.state('21')).toMatchObject({ on: true, bri: 200, colormode: 'ct', ct: 300 })
  })

  it('reads heldBy game on hue.dashboard for a light the game holds, as the locks are now', async () => {
    const s = setup()
    const heldBy = async (o: FakeContextOptions = {}) => {
      const d = dashboard.output.parse(await s.run('hue.dashboard', {}, o))
      return Object.fromEntries(d.rooms.flatMap((r) => r.lights.map((l) => [l.id, l.heldBy])))
    }
    expect(Object.values(await heldBy())).toEqual([null, null, null, null, null])
    // A lock since the last read shows at once.
    await s.run('hue.lock', { lights: ['25'], key: KEY_A, fadeMinutes: 0 })
    expect(await heldBy()).toEqual({ '21': null, '22': null, '23': null, '24': null, '25': 'game' })
    await s.run('hue.unlock', { key: KEY_A }, at(1))
    expect((await heldBy(at(1)))['25']).toBeNull()
  })

  it('gives a light under a room lock and its own set its kept state once both end, the latest winning', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    await s.run('hue.lock', { lights: ['21'], key: KEY_B, fadeMinutes: 0 }, at(1))
    const painted = paint.output.parse(
      await s.run(
        'hue.paint',
        { lights: [{ light: 'Lamp one', color: '#00ff00', brightness: 50 }] },
        rule(2),
      ),
    )
    expect(painted.ok).toBe(true)
    await s.run('hue.apply', { kind: 'light', id: '21', on: false }, rule(3))
    // The room ends first: its other lights go back, and 21 stays red for its set.
    await s.run('hue.unlock', { key: KEY_A }, at(4))
    await s.poll(at(4.1))
    expect(s.state('21').xy).toEqual(RED)
    expect((await s.kept()).map((k) => k.light)).toEqual(['21'])
    // The set ends: 21 takes the latest state, off, over the green given before.
    await s.run('hue.unlock', { key: KEY_B }, at(5))
    expect(s.state('21')).toMatchObject({ on: false, bri: 127, xy: GREEN })
    await s.poll(at(5.1))
    expect(await s.db.select().from(lockRooms)).toEqual([])
    expect(await s.kept()).toEqual([])
  })
})
