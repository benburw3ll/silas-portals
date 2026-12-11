// Room locks and cues (#489), with the fake bridge and a fake clock. Synthetic rooms and lights.
import type { PluginDb } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { cue, lights as lightsList, lock, unlock } from '../contract.ts'
import { huePlugin } from '../server/index.ts'
import { xyFor } from '../server/paint.ts'
import { holds, keptLights, lockRooms, locks } from '../server/schema.ts'
import { fakeBridge, secrets, type FakeGroup, type FakeLight } from './fake-bridge.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')
const at = (minutes: number) => ({ now: new Date(T0.getTime() + minutes * 60_000) })
const KEY_A = 'zorbulon:2026-03-01'
const KEY_B = 'quixel:2026-03-01'

/** Room A: a colour light on (in whites), a colour light off, a white-only light on and one off. */
function lockBridge() {
  const lights: Record<string, FakeLight> = {
    '21': {
      name: 'Lamp one',
      state: { on: true, bri: 200, colormode: 'ct', ct: 300, xy: [0.45, 0.41], reachable: true },
    },
    '22': {
      name: 'Lamp two',
      state: { on: false, bri: 150, colormode: 'xy', xy: [0.3, 0.3], reachable: true },
    },
    '23': {
      name: 'Lamp three',
      state: { on: true, bri: 180, colormode: 'ct', ct: 366, reachable: true },
    },
    '24': {
      name: 'Lamp four',
      state: { on: false, bri: 90, colormode: 'ct', ct: 250, reachable: true },
    },
    '25': {
      name: 'Lamp five',
      state: { on: true, bri: 120, colormode: 'xy', xy: [0.2, 0.3], reachable: true },
    },
  }
  const groups: Record<string, FakeGroup> = {
    '7': { name: 'Room A', type: 'Room', lights: ['21', '22', '23', '24'] },
    '8': { name: 'Room B', type: 'Room', lights: ['25'] },
    '9': { name: 'Zone A', type: 'Zone', lights: ['21', '25'] },
  }
  return fakeBridge({ lights, groups, scenes: {} })
}

const RED = xyFor('#ff0000', { name: 'any', state: { on: true } })

function setup(opts: { bridge?: ReturnType<typeof lockBridge>; db?: PluginDb } = {}) {
  const bridge = opts.bridge ?? lockBridge()
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const db = opts.db ?? testDb(plugin.migrations)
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
    const f = make(o)
    return { out: await a.run(a.contract.input.parse(input), f.ctx), f }
  }
  const poll = async (o: FakeContextOptions = {}) => {
    const f = make(o)
    await plugin.jobs.find((j) => j.name === 'hue.poll')?.run(f.job)
    return f
  }
  const puts = () => bridge.calls.filter((c) => c.method === 'PUT')
  const putsSince = (n: number) => puts().slice(n)
  const state = (id: string) => bridge.light(id).state
  return { bridge, plugin, db, lines, make, run, poll, puts, putsSince, state }
}

