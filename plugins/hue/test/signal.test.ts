// Signals (#1259, ADR-0068 decision 6): a light shows that something happened until it is
// cleared, then goes back. The fake bridge and a fake clock; invented rooms, lights and a switch.
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { clearSignal, dashboard, signal } from '../contract.ts'
import { huePlugin } from '../server/index.ts'
import { signalLights, signals } from '../server/schema.ts'
import { fakeBridge, secrets, type FakeGroup, type FakeLight } from './fake-bridge.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')
/** T0 plus this many seconds. */
const at = (seconds: number): FakeContextOptions => ({
  now: new Date(T0.getTime() + seconds * 1000),
})
/** A call an automation's run made. */
const rule = (seconds: number): FakeContextOptions => ({
  ...at(seconds),
  automation: 'core.lights1',
})
const BLUE = { hue: 43690, sat: 254 }
const LOCK_KEY = 'zorbulon:2026-03-01'

/** Room A: two lights (one on in a white, one off); Room B: one light, with a switch listed. */
function setup() {
  const lights: Record<string, FakeLight> = {
    '31': {
      name: 'Lamp one',
      state: { on: true, bri: 200, colormode: 'ct', ct: 300, reachable: true },
    },
    '32': {
      name: 'Lamp two',
      state: { on: false, bri: 150, colormode: 'xy', xy: [0.3, 0.3], reachable: true },
    },
    '33': {
      name: 'Lamp three',
      state: { on: true, bri: 120, colormode: 'xy', xy: [0.2, 0.3], reachable: true },
    },
  }
  const groups: Record<string, FakeGroup> = {
    '7': { name: 'Room A', type: 'Room', lights: ['31', '32'] },
    '8': { name: 'Room B', type: 'Room', lights: ['33'], sensors: ['41'] },
  }
  const bridge = fakeBridge({
    lights,
    groups,
    scenes: {},
    sensors: {
      '41': {
        name: 'Example Dimmer B',
        type: 'ZLLSwitch',
        state: { lastupdated: '2026-03-01T11:00:00', buttonevent: 1002 },
      },
      '42': {
        name: 'Example Dimmer Nowhere',
        type: 'ZLLSwitch',
        state: { lastupdated: '2026-03-01T11:00:00', buttonevent: 1002 },
      },
    },
  })
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const db = testDb(plugin.migrations)
  const emitted: { topic: string; payload: unknown }[] = []
  const make = (o: FakeContextOptions = {}) => {
    const f = fakeContext({ now: T0, secrets: secrets(), db, ...o })
    return f
  }
  const run = async (name: string, input: object, o: FakeContextOptions = {}) => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    const f = make(o)
    const out = await a.run(a.contract.input.parse(input), f.ctx)
    emitted.push(...f.emitted)
    return out
  }
  const poll = async (o: FakeContextOptions = {}) => {
    const f = make(o)
    await plugin.jobs.find((j) => j.name === 'hue.poll')?.run(f.job)
    emitted.push(...f.emitted)
  }
  const state = (id: string) => bridge.light(id).state
  const cleared = () => emitted.filter((e) => e.topic === 'hue.signalCleared').map((e) => e.payload)
  const puts = () => bridge.calls.filter((c) => c.method === 'PUT')
  /** The switch reports a press at `hhmmss` (the bridge's UTC time). */
  const press = (id: string, hhmmss: string) => {
    const s = bridge.state.sensors?.[id]
    if (s !== undefined) s.state = { lastupdated: `2026-03-01T${hhmmss}`, buttonevent: 1002 }
  }
  return { bridge, db, run, poll, state, cleared, puts, press }
}

