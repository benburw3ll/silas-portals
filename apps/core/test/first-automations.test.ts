// The first automations (#160), end to end, on test-only definitions since no portal ships one
// (#1495): the doorbell-after-dark and the two lights defaults as they once shipped, handed to the
// real Ring on a fake RingSource and the real Hue on the fake bridge in the test alone, with the
// fake AI client, a fake clock and a synthetic location (lat 0 lon 0, where the sun sets near
// 18:00 UTC all year). Then a home that stored the seven shipped ones starts on this build.
// Synthetic rooms, lights, cameras and ids only.
import {
  defineAutomation,
  defineManifest,
  definePlugin,
  SDK_API_VERSION,
  type AutomationDef,
  type PluginDef,
} from '@silas/sdk'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import { fakeBridge, KEY } from '../../../plugins/hue/test/fake-bridge.ts'
import { huePlugin } from '../../../plugins/hue/server/index.ts'
import { ringPlugin } from '../../../plugins/ring/server/index.ts'
import type { RingSource, SourceEvent } from '../../../plugins/ring/server/source.ts'
import { AutomationEngine } from '../src/automations/engine.ts'
import { sunTimes } from '../src/automations/sun.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { testApp, type TestApp } from './helpers.ts'

const CAMERA = '1000001'
const ROOM = '5'
const DOORBELL = 'ring.testDoorbellAfterDark'
const ALL_OFF = 'hue.testAllOffLate'
const SUNSET = 'hue.testRoomOnAtSunset'

/** A ring after dark turns a room on for a few minutes; Hue leaves a room that's already on. */
const doorbellAfterDark = defineAutomation({
  id: DOORBELL,
  title: 'Doorbell after dark lights a room',
  description: 'A test-only definition.',
  spec: {
    trigger: { event: 'ring.ding' },
    conditions: [{ sun: 'down' }],
    actions: [
      { call: 'hue.lightFor', input: { roomId: { param: 'room' }, minutes: { param: 'minutes' } } },
    ],
    params: {
      room: { type: 'choice', label: 'Room', from: 'hue.rooms' },
      minutes: { type: 'number', label: 'Minutes on', min: 1, max: 60, default: 5 },
    },
  },
})

/** At a set time, every light off, when the bridge was read lately and some light is on. */
const allOffLate = defineAutomation({
  id: ALL_OFF,
  title: 'All lights off late',
  description: 'A test-only definition.',
  spec: {
    trigger: { at: { param: 'time' } },
    conditions: [{ latest: 'hue.updated', path: 'lightsOn', op: 'gt', value: 0, maxAgeMinutes: 5 }],
    actions: [{ call: 'hue.set', input: { target: 'all', power: 'off' } }],
    params: { time: { type: 'time', label: 'Time', default: '23:30' } },
  },
})

/** Around sunset, a room on, when every light is off. */
const roomOnAtSunset = defineAutomation({
  id: SUNSET,
  title: 'A room on at sunset',
  description: 'A test-only definition.',
  spec: {
    trigger: { sun: 'sunset', offsetMinutes: { param: 'offset' } },
    conditions: [{ latest: 'hue.updated', path: 'lightsOn', op: 'eq', value: 0, maxAgeMinutes: 5 }],
    actions: [{ call: 'hue.apply', input: { kind: 'room', id: { param: 'room' }, on: true } }],
    params: {
      room: { type: 'choice', label: 'Room', from: 'hue.rooms' },
      offset: {
        type: 'number',
        label: 'Minutes from sunset (negative is before)',
        min: -180,
        max: 180,
        default: -15,
      },
    },
  },
})

/** A real portal with test-only defaults, and the `uses` they need. */
const shipping = (plugin: PluginDef, automations: AutomationDef[], uses: string[] = []) => ({
  ...plugin,
  manifest: { ...plugin.manifest, uses: [...(plugin.manifest.uses ?? []), ...uses] },
  automations,
})

let clock = new Date('2026-03-20T20:00:00.000Z')
const now = () => clock
const at = (iso: string) => {
  clock = new Date(iso)
}
const later = (minutes: number) => {
  clock = new Date(clock.getTime() + minutes * 60_000)
}

let nextId = 9_000_000_000_000_000_000n
/** A doorbell ring `minutesAgo` before the clock. */
const ding = (minutesAgo: number): SourceEvent => ({
  id: String(nextId++),
  cameraId: CAMERA,
  kind: 'ding',
  detection: null,
  at: new Date(clock.getTime() - minutesAgo * 60_000).toISOString(),
  recording: null,
})