describe('hue.lock (#489)', () => {
  it('takes one snapshot, then turns the lights one by one over fadeMinutes', async () => {
    const s = setup()
    const { out, f } = await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 6 })
    expect(out).toEqual({ locked: true, lights: 4 })
    // The snapshot is what the lights showed before any change.
    const [room] = await s.db.select().from(lockRooms)
    expect(room?.snapshot).toEqual({
      '21': { on: true, bri: 200, colormode: 'ct', ct: 300, xy: [0.45, 0.41] },
      '22': { on: false, bri: 150, colormode: 'xy', xy: [0.3, 0.3] },
      '23': { on: true, bri: 180, colormode: 'ct', ct: 366 },
      '24': { on: false, bri: 90, colormode: 'ct', ct: 250 },
    })
    expect(f.emitted).toEqual([
      { topic: 'hue.lockChanged', payload: { roomId: '7', locked: true, at: T0.toISOString() } },
    ])
    // Four lights over 6 minutes: due at 0, 2, 4 and 6. The first goes at once.
    expect(s.puts().map((c) => [c.path, c.body])).toEqual([
      ['/lights/21/state', { on: true, xy: RED, transitiontime: 30 }],
    ])
    await s.poll(at(1))
    expect(s.puts()).toHaveLength(1)
    // An unreachable light is skipped, and tried again on the next poll.
    s.state('22').reachable = false
    await s.poll(at(2))
    expect(s.puts()).toHaveLength(1)
    s.state('22').reachable = true
    await s.poll(at(2.2))
    // A light that was off comes on at 40%.
    expect(s.putsSince(1).map((c) => [c.path, c.body])).toEqual([
      ['/lights/22/state', { on: true, xy: RED, bri: 102, transitiontime: 30 }],
    ])
    await s.poll(at(4))
    await s.poll(at(6))
    // A white-only light that was on is dimmed; one that was off stays off.
    expect(s.putsSince(2).map((c) => [c.path, c.body])).toEqual([
      ['/lights/23/state', { on: true, bri: 1, transitiontime: 30 }],
    ])
    expect([s.state('21').on, s.state('22').on, s.state('23').bri, s.state('24').on]).toEqual([
      true,
      true,
      1,
      false,
    ])
    expect((await s.db.select().from(locks))[0]?.state).toBe('held')
  })

  it('sets back what is changed, within one poll, and leaves a clamped red alone', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    // The bridge reports the red it could show, a little off what was sent: still red.
    s.state('21').xy = [RED[0] - 0.012, RED[1] + 0.015]
    const before = s.puts().length
    await s.poll(at(1))
    await s.poll(at(2))
    expect(s.puts()).toHaveLength(before)
    // Changed outside the portal (the Hue app, a switch): the next poll sets it back.
    s.state('23').bri = 120
    s.state('22').on = false
    await s.poll(at(2.5))
    expect([s.state('23').bri, s.state('22').on]).toEqual([1, true])
    // hue.set and hue.apply still run; the refresh each one ends with puts the room back.
    await s.run('hue.set', { target: 'Room A', power: 'off' }, at(3))
    expect([s.state('21').on, s.state('22').on, s.state('23').on]).toEqual([true, true, true])
    await s.run('hue.apply', { kind: 'light', id: '22', hue: 30000, sat: 200 }, at(3))
    expect([s.state('22').colormode, s.state('22').xy, s.state('23').bri]).toEqual(['xy', RED, 1])
    // And then it rests: nothing is written while the room shows the lock.
    const n = s.puts().length
    await s.poll(at(3.1))
    expect(s.puts()).toHaveLength(n)
  })

  it('shares one snapshot between two locks and puts the room back after the second unlock', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    // The same key again changes nothing.
    const n = s.puts().length
    expect((await s.run('hue.lock', { room: '7', key: KEY_A })).out).toEqual({
      locked: true,
      lights: 4,
    })
    const second = await s.run('hue.lock', { room: '7', key: KEY_B }, at(1))
    expect(second.out).toEqual({ locked: true, lights: 4 })
    expect(second.f.emitted).toEqual([])
    expect(s.puts()).toHaveLength(n)
    expect(await s.db.select().from(lockRooms)).toHaveLength(1)

    expect((await s.run('hue.unlock', { key: KEY_A }, at(2))).out).toEqual({
      released: true,
      restored: 0,
    })
    await s.poll(at(2.1))
    expect(s.state('21').xy).toEqual(RED)

    const last = await s.run('hue.unlock', { key: KEY_B }, at(3))
    expect(last.out).toEqual({ released: true, restored: 3 })
    // Each light as its snapshot had it; the white-only light that stayed off isn't touched.
    expect(s.putsSince(n).map((c) => [c.path, c.body])).toEqual([
      ['/lights/21/state', { on: true, bri: 200, ct: 300, transitiontime: 20 }],
      ['/lights/22/state', { on: false, bri: 150, xy: [0.3, 0.3], transitiontime: 20 }],
      ['/lights/23/state', { on: true, bri: 180, ct: 366, transitiontime: 20 }],
    ])
    const done = await s.poll(at(3.1))
    expect(await s.db.select().from(locks)).toEqual([])
    expect(await s.db.select().from(lockRooms)).toEqual([])
    expect(done.emitted.filter((e) => e.topic === 'hue.lockChanged')).toEqual([
      {
        topic: 'hue.lockChanged',
        payload: { roomId: '7', locked: false, at: at(3.1).now.toISOString() },
      },
    ])
    expect((await s.run('hue.unlock', { key: KEY_B })).out).toEqual({
      released: false,
      restored: 0,
    })
  })

  it('retries a failed restore until it takes, never fights the owner, and gives up after 10 minutes', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    s.bridge.refuse.add('/lights/22/state')
    s.bridge.refuse.add('/lights/23/state')
    expect((await s.run('hue.unlock', { key: KEY_A }, at(1))).out).toEqual({
      released: true,
      restored: 1,
    })
    // The owner changes light 21 while the room is put back: the poll leaves it.
    await s.run('hue.apply', { kind: 'light', id: '21', ct: 450 }, at(1.5))
    const n = s.puts().length
    await s.poll(at(2))
    expect(s.putsSince(n).map((c) => c.path)).toEqual(['/lights/22/state', '/lights/23/state'])
    expect(await s.db.select().from(lockRooms)).toHaveLength(1)
    s.bridge.refuse.delete('/lights/22/state')
    await s.poll(at(3))
    expect(s.state('22').on).toBe(false)
    expect(s.state('21').ct).toBe(450)
    // Light 23 never takes: past restore_until the rows go all the same.
    await s.poll(at(10.9))
    expect(await s.db.select().from(locks)).toHaveLength(1)
    const end = await s.poll(at(11))
    expect(await s.db.select().from(locks)).toEqual([])
    expect(await s.db.select().from(lockRooms)).toEqual([])
    expect(end.emitted.find((e) => e.topic === 'hue.lockChanged')?.payload).toMatchObject({
      locked: false,
    })
  })

  it('keeps holding when the write that marks restoring fails, and when a batch fails changes nothing', async () => {
    const s = setup()
    const failing = (method: string) =>
      new Proxy(s.db, {
        get: (t, p, r) =>
          p === method
            ? () => {
                throw new Error('disk full')
              }
            : (Reflect.get(t, p, r) as unknown),
      })
    await expect(
      s.run('hue.lock', { room: '7', key: KEY_A }, { db: failing('batch') }),
    ).rejects.toThrow('disk full')
    expect(s.puts()).toEqual([])
    expect(await s.db.select().from(locks)).toEqual([])

    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    await expect(s.run('hue.unlock', { key: KEY_A }, { db: failing('update') })).rejects.toThrow(
      'disk full',
    )
    expect((await s.db.select().from(locks))[0]?.state).toBe('locking')
    s.state('21').on = false
    await s.poll(at(1))
    expect(s.state('21').on).toBe(true)
  })

  it('ends every lock with hue.unlockAll, and refuses a group sharing a light with a locked one', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    const zone = await s.run('hue.lock', { room: '9', key: KEY_B })
    expect(zone.out).toEqual({ locked: false, lights: 0 })
    expect(zone.f.emitted).toEqual([])
    await s.run('hue.lock', { room: '8', key: KEY_B, fadeMinutes: 0 })
    expect(s.state('25').xy).toEqual(RED)
    expect((await s.run('hue.unlock', { key: 'no-such-key' })).out).toEqual({
      released: false,
      restored: 0,
    })
    expect((await s.run('hue.unlockAll', {}, at(1))).out).toEqual({ released: 2 })
    expect([s.state('21').ct, s.state('25').xy, s.state('22').on]).toEqual([300, [0.2, 0.3], false])
    await s.poll(at(1.1))
    expect(await s.db.select().from(lockRooms)).toEqual([])
  })

  it('ends a lock nobody ended after 20 hours, as hue.unlock would', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    await s.poll(at(20 * 60 - 1))
    expect(s.state('21').xy).toEqual(RED)
    await s.poll(at(20 * 60))
    expect(s.state('21').ct).toBe(300)
    expect(s.state('21').colormode).toBe('ct')
    const end = await s.poll(at(20 * 60 + 0.1))
    expect(end.emitted.find((e) => e.topic === 'hue.lockChanged')?.payload).toMatchObject({
      roomId: '7',
      locked: false,
    })
    expect((await s.run('hue.unlock', { key: KEY_A })).out).toEqual({
      released: false,
      restored: 0,
    })
  })

  it('stops writing a light that never takes the lock, until it changes', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    // The bridge accepts every write but the light doesn't change (a gamut it doesn't report).
    s.state('23').bri = 120
    s.bridge.ignorePuts = true
    for (const m of [1, 2, 3, 4, 5]) await s.poll(at(m))
    const to23 = () => s.puts().filter((c) => c.path === '/lights/23/state')
    expect(to23()).toHaveLength(1 + 3)
    // Someone changes it: it's tried again.
    s.state('23').bri = 90
    await s.poll(at(6))
    expect(to23()).toHaveLength(5)
  })

  it('puts a room back after the bridge was down past restore_until', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    s.bridge.refuse.add('/lights/21/state')
    await s.run('hue.unlock', { key: KEY_A }, at(1))
    s.bridge.down = true
    for (const m of [2, 6, 11]) await s.poll(at(m))
    s.bridge.down = false
    s.bridge.refuse.clear()
    await s.poll(at(15))
    expect(s.state('21').colormode).toBe('ct')
    const end = await s.poll(at(15.1))
    expect(end.emitted.find((e) => e.topic === 'hue.lockChanged')?.payload).toMatchObject({
      locked: false,
    })
  })

  it('keeps a room locked after a restart, its fade worked out from the rows', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 6 })
    // Core stops; the owner switches the first light off meanwhile.
    s.state('21').on = false
    const after = setup({ bridge: s.bridge, db: s.db })
    await after.poll(at(3))
    expect([s.state('21').on, s.state('22').on, s.state('23').bri]).toEqual([true, true, 180])
  })

  it('locks again while being put back, on the old snapshot', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    s.bridge.refuse.add('/lights/21/state')
    await s.run('hue.unlock', { key: KEY_A }, at(1))
    s.bridge.refuse.clear()
    const again = await s.run('hue.lock', { room: '7', key: KEY_B, fadeMinutes: 0 }, at(1.5))
    expect(again.out).toEqual({ locked: true, lights: 4 })
    expect((await s.db.select().from(locks)).map((r) => [r.key, r.state])).toEqual([
      [KEY_B, 'locking'],
    ])
    const [room] = await s.db.select().from(lockRooms)
    expect(room?.snapshot['21']).toEqual({
      on: true,
      bri: 200,
      colormode: 'ct',
      ct: 300,
      xy: [0.45, 0.41],
    })
    expect([s.state('21').xy, s.state('22').on]).toEqual([RED, true])
  })

  it('checks its input at the edge', async () => {
    const s = setup()
    for (const bad of [
      { room: '7', key: 'has space' },
      { room: '7', key: 'x'.repeat(121) },
      { room: '7', key: KEY_A, colour: 'red' },
      { room: '7', key: KEY_A, fadeMinutes: 61 },
      { room: '7', key: KEY_A, fadeMinutes: 2.5 },
      { room: 'Room A', key: KEY_A },
      { room: '7', key: KEY_A, colour: '#000000' },
    ]) {
      expect(lock.input.safeParse(bad).success).toBe(false)
    }
    expect(unlock.input.safeParse({ key: '' }).success).toBe(false)
    await expect(s.run('hue.lock', { room: '99', key: KEY_A })).rejects.toMatchObject({
      code: 'not_found',
    })
    expect(s.puts()).toEqual([])
    // One key, one room.
    await s.run('hue.lock', { room: '7', key: KEY_A })
    await expect(s.run('hue.lock', { room: '8', key: KEY_A })).rejects.toMatchObject({
      code: 'key_busy',
    })
  })
})

