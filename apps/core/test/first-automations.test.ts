// The first automations (#160), end to end: Ring on a fake RingSource, Hue on the fake bridge,
// the fake AI client, a fake clock and a synthetic location (lat 0 lon 0, where the sun sets
// near 18:00 UTC all year). Synthetic rooms, lights, cameras and ids only.
import { describe, expect, it } from 'vitest'
import { fakeBridge, KEY } from '../../../plugins/hue/test/fake-bridge.ts'
import { huePlugin } from '../../../plugins/hue/server/index.ts'
import { ringPlugin } from '../../../plugins/ring/server/index.ts'
import type { RingSource, SourceEvent } from '../../../plugins/ring/server/source.ts'
import { sunTimes } from '../src/automations/sun.ts'
import { testApp, type TestApp } from './helpers.ts'

const CAMERA = '1000001'
const ROOM = '5'
const DOORBELL = 'ring.porchLightAfterDark'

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
      ringPlugin({ source }),
      huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() }),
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

  it('changes nothing for the same ring before sunset, or for a ring 10 minutes old', async () => {
    at('2026-03-20T12:00:00.000Z')
    const s = await setup()
    await s.turnOn(DOORBELL, { room: ROOM })
    await s.ring(ding(0.5))
    expect(s.room()).toEqual([false, false])

    // After dark, but the ring is 10 minutes old (found after a restart): no event, no light.
    at('2026-03-20T20:00:00.000Z')
    await s.ring(ding(10))
    expect(s.room()).toEqual([false, false])
    expect(s.bridge.calls.filter((c) => c.method === 'PUT')).toEqual([])
    noAi(s.t)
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

describe("Hue's defaults (#160)", () => {
  it('turn every light off at the set time, and a room on before sunset, under a fake clock', async () => {
    at('2026-03-20T23:29:00.000Z')
    const s = await setup()
    await s.turnOn('hue.allOffLate')
    await s.huePoll()
    expect(s.bridge.light('1').state.on).toBe(true)
    at('2026-03-20T23:30:00.000Z')
    await s.t.automations?.tick(clock)
    await s.settle()
    expect(Object.values(s.bridge.state.lights).some((l) => l.state.on)).toBe(false)

    await s.turnOn('hue.roomOnAtSunset', { room: ROOM })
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

  it('all three ship off', async () => {
    const s = await setup()
    const list = (await s.t.automations?.list()) ?? []
    expect(
      list
        .filter((a) => ['ring', 'hue'].includes(a.id.split('.')[0] ?? ''))
        .map((a) => [a.id, a.on])
        .sort(),
    ).toEqual([
      ['hue.allOffLate', false],
      ['hue.roomOnAtSunset', false],
      [DOORBELL, false],
    ])
  })
})