async function setup() {
  const bridge = fakeBridge()
  // A synthetic room of its own, all off.
  bridge.state.lights['6'] = {
    name: 'Zorbulon Lamp',
    state: { on: false, bri: 120, reachable: true },
  }
  bridge.state.lights['7'] = {
    name: 'Zorbulon Strip',
    state: { on: false, bri: 120, reachable: true },
  }
  bridge.state.groups[ROOM] = { name: 'Zorbulon Room', type: 'Room', lights: ['6', '7'] }
  const events: SourceEvent[] = []
  const source: RingSource = {
    cameras: () =>
      Promise.resolve([
        { id: CAMERA, name: 'Zorbulon Cam', model: null, battery: null, onBattery: false },
      ]),
    history: () => Promise.resolve([...events].reverse()),
    snapshot: () => Promise.resolve(null),
    clip: () => Promise.resolve(null),
  }
  const t = await testApp({
    plugins: [
      shipping(ringPlugin({ source }), [doorbellAfterDark], ['hue.lightFor', 'hue.rooms']),
      shipping(huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() }), [
        allOffLate,
        roomOnAtSunset,
      ]),
    ],
    now,
    automations: true,
  })
  await t.secrets.set('hue.bridge', JSON.stringify({ bridge: '192.0.2.10', username: KEY }))
  await t.profile.update({ location: { lat: 0, lon: 0 }, timeZone: 'Etc/UTC' })
  // The owner lets automations make these writes (otherwise the host answers needs_ok).
  const may = await t.call('PATCH', '/v1/masters/hue', {
    token: t.admin,
    body: { may: { 'hue.lightFor': 'auto', 'hue.set': 'auto', 'hue.apply': 'auto' } },
  })
  expect(may.status).toBe(200)
  const settle = async () => {
    await t.delivery?.idle()
    await t.automations?.idle()
  }
  const job = (name: string) => async () => {
    const j = t.host.jobs().find((x) => x.name === name)
    if (j === undefined) throw new Error(`no job ${name}`)
    await j.run(AbortSignal.timeout(10_000), clock)
    await settle()
  }
  const turnOn = async (id: string, params: Record<string, unknown> = {}) => {
    const res = await t.call('PATCH', `/v1/automations/${id}`, {
      token: t.admin,
      body: { on: true, params },
    })
    expect(res.status).toBe(200)
  }
  const room = () => ['6', '7'].map((id) => bridge.light(id).state.on)
  const ring = async (e: SourceEvent) => {
    events.push(e)
    await job('ring.poll')()
  }
  return {
    t,
    bridge,
    ring,
    room,
    turnOn,
    settle,
    ringPoll: job('ring.poll'),
    huePoll: job('hue.poll'),
  }
}

const noAi = (t: TestApp) => {
  expect(t.fakeAi.requests).toEqual([])
}

/** The dry run (#158) of a saved automation, now. */
const dryRun = async (t: TestApp, id: string) => {
  const dry = await t.automations?.dryRun({ id })
  if (dry === undefined) throw new Error('no automations engine')
  return dry
}