describe('lock sets (#642)', () => {
  const sets = async (s: ReturnType<typeof setup>) =>
    (await s.db.select().from(lockRooms)).filter((r) => r.room.startsWith('set-'))

  it('locks one light and puts back that light alone', async () => {
    const s = setup()
    const { out, f } = await s.run('hue.lock', { lights: ['22'], key: KEY_A, fadeMinutes: 0 })
    expect(out).toEqual({ locked: true, lights: 1 })
    const [set] = await sets(s)
    expect(set?.room).toMatch(/^set-[0-9a-f]{16}$/)
    expect(f.emitted).toEqual([
      {
        topic: 'hue.lockChanged',
        payload: { roomId: set?.room, locked: true, at: T0.toISOString() },
      },
    ])
    expect(s.state('22')).toMatchObject({ on: true, xy: RED })
    s.state('22').on = false
    await s.poll(at(1))
    expect(s.state('22').on).toBe(true)
    expect((await s.run('hue.unlock', { key: KEY_A }, at(2))).out).toEqual({
      released: true,
      restored: 1,
    })
    const end = await s.poll(at(2.1))
    // Only light 22 was ever written; it is back as it was.
    expect(new Set(s.puts().map((c) => c.path))).toEqual(new Set(['/lights/22/state']))
    expect(s.state('22')).toMatchObject({ on: false, bri: 150, xy: [0.3, 0.3] })
    expect(await s.db.select().from(lockRooms)).toEqual([])
    expect(end.emitted.find((e) => e.topic === 'hue.lockChanged')?.payload).toMatchObject({
      roomId: set?.room,
      locked: false,
    })
    expect(JSON.stringify(s.lines)).not.toContain(KEY_A)
  })

  it('room first, then a set on two of its lights: one write a poll, and the lights go back once both end', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 60 })
    await s.run('hue.lock', { lights: ['21', '22'], key: KEY_B, fadeMinutes: 0 }, at(1))
    // The set's original is the room's saved state, never the red the light shows now.
    expect((await sets(s))[0]?.snapshot['21']).toMatchObject({ colormode: 'ct', ct: 300 })
    // A bulb's own lock doesn't wait for the room's fade: light 22 is red at once.
    expect(s.state('22')).toMatchObject({ on: true, xy: RED })
    // Both hold light 21: one poll writes it once, not twice.
    s.state('21').on = false
    const n = s.puts().length
    await s.poll(at(1.5))
    expect(s.putsSince(n).map((c) => c.path)).toEqual(['/lights/21/state'])
    // The room ends first: its other lights go back, light 21 stays red for the set.
    await s.run('hue.unlock', { key: KEY_A }, at(2))
    await s.poll(at(2.1))
    expect([s.state('21').xy, s.state('22').xy, s.state('23').bri]).toEqual([RED, RED, 180])
    expect(await s.db.select().from(lockRooms)).toHaveLength(1)
    s.state('21').on = false
    await s.poll(at(3))
    expect(s.state('21')).toMatchObject({ on: true, xy: RED })
    // The set ends: the light is as it was before either lock.
    await s.run('hue.unlock', { key: KEY_B }, at(4))
    expect(s.state('21')).toMatchObject({ on: true, bri: 200, colormode: 'ct', ct: 300 })
    expect(s.state('22')).toMatchObject({ on: false, xy: [0.3, 0.3] })
    await s.poll(at(4.1))
    expect(await s.db.select().from(lockRooms)).toEqual([])
  })

  it('set first, then the room: the set ends first, and both end with the light as before', async () => {
    const s = setup()
    await s.run('hue.lock', { lights: ['21'], key: KEY_B, fadeMinutes: 0 })
    // A room is no longer refused because a set holds one of its lights.
    const room = await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 }, at(1))
    expect(room.out).toEqual({ locked: true, lights: 4 })
    const roomRow = (await s.db.select().from(lockRooms)).find((r) => r.room === '7')
    expect(roomRow?.snapshot['21']).toMatchObject({ colormode: 'ct', ct: 300 })
    expect((await s.run('hue.unlock', { key: KEY_B }, at(2))).out).toEqual({
      released: true,
      restored: 0,
    })
    await s.poll(at(2.1))
    expect(await sets(s)).toEqual([])
    s.state('21').on = false
    await s.poll(at(3))
    expect(s.state('21')).toMatchObject({ on: true, xy: RED })
    await s.run('hue.unlock', { key: KEY_A }, at(4))
    expect(s.state('21')).toMatchObject({ on: true, bri: 200, colormode: 'ct', ct: 300 })
    expect(s.state('22')).toMatchObject({ on: false, xy: [0.3, 0.3] })
  })

  it('takes a room’s saved state for a set locked while the room is being put back', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    s.bridge.refuse.add('/lights/21/state')
    await s.run('hue.unlock', { key: KEY_A }, at(1))
    expect(s.state('21').xy).toEqual(RED)
    s.bridge.refuse.clear()
    await s.run('hue.lock', { lights: ['21'], key: KEY_B, fadeMinutes: 0 }, at(1.5))
    expect((await sets(s))[0]?.snapshot['21']).toMatchObject({ colormode: 'ct', ct: 300 })
    // The room finishes without waiting for the light the set holds.
    await s.poll(at(2))
    expect((await s.db.select().from(lockRooms)).map((r) => r.room)).toEqual([
      (await sets(s))[0]?.room,
    ])
    expect(s.state('21').xy).toEqual(RED)
    await s.run('hue.unlock', { key: KEY_B }, at(3))
    expect(s.state('21')).toMatchObject({ on: true, bri: 200, colormode: 'ct', ct: 300 })
  })

  it('lists every light with its room, kind, reachability and whether a lock holds it', async () => {
    const s = setup()
    await s.run('hue.lock', { lights: ['25'], key: KEY_A, fadeMinutes: 0 })
    s.state('24').reachable = false
    const listed = async () => lightsList.output.parse((await s.run('hue.lights', {})).out)
    const row = (id: string, label: string, room: string, kind: string, extra = {}) => ({
      id,
      label,
      room,
      kind,
      reachable: true,
      locked: false,
      ...extra,
    })
    expect(await listed()).toEqual({
      choices: [
        row('21', 'Lamp one', 'Room A', 'color'),
        row('22', 'Lamp two', 'Room A', 'color'),
        row('23', 'Lamp three', 'Room A', 'ambiance'),
        row('24', 'Lamp four', 'Room A', 'ambiance', { reachable: false }),
        row('25', 'Lamp five', 'Room B', 'color', { locked: true }),
      ],
    })
    // Once its lock has ended (being put back counts as ended), the light is free.
    await s.run('hue.unlock', { key: KEY_A }, at(1))
    expect((await listed()).choices.find((c) => c.id === '25')?.locked).toBe(false)
  })

  it('answers a retry and an absent light with no change, keeps a lock whose first write failed after a restart, and ends with unlockAll', async () => {
    const s = setup()
    // None of the listed lights is on the bridge: nothing is locked.
    expect((await s.run('hue.lock', { lights: ['99'], key: KEY_A })).out).toEqual({
      locked: false,
      lights: 0,
    })
    expect(await s.db.select().from(locks)).toEqual([])
    // The first write fails (as if core stopped after the batch): the rows hold it.
    s.bridge.refuse.add('/lights/22/state')
    await s.run('hue.lock', { lights: ['22', '99'], key: KEY_A, fadeMinutes: 0 })
    expect(s.state('22').on).toBe(false)
    s.bridge.refuse.clear()
    const n = s.puts().length
    expect((await s.run('hue.lock', { lights: ['22'], key: KEY_A })).out).toEqual({
      locked: true,
      lights: 1,
    })
    expect(s.puts()).toHaveLength(n)
    // One key, one lock: the key can't move to a room.
    await expect(s.run('hue.lock', { room: '8', key: KEY_A })).rejects.toMatchObject({
      code: 'key_busy',
    })
    const after = setup({ bridge: s.bridge, db: s.db })
    await after.poll(at(1))
    expect(s.state('22')).toMatchObject({ on: true, xy: RED })
    await after.run('hue.lock', { room: '8', key: KEY_B, fadeMinutes: 0 }, at(1))
    expect((await after.run('hue.unlockAll', {}, at(2))).out).toEqual({ released: 2 })
    expect(s.state('22')).toMatchObject({ on: false, xy: [0.3, 0.3] })
    expect(s.state('25').xy).toEqual([0.2, 0.3])
    await after.poll(at(2.1))
    expect(await s.db.select().from(lockRooms)).toEqual([])

    for (const bad of [
      { key: KEY_A },
      { lights: [], key: KEY_A },
      { lights: ['21', '21'], key: KEY_A },
      { lights: ['Lamp one'], key: KEY_A },
      { lights: Array.from({ length: 51 }, (_, i) => String(i + 1)), key: KEY_A },
    ]) {
      expect(lock.input.safeParse(bad).success).toBe(false)
    }
  })
})