describe('hue.signal (#1259)', () => {
  it('shows the colour on the light and hue.clearSignal puts it back as it was', async () => {
    const s = setup()
    const out = signal.output.parse(
      await s.run('hue.signal', {
        target: { kind: 'light', id: '31' },
        colour: BLUE,
        key: 'laundry',
      }),
    )
    expect(out).toEqual({ shown: 1, waiting: 0 })
    expect(s.state('31')).toMatchObject({ on: true, colormode: 'hs', hue: 43690, sat: 254 })
    // The dashboard says what holds it and lists the signal.
    const d = dashboard.output.parse(await s.run('hue.dashboard', {}, at(1)))
    const light = d.rooms.flatMap((r) => r.lights).find((l) => l.id === '31')
    expect(light?.heldBy).toBe('signal')
    expect(d.signals).toEqual([
      {
        key: 'laundry',
        target: { kind: 'light', id: '31' },
        colour: BLUE,
        show: 'steady',
        until: null,
        showing: ['31'],
        waiting: [],
      },
    ])
    // Held: the poll leaves it showing.
    await s.poll(at(20))
    expect(s.state('31').hue).toBe(43690)
    expect(
      clearSignal.output.parse(await s.run('hue.clearSignal', { key: 'laundry' }, at(30))),
    ).toEqual({ cleared: 1 })
    expect(s.state('31')).toMatchObject({ on: true, bri: 200, colormode: 'ct', ct: 300 })
    expect(s.cleared()).toEqual([{ key: 'laundry', by: 'owner', at: at(30).now?.toISOString() }])
    expect(await s.db.select().from(signals)).toEqual([])
    expect(await s.db.select().from(signalLights)).toEqual([])
    // Clearing again changes nothing.
    expect(await s.run('hue.clearSignal', { key: 'laundry' }, at(31))).toEqual({ cleared: 0 })
  })

  it("lights a room's off light at 60% and puts it back off; a rule's clear says rule", async () => {
    const s = setup()
    await s.run('hue.signal', {
      target: { kind: 'room', id: '7' },
      colour: { ct: 450 },
      show: 'pulse',
      key: 'oven',
    })
    expect(s.state('32')).toMatchObject({ on: true, bri: 152, colormode: 'ct', ct: 450 })
    expect(s.puts().at(-1)?.body).toMatchObject({ alert: 'lselect' })
    await s.run('hue.clearSignal', { target: { kind: 'room', id: '7' } }, rule(10))
    expect(s.state('32')).toMatchObject({ on: false, colormode: 'xy', xy: [0.3, 0.3] })
    expect(s.state('31')).toMatchObject({ on: true, colormode: 'ct', ct: 300 })
    expect(s.cleared()).toEqual([{ key: 'oven', by: 'rule', at: at(10).now?.toISOString() }])
  })

  it('waits on a locked light and shows once the lock ends, unless it was cleared first', async () => {
    const s = setup()
    await s.run('hue.lock', { lights: ['33'], key: LOCK_KEY, fadeMinutes: 0 })
    const out = await s.run('hue.signal', {
      target: { kind: 'light', id: '33' },
      colour: BLUE,
      key: 'doorbell',
    })
    expect(out).toEqual({ shown: 0, waiting: 1 })
    // The game holds it: the poll keeps it red, and the signal waits.
    await s.poll(at(10))
    expect(s.state('33').colormode).toBe('xy')
    expect(s.state('33').hue).toBeUndefined()
    await s.run('hue.unlock', { key: LOCK_KEY }, at(20))
    // Put back to its own look first, then the next poll shows the signal on it.
    expect(s.state('33')).toMatchObject({ on: true, colormode: 'xy', xy: [0.2, 0.3] })
    await s.poll(at(30))
    await s.poll(at(40))
    expect(s.state('33')).toMatchObject({ on: true, colormode: 'hs', hue: 43690 })
    await s.run('hue.clearSignal', { key: 'doorbell' }, at(50))
    expect(s.state('33')).toMatchObject({ on: true, bri: 120, colormode: 'xy', xy: [0.2, 0.3] })

    // Cleared while it waits: the lock's end shows nothing.
    const t = setup()
    await t.run('hue.lock', { lights: ['33'], key: LOCK_KEY, fadeMinutes: 0 })
    await t.run('hue.signal', { target: { kind: 'light', id: '33' }, colour: BLUE, key: 'bell' })
    await t.run('hue.clearSignal', { key: 'bell' }, at(10))
    await t.run('hue.unlock', { key: LOCK_KEY }, at(20))
    await t.poll(at(30))
    await t.poll(at(40))
    expect(t.state('33')).toMatchObject({ on: true, colormode: 'xy', xy: [0.2, 0.3] })
    expect(t.state('33').hue).toBeUndefined()
  })

  it('a lock that starts on a signalled light keeps its look from before the signal as its original', async () => {
    const s = setup()
    await s.run('hue.signal', { target: { kind: 'light', id: '31' }, colour: BLUE, key: 'mail' })
    await s.run('hue.lock', { lights: ['31'], key: LOCK_KEY, fadeMinutes: 0 }, at(10))
    expect(s.state('31').colormode).toBe('xy')
    const d = dashboard.output.parse(await s.run('hue.dashboard', {}, at(11)))
    expect(d.rooms.flatMap((r) => r.lights).find((l) => l.id === '31')?.heldBy).toBe('game')
    expect(d.signals[0]).toMatchObject({ showing: [], waiting: ['31'] })
    // The lock ends on the light's own look, then the signal shows again; cleared, it is back.
    await s.run('hue.unlock', { key: LOCK_KEY }, at(20))
    expect(s.state('31')).toMatchObject({ colormode: 'ct', ct: 300 })
    await s.poll(at(30))
    await s.poll(at(40))
    expect(s.state('31')).toMatchObject({ colormode: 'hs', hue: 43690 })
    await s.run('hue.clearSignal', { key: 'mail' }, at(50))
    expect(s.state('31')).toMatchObject({ on: true, bri: 200, colormode: 'ct', ct: 300 })
  })

  it('clears when its light is switched off, staying off, and says off', async () => {
    const s = setup()
    await s.run('hue.signal', { target: { kind: 'light', id: '31' }, colour: BLUE, key: 'a1' })
    // Switched off by hand (a wall switch, the app): the poll sees it after the grace.
    s.state('31').on = false
    await s.poll(at(20))
    expect(s.cleared()).toEqual([{ key: 'a1', by: 'off', at: at(20).now?.toISOString() }])
    expect(s.state('31')).toMatchObject({ on: false, colormode: 'ct', ct: 300 })
  })

  it('clears after its minutes, and says time', async () => {
    const s = setup()
    await s.run('hue.signal', {
      target: { kind: 'light', id: '33' },
      colour: BLUE,
      minutes: 5,
      key: 'tea',
    })
    await s.poll(at(4 * 60))
    expect(s.cleared()).toEqual([])
    await s.poll(at(5 * 60))
    expect(s.cleared()).toEqual([{ key: 'tea', by: 'time', at: at(300).now?.toISOString() }])
    expect(s.state('33')).toMatchObject({ on: true, colormode: 'xy', xy: [0.2, 0.3] })
  })

  it("clears on a press of a dimmer in its room, and on a switch no room lists; not on another room's", async () => {
    const s = setup()
    await s.run('hue.signal', { target: { kind: 'light', id: '31' }, colour: BLUE, key: 'a' })
    await s.run('hue.signal', { target: { kind: 'light', id: '33' }, colour: BLUE, key: 'b' })
    // The first poll after start only records what the switches last did.
    await s.poll(at(1))
    // Room B's dimmer: only Room B's signal clears.
    s.press('41', '12:00:05')
    await s.poll(at(10))
    expect(s.cleared()).toEqual([{ key: 'b', by: 'button', at: at(10).now?.toISOString() }])
    expect(s.state('33')).toMatchObject({ colormode: 'xy', xy: [0.2, 0.3] })
    expect(s.state('31').colormode).toBe('hs')
    // A switch the bridge lists in no room clears every signal.
    s.press('42', '12:00:15')
    await s.poll(at(20))
    expect(s.cleared().at(-1)).toEqual({ key: 'a', by: 'button', at: at(20).now?.toISOString() })
    expect(s.state('31')).toMatchObject({ colormode: 'ct', ct: 300 })
  })

  it("keeps a routine's change to a signalled light and gives it to the light when the signal clears", async () => {
    const s = setup()
    await s.run('hue.signal', { target: { kind: 'light', id: '31' }, colour: BLUE, key: 'dryer' })
    const n = s.puts().length
    // An automation's change while it shows: nothing is sent, the signal stays.
    await s.run('hue.apply', { kind: 'light', id: '31', bri: 80, ct: 420 }, rule(10))
    expect(s.puts().slice(n)).toEqual([])
    expect(s.state('31').colormode).toBe('hs')
    // The owner's own change goes through, as today.
    await s.run('hue.apply', { kind: 'light', id: '33', bri: 90 }, at(11))
    expect(s.state('33').bri).toBe(90)
    await s.run('hue.clearSignal', { key: 'dryer' }, at(20))
    expect(s.state('31')).toMatchObject({ on: true, bri: 80, colormode: 'ct', ct: 420 })
  })

  it('refuses an unknown light or room, and the same key again changes its colour', async () => {
    const s = setup()
    await expect(
      s.run('hue.signal', { target: { kind: 'light', id: '99' }, colour: BLUE, key: 'x' }),
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      s.run('hue.signal', { target: { kind: 'room', id: '99' }, colour: BLUE, key: 'x' }),
    ).rejects.toMatchObject({ code: 'not_found' })
    await s.run('hue.signal', { target: { kind: 'light', id: '31' }, colour: BLUE, key: 'x' })
    await s.run('hue.signal', {
      target: { kind: 'light', id: '31' },
      colour: { hue: 0, sat: 254 },
      key: 'x',
    })
    expect(s.state('31')).toMatchObject({ colormode: 'hs', hue: 0 })
    await s.run('hue.clearSignal', { key: 'x' }, at(5))
    expect(s.state('31')).toMatchObject({ colormode: 'ct', ct: 300, bri: 200 })
  })
})