describe('the doorbell after dark (#160)', () => {
  it('turns the chosen room on for a ring after sunset, and the poll turns it off after the set minutes, with no AI call', async () => {
    at('2026-03-20T20:00:00.000Z')
    const s = await setup()
    await s.turnOn(DOORBELL, { room: ROOM, minutes: 5 })
    await s.ringPoll()
    await s.huePoll()

    await s.ring(ding(0.5))
    expect(s.room()).toEqual([true, true])

    later(4)
    await s.huePoll()
    expect(s.room()).toEqual([true, true])
    later(1)
    await s.huePoll()
    expect(s.room()).toEqual([false, false])
    noAi(s.t)
  })

  it('changes nothing for the same ring before sunset, or for a ring 10 minutes old, and the dry run says why', async () => {
    // A ring 10 minutes old after dark (found after a restart): no event, so no light.
    at('2026-03-20T20:00:00.000Z')
    const stale = await setup()
    await stale.turnOn(DOORBELL, { room: ROOM })
    await stale.ringPoll()
    await stale.ring(ding(10))
    expect(stale.room()).toEqual([false, false])
    const none = await dryRun(stale.t, DOORBELL)
    expect(none.trigger.payload).toEqual({ from: 'none', matches: false })
    expect(none.verdict).toMatchObject({
      fires: false,
      reason: 'no such event yet',
    })
    expect(none.conditions).toEqual([{ at: 'conditions.0', holds: true, value: 'down' }])

    // The same ring while the sun is up: the event comes, the sun condition stops it.
    at('2026-03-20T12:00:00.000Z')
    const s = await setup()
    await s.turnOn(DOORBELL, { room: ROOM })
    await s.ringPoll()
    await s.ring(ding(0.5))
    expect(s.room()).toEqual([false, false])
    const day = await dryRun(s.t, DOORBELL)
    expect(day.trigger.payload).toMatchObject({ from: 'latest', matches: true })
    expect(day.conditions).toEqual([{ at: 'conditions.0', holds: false, value: 'up' }])
    expect(day.verdict).toMatchObject({ fires: false, reason: 'condition 1 is false' })
    expect(day.actions).toEqual([
      expect.objectContaining({
        call: 'hue.lightFor',
        input: { roomId: ROOM, minutes: 5 },
        fits: true,
      }) as unknown,
    ])

    // After dark the same latest ring would fire: only the sun was in the way.
    at('2026-03-20T20:00:00.000Z')
    expect((await dryRun(s.t, DOORBELL)).verdict).toMatchObject({ fires: true })
    for (const x of [stale, s]) {
      expect(x.bridge.calls.filter((c) => c.method === 'PUT')).toEqual([])
      noAi(x.t)
    }
  })

  it('leaves a room that was already on as it was when the hold ends, and one someone changed', async () => {
    at('2026-03-20T20:00:00.000Z')
    const s = await setup()
    await s.turnOn(DOORBELL, { room: ROOM, minutes: 5 })
    s.bridge.light('6').state.on = true
    await s.huePoll()
    await s.ring(ding(0.5))
    expect(s.room()).toEqual([true, false])
    later(6)
    await s.huePoll()
    expect(s.room()).toEqual([true, false])

    // Off again; a ring turns the room on, then someone dims a light: the hold only goes.
    s.bridge.light('6').state.on = false
    await s.huePoll()
    await s.ring(ding(0.5))
    expect(s.room()).toEqual([true, true])
    s.bridge.light('7').state.bri = 40
    later(6)
    await s.huePoll()
    expect(s.room()).toEqual([true, true])
    noAi(s.t)
  })
})

describe('a time and a sunset on the lights (#160)', () => {
  it('turn every light off at the set time, and a room on before sunset, under a fake clock', async () => {
    at('2026-03-20T23:29:00.000Z')
    const s = await setup()
    await s.turnOn(ALL_OFF)
    await s.huePoll()
    expect(s.bridge.light('1').state.on).toBe(true)
    at('2026-03-20T23:30:00.000Z')
    await s.t.automations?.tick(clock)
    await s.settle()
    expect(Object.values(s.bridge.state.lights).some((l) => l.state.on)).toBe(false)

    await s.turnOn(SUNSET, { room: ROOM })
    const sunset = sunTimes('2026-03-21', { lat: 0, lon: 0 }).sunset?.getTime() ?? 0
    clock = new Date(Math.floor(sunset / 60_000) * 60_000 - 20 * 60_000)
    await s.huePoll()
    const fired: number[] = []
    for (let m = -20; m <= -10; m++) {
      await s.huePoll()
      await s.t.automations?.tick(clock)
      await s.settle()
      if (s.room().every(Boolean)) fired.push(m)
      later(1)
    }
    expect(fired[0]).toBeGreaterThanOrEqual(-16)
    expect(fired[0]).toBeLessThanOrEqual(-14)
    noAi(s.t)
  })

  it('the dry run says each would fire at its time under a fake clock, and why not when the clock or the latest reading is off', async () => {
    at('2026-03-20T23:20:00.000Z')
    const s = await setup()
    await s.turnOn(ALL_OFF)
    await s.turnOn(SUNSET, { room: ROOM })
    const everyLightOff = () => {
      for (const l of Object.values(s.bridge.state.lights)) l.state.on = false
    }

    // A reading at 23:20 is too old by 23:30.
    await s.huePoll()
    let late = await dryRun(s.t, ALL_OFF)
    expect(late.trigger.next).toBe('2026-03-20T23:30:00.000Z')
    expect(late.conditions[0]).toMatchObject({
      holds: false,
      ageSeconds: 600,
      why: 'the latest is over 5 minutes old',
    })
    expect(late.verdict).toMatchObject({
      fires: false,
      reason: 'condition 1 is false (the latest is over 5 minutes old)',
    })
    // A fresh reading with a light on: it would fire at 23:30.
    at('2026-03-20T23:28:00.000Z')
    await s.huePoll()
    late = await dryRun(s.t, ALL_OFF)
    expect(late.trigger.next).toBe('2026-03-20T23:30:00.000Z')
    expect(late.verdict).toMatchObject({ fires: true })
    expect(late.actions).toEqual([
      expect.objectContaining({
        call: 'hue.set',
        input: { target: 'all', power: 'off' },
        fits: true,
      }) as unknown,
    ])
    // Every light already off: nothing to do.
    everyLightOff()
    await s.huePoll()
    late = await dryRun(s.t, ALL_OFF)
    expect(late.conditions[0]).toMatchObject({ holds: false, value: 0 })
    expect(late.verdict).toMatchObject({ fires: false, reason: 'condition 1 is false' })

    // Twenty minutes before sunset with every light off: it would fire 15 minutes before.
    const sunset = sunTimes('2026-03-21', { lat: 0, lon: 0 }).sunset?.getTime() ?? 0
    clock = new Date(sunset - 20 * 60_000)
    await s.huePoll()
    let dusk = await dryRun(s.t, SUNSET)
    expect(dusk.trigger.next).toBe(new Date(sunset - 15 * 60_000).toISOString())
    expect(dusk.verdict).toMatchObject({ fires: true })
    expect(dusk.actions).toEqual([
      expect.objectContaining({
        call: 'hue.apply',
        input: { kind: 'room', id: ROOM, on: true },
        fits: true,
      }) as unknown,
    ])
    // A light on: it would not.
    s.bridge.light('6').state.on = true
    await s.huePoll()
    dusk = await dryRun(s.t, SUNSET)
    expect(dusk.conditions[0]).toMatchObject({ holds: false, value: 1 })
    expect(dusk.verdict).toMatchObject({ fires: false, reason: 'condition 1 is false' })

    expect(s.bridge.calls.filter((c) => c.method === 'PUT')).toEqual([])
    noAi(s.t)
  })

  it('all three start off, as a portal’s default does', async () => {
    const s = await setup()
    const list = (await s.t.automations?.list()) ?? []
    expect(
      list
        .filter((a) => ['ring', 'hue'].includes(a.id.split('.')[0] ?? ''))
        .map((a) => [a.id, a.on])
        .sort(),
    ).toEqual([
      [ALL_OFF, false],
      [SUNSET, false],
      [DOORBELL, false],
    ])
  })
})