describe('neighbours of a lock (#489)', () => {
  it('skips the alert, drops the hold, and answers lightFor and cue with no change', async () => {
    const s = setup()
    await s.poll()
    for (const id of ['21', '23']) s.state(id).on = false
    const held = await s.run('hue.lightFor', { roomId: '7', minutes: 5 })
    expect(held.out).toMatchObject({ changed: true })
    expect(await s.db.select().from(holds)).toHaveLength(1)
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 }, at(1))
    expect(await s.db.select().from(holds)).toEqual([])
    // The hold's end passes: nothing is turned off.
    await s.poll(at(6))
    expect(s.state('21').on).toBe(true)
    expect((await s.run('hue.lightFor', { roomId: '7', minutes: 5 }, at(7))).out).toEqual({
      changed: false,
      extended: false,
      until: null,
    })
    expect((await s.run('hue.cue', { room: '7', strength: 'short' }, at(7))).out).toEqual({
      cued: false,
    })
    // Hours later, Room B (no lock) is asked about; Room A isn't.
    const later = await s.poll(at(4 * 60))
    expect(later.raised.map((r) => r.key)).toEqual(['8'])
  })

  it('cues a room with the bridge’s alert only, and logs no names or keys', async () => {
    const s = setup()
    expect(cue.input.safeParse({ room: '8', strength: 'medium' }).success).toBe(false)
    expect((await s.run('hue.cue', { room: '8', strength: 'short' })).out).toEqual({ cued: true })
    await s.run('hue.cue', { room: '8', strength: 'long' })
    expect(s.puts().map((c) => [c.path, c.body])).toEqual([
      ['/groups/8/action', { alert: 'select' }],
      ['/groups/8/action', { alert: 'lselect' }],
    ])

    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    await s.run('hue.unlock', { key: KEY_A }, at(1))
    await s.poll(at(1.1))
    const logged = JSON.stringify(s.lines)
    for (const word of [KEY_A, 'Room A', 'Lamp', 'snapshot', '0.45']) {
      expect(logged).not.toContain(word)
    }
  })
})