describe('the seven shipped automations, removed (#1495)', () => {
  /** What each portal shipped until this build, by its id. */
  const SHIPPED: Record<string, string[]> = {
    hue: ['hue.allOffLate', 'hue.roomOnAtSunset'],
    ring: ['ring.porchLightAfterDark'],
    'quit-that': ['quit-that.buttonCheckIn'],
    echo: ['echo.switchAlert'],
    todo: ['todo.focusLights', 'todo.breakLights'],
  }
  /** A portal as an older build shipped it: its id and its defaults, with a synthetic spec. */
  const older = (id: string, ids: string[]): PluginDef =>
    definePlugin({
      manifest: defineManifest({
        id,
        name: 'An older build',
        version: '0.0.0',
        description: 'A synthetic stand-in for an older build.',
        apiVersion: SDK_API_VERSION,
      }),
      automations: ids.map((automation) =>
        defineAutomation({
          id: automation,
          title: 'A shipped default',
          description: 'Synthetic.',
          spec: {
            trigger: { at: { param: 'time' } },
            actions: [{ alert: { text: 'A synthetic alert.' } }],
            params: { time: { type: 'time', label: 'Time' } },
          },
        }),
      ),
    })

  it('no portal ships one, and a home that stored them finds each gone, off and kept on its next start', async () => {
    expect(new PluginRegistry(PLUGINS).automations).toEqual([])

    const t = await testApp({
      plugins: Object.entries(SHIPPED).map(([id, ids]) => older(id, ids)),
      now,
      automations: true,
    })
    const on = await t.call('PATCH', '/v1/automations/hue.allOffLate', {
      token: t.admin,
      body: { on: true, params: { time: '22:00' } },
    })
    expect(on.status).toBe(200)

    // The next start runs this build's portals on the same database.
    const engine = new AutomationEngine({
      db: t.db,
      registry: new PluginRegistry(PLUGINS.filter((p) => p.manifest.id in SHIPPED)),
      host: t.host,
      alerts: t.alerts,
      bus: t.bus,
      profile: () => t.profile.get(),
      log: pino({ level: 'silent' }),
      now,
    })
    if (t.delivery === undefined) throw new Error('no delivery')
    await engine.start(t.delivery)
    try {
      for (const id of Object.values(SHIPPED).flat()) {
        expect(await engine.get(id), id).toMatchObject({ source: 'default', on: false, gone: true })
      }
      expect(await engine.get('hue.allOffLate')).toMatchObject({ params: { time: '22:00' } })
    } finally {
      engine.stop()
    }
  })
})