describe('back after (#672)', () => {
  const to = (s: ReturnType<typeof setup>, id: string) =>
    s.puts().filter((c) => c.path === `/lights/${id}/state`).length

  it('turns at once the first time, then sets a changed light back only after its minutes', async () => {
    const s = setup()
    const backAfter = { '21': 5, '22': 5, '23': 0 }
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 4, backAfter })
    // The first turn is never delayed: 21 at once, 22 when due at 2 minutes.
    expect(s.state('21').xy).toEqual(RED)
    await s.poll(at(1))
    // During the fade a light that showed red and is switched off is set back at once.
    s.state('21').on = false
    await s.poll(at(2))
    expect(s.state('21').on).toBe(true)
    expect(s.state('22')).toMatchObject({ on: true, xy: RED })
    await s.poll(at(4))
    expect((await s.db.select().from(locks))[0]?.backAfter).toEqual(backAfter)
    // Held. Switched off: 21 waits five minutes from the poll that first saw it; 23 (0) at once.
    s.state('21').on = false
    s.state('23').bri = 120
    const before = to(s, '21')
    await s.poll(at(5))
    expect([s.state('21').on, s.state('23').bri]).toEqual([false, 1])
    await s.poll(at(9.9))
    expect(to(s, '21')).toBe(before)
    await s.poll(at(10))
    expect(s.state('21')).toMatchObject({ on: true, xy: RED })
    // Set back, the wait is forgotten: the next change waits its five minutes afresh.
    s.state('21').on = false
    await s.poll(at(11))
    await s.poll(at(15.9))
    expect(s.state('21').on).toBe(false)
    await s.poll(at(16))
    expect(s.state('21').on).toBe(true)
  })

  it('with null leaves a changed light until the lock ends, then puts it back to its original', async () => {
    const s = setup()
    await s.run('hue.lock', {
      lights: ['21'],
      key: KEY_A,
      fadeMinutes: 0,
      backAfter: { '21': null },
    })
    await s.poll(at(1))
    s.state('21').on = false
    const before = to(s, '21')
    for (const m of [2, 30, 120]) await s.poll(at(m))
    expect(to(s, '21')).toBe(before)
    expect(s.state('21').on).toBe(false)
    await s.run('hue.unlock', { key: KEY_A }, at(121))
    expect(s.state('21')).toMatchObject({ on: true, bri: 200, colormode: 'ct', ct: 300 })
  })

  it('writes nothing to a light after its lock ended, whatever was waiting', async () => {
    const s = setup()
    await s.run('hue.lock', { lights: ['21'], key: KEY_A, fadeMinutes: 0, backAfter: { '21': 5 } })
    await s.poll(at(1))
    s.state('21').on = false
    await s.poll(at(2))
    expect(s.state('21').on).toBe(false)
    await s.run('hue.unlock', { key: KEY_A }, at(3))
    await s.poll(at(3.1))
    expect(await s.db.select().from(locks)).toEqual([])
    // The owner switches it off after the restore: the five minutes pass, and nothing writes it.
    s.state('21').on = false
    const n = s.puts().length
    for (const m of [7, 8, 30]) await s.poll(at(m))
    expect(s.puts()).toHaveLength(n)
    expect(s.state('21').on).toBe(false)
  })

  it('takes whole minutes up to 120 for bridge light ids, at most 50', () => {
    const ok = { room: '7', key: KEY_A }
    expect(lock.input.safeParse({ ...ok, backAfter: { '21': 120, '22': null } }).success).toBe(true)
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [String(i + 1), 1]))
    for (const backAfter of [{ '21': 121 }, { '21': 1.5 }, { '21': -1 }, { lamp: 1 }, many]) {
      expect(lock.input.safeParse({ ...ok, backAfter }).success).toBe(false)
    }
  })
})

describe('back after with two holders (#672)', () => {
  it('waits the shortest any holder gives: a lock that does not name the light gives 0', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0, backAfter: { '21': null } })
    await s.run('hue.lock', { lights: ['21'], key: KEY_B, fadeMinutes: 0 })
    await s.poll(at(1))
    await s.poll(at(2))
    s.state('21').on = false
    await s.poll(at(3))
    expect(s.state('21').on).toBe(true)
  })
})

describe('a light unreachable through its restore (#656)', () => {
  const ORIGINAL = { on: true, bri: 200, colormode: 'ct', ct: 300, xy: [0.45, 0.41] }
  // What 21 reads once put back (the lock's red write leaves its ct field as it was).
  const BACK = { colormode: 'ct', ct: 300 }
  const DAY = 24 * 60

  /** Room A locked at once, light 21 unplugged, unlocked at 1 and given up on at 12. */
  async function givenUp() {
    const s = setup()
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 })
    expect(s.state('21').xy).toEqual(RED)
    s.state('21').reachable = false
    await s.run('hue.unlock', { key: KEY_A }, at(1))
    await s.poll(at(2))
    await s.poll(at(3))
    await s.poll(at(12))
    expect(await s.db.select().from(lockRooms)).toEqual([])
    expect(await s.db.select().from(locks)).toEqual([])
    return s
  }

  it('keeps the unreachable light, puts it back when it returns, and drops the row once read back', async () => {
    const s = await givenUp()
    const kept = await s.db.select().from(keptLights)
    expect(kept.map((k) => [k.light, k.snapshot])).toEqual([['21', ORIGINAL]])
    // Still unplugged: nothing is written and the row stays.
    let n = s.puts().length
    await s.poll(at(DAY))
    expect(s.putsSince(n)).toEqual([])
    expect(await s.db.select().from(keptLights)).toHaveLength(1)
    // Back, still showing the lock's red: one write to its state from before the lock. The row
    // stays until a reading shows the write took.
    s.state('21').reachable = true
    n = s.puts().length
    await s.poll(at(DAY + 1))
    expect(s.putsSince(n).map((c) => [c.path, c.body])).toEqual([
      ['/lights/21/state', { on: true, bri: 200, ct: 300, transitiontime: 20 }],
    ])
    expect(s.state('21')).toMatchObject(BACK)
    expect(await s.db.select().from(keptLights)).toHaveLength(1)
    // Read back: the row goes with no write, and a later poll writes it no more.
    n = s.puts().length
    await s.poll(at(DAY + 2))
    expect(await s.db.select().from(keptLights)).toEqual([])
    await s.poll(at(DAY + 3))
    expect(s.putsSince(n)).toEqual([])
  })

  it('keeps each light the restore was still trying, reachable or not, unless changed by hand since', async () => {
    const s = setup()
    await s.run('hue.lock', { room: '7', lights: ['25'], key: KEY_A, fadeMinutes: 0 })
    s.state('21').reachable = false
    // 22 and 23 refuse their restore; 25 accepts its writes and doesn't take them.
    s.bridge.refuse.add('/lights/22/state')
    s.bridge.refuse.add('/lights/23/state')
    s.bridge.ignorePuts = true
    await s.run('hue.unlock', { key: KEY_A }, at(1))
    // 22 is changed by hand while its restore is refused: it is not kept, so nothing writes it
    // after the restore gives up.
    s.state('22').bri = 30
    await s.poll(at(2))
    await s.poll(at(3))
    // 21 comes back on the poll that gives up, still red.
    s.state('21').reachable = true
    await s.poll(at(12))
    expect(await s.db.select().from(locks)).toEqual([])
    const kept = await s.db.select().from(keptLights)
    expect(kept.map((k) => k.light).sort()).toEqual(['21', '23', '25'])
    // Once the bridge takes the writes, each kept light goes back; 22 is left as it was set.
    s.bridge.refuse.clear()
    s.bridge.ignorePuts = false
    await s.poll(at(13))
    expect(s.state('21')).toMatchObject(BACK)
    expect(s.state('23')).toMatchObject({ bri: 180, ct: 366 })
    expect(s.state('25').xy).toEqual([0.2, 0.3])
    expect(s.state('22').bri).toBe(30)
  })

  it('leaves a light changed by hand after it returned as it was set, and drops the row', async () => {
    const s = await givenUp()
    s.state('21').reachable = true
    await s.run('hue.apply', { kind: 'light', id: '21', ct: 450 }, at(DAY))
    const n = s.puts().length
    await s.poll(at(DAY + 1))
    expect(s.putsSince(n)).toEqual([])
    expect(s.state('21').ct).toBe(450)
    expect(await s.db.select().from(keptLights)).toEqual([])
  })

  it('drops a kept state only at its end, and one that does not read at once, with a warning', async () => {
    const s = await givenUp()
    const n = s.puts().length
    // Missing from one reading is not gone: the row stays.
    const lamp = s.bridge.light('21')
    delete s.bridge.state.lights['21']
    await s.db.insert(keptLights).values({
      light: '22',
      snapshot: { on: 'yes' } as never,
      seen: { on: true },
      keptAt: T0.toISOString(),
      until: at(DAY).now.toISOString(),
    })
    await s.poll(at(60))
    expect((await s.db.select().from(keptLights)).map((k) => k.light)).toEqual(['21'])
    expect(s.lines).toContainEqual(
      expect.objectContaining({ level: 'warn', obj: { unreadable: 1 } }),
    )
    s.bridge.state.lights['21'] = lamp
    await s.poll(at(12 + 7 * DAY - 1))
    expect(await s.db.select().from(keptLights)).toHaveLength(1)
    await s.poll(at(12 + 7 * DAY))
    expect(await s.db.select().from(keptLights)).toEqual([])
    s.state('21').reachable = true
    await s.poll(at(12 + 7 * DAY + 1))
    expect(s.putsSince(n)).toEqual([])
    expect(s.state('21').xy).toEqual(RED)
  })

  it('gives a new lock on the light the kept state as its original, not the red it shows', async () => {
    const s = await givenUp()
    await s.run('hue.lock', { lights: ['21'], key: KEY_B, fadeMinutes: 0 }, at(DAY))
    const set = (await s.db.select().from(lockRooms)).find((r) => r.room.startsWith('set-'))
    expect(set?.snapshot).toEqual({ '21': ORIGINAL })
    // The lock's snapshot owes it now: the kept row went with the lock's write.
    expect(await s.db.select().from(keptLights)).toEqual([])
    // Back and released: put back to its state from before the first lock.
    s.state('21').reachable = true
    await s.run('hue.unlock', { key: KEY_B }, at(DAY + 1))
    expect(s.state('21').ct).toBe(300)
    expect(s.state('21').colormode).toBe('ct')
  })

  it('gives a signal on the light the kept state as its original, not the red it shows', async () => {
    const s = await givenUp()
    // Back, still red, and a signal comes before a poll puts it back.
    s.state('21').reachable = true
    const target = { kind: 'light', id: '21' }
    const colour = { hue: 43690, sat: 254 }
    await s.run('hue.signal', { target, colour, key: 'laundry' }, at(DAY))
    // The signal owes the kept state now: the poll leaves the light showing it.
    expect(await s.db.select().from(keptLights)).toEqual([])
    await s.poll(at(DAY + 1))
    expect(s.state('21')).toMatchObject({ colormode: 'hs', ...colour })
    await s.run('hue.clearSignal', { key: 'laundry' }, at(DAY + 2))
    expect(s.state('21')).toMatchObject(BACK)
  })

  it('tries a refused write back at most three times a process, keeping the row', async () => {
    const s = await givenUp()
    s.state('21').reachable = true
    s.bridge.refuse.add('/lights/21/state')
    const n = s.puts().length
    for (const m of [0, 1, 2, 3]) await s.poll(at(DAY + m))
    // Three refused tries, then none; the row stays for a later lock or a later process.
    expect(s.putsSince(n)).toHaveLength(3)
    expect(s.state('21').xy).toEqual(RED)
    expect(await s.db.select().from(keptLights)).toHaveLength(1)
    s.bridge.refuse.delete('/lights/21/state')
    await s.poll(at(DAY + 4))
    expect(s.putsSince(n)).toHaveLength(3)
    // A restarted core tries again, and the row goes once the light reads back.
    const again = setup({ bridge: s.bridge, db: s.db })
    await again.poll(at(DAY + 5))
    expect(s.state('21')).toMatchObject(BACK)
    await again.poll(at(DAY + 6))
    expect(await s.db.select().from(keptLights)).toEqual([])
  })

  it('keeps the row while an accepted write changes nothing, and a light kept again gets its tries again', async () => {
    const s = await givenUp()
    s.state('21').reachable = true
    s.bridge.ignorePuts = true
    const n = s.puts().length
    for (const m of [0, 1, 2, 3]) await s.poll(at(DAY + m))
    // Accepted three times and still red: no more writes, and the saved state stays.
    expect(s.putsSince(n)).toHaveLength(3)
    expect(s.state('21').xy).toEqual(RED)
    expect(await s.db.select().from(keptLights)).toHaveLength(1)
    // A lock on it saves the kept state, not the red, and takes the row.
    s.bridge.ignorePuts = false
    await s.run('hue.lock', { lights: ['21'], key: KEY_B, fadeMinutes: 0 }, at(DAY + 4))
    const set = (await s.db.select().from(lockRooms)).find((r) => r.room.startsWith('set-'))
    expect(set?.snapshot).toEqual({ '21': ORIGINAL })
    expect(await s.db.select().from(keptLights)).toEqual([])
    // Unplugged through that lock's restore too: kept again, and put back when it returns.
    s.state('21').reachable = false
    await s.run('hue.unlock', { key: KEY_B }, at(DAY + 5))
    for (const m of [6, 7, 16]) await s.poll(at(DAY + m))
    expect(await s.db.select().from(lockRooms)).toEqual([])
    expect(await s.db.select().from(keptLights)).toHaveLength(1)
    s.state('21').reachable = true
    await s.poll(at(DAY + 17))
    expect(s.state('21')).toMatchObject(BACK)
  })

  it("puts back a kept light that showed another lock's colour", async () => {
    const s = setup()
    await s.run('hue.lock', { lights: ['21'], key: KEY_B, fadeMinutes: 0, colour: '#0000ff' })
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 }, at(1))
    // The older lock's blue shows on 21, not room A's red.
    const blue = s.state('21').xy
    expect(blue).not.toEqual(RED)
    s.state('21').reachable = false
    await s.run('hue.unlock', { key: KEY_A }, at(2))
    await s.run('hue.unlock', { key: KEY_B }, at(2))
    for (const m of [3, 4, 13]) await s.poll(at(m))
    expect(await s.db.select().from(lockRooms)).toEqual([])
    const [k] = await s.db.select().from(keptLights)
    expect(k?.seen.xy).toEqual(blue)
    s.state('21').reachable = true
    await s.poll(at(DAY))
    expect(s.state('21')).toMatchObject(BACK)
  })

  it('takes the last reading when a light kept already is kept again', async () => {
    const s = setup()
    await s.run('hue.lock', { lights: ['21'], key: KEY_B, fadeMinutes: 0 })
    await s.run('hue.lock', { room: '7', key: KEY_A, fadeMinutes: 0 }, at(1))
    s.state('21').reachable = false
    // Room A gives up at 12 and keeps 21 (red); the set, unlocked later, is still trying it.
    await s.run('hue.unlock', { key: KEY_A }, at(2))
    await s.run('hue.unlock', { key: KEY_B }, at(3))
    for (const m of [4, 5, 12]) await s.poll(at(m))
    expect(await s.db.select().from(keptLights)).toHaveLength(1)
    // The set is locked again in green while being put back, and 21 shows it for a while.
    await s.run(
      'hue.lock',
      { lights: ['21'], key: KEY_B, fadeMinutes: 0, colour: '#00ff00' },
      at(13),
    )
    s.state('21').reachable = true
    await s.poll(at(14))
    const green = s.state('21').xy
    expect(green).not.toEqual(RED)
    // Unplugged through the set's restore too: kept again, with the green it last read.
    s.state('21').reachable = false
    await s.run('hue.unlock', { key: KEY_B }, at(15))
    for (const m of [16, 17, 26]) await s.poll(at(m))
    const [k] = await s.db.select().from(keptLights)
    expect(k?.seen.xy).toEqual(green)
    s.state('21').reachable = true
    await s.poll(at(DAY))
    expect(s.state('21')).toMatchObject(BACK)
  })

  it('runs the rest of the lock step when dropping kept rows fails, and drops them later', async () => {
    const s = await givenUp()
    await s.run('hue.lock', { room: '8', key: KEY_B, fadeMinutes: 0 }, at(DAY))
    s.state('21').reachable = true
    await s.poll(at(DAY + 1))
    expect(s.state('21')).toMatchObject(BACK)
    const broken = new Proxy(s.db, {
      get: (t, p, r) =>
        p === 'delete'
          ? (table: typeof keptLights) => {
              if (table === keptLights) throw new Error('disk full')
              return t.delete(table)
            }
          : (Reflect.get(t, p, r) as unknown),
    })
    // Room B's light is changed while 21 reads back: the failed drop doesn't stop its keep step.
    s.state('25').on = false
    await s.poll({ ...at(DAY + 2), db: broken })
    expect(await s.db.select().from(keptLights)).toHaveLength(1)
    expect(s.state('25').on).toBe(true)
    expect(s.lines).toContainEqual(
      expect.objectContaining({ level: 'warn', msg: 'kept lights stay' }),
    )
    await s.poll(at(DAY + 3))
    expect(await s.db.select().from(keptLights)).toEqual([])
  })
})
