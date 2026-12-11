// Light animations (#938), with the fake bridge and a fake clock. Synthetic rooms and lights.
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { dashboard as dashboardContract } from '../contract.ts'
import { huePlugin } from '../server/index.ts'
import { xyFor } from '../server/paint.ts'
import { effects, lockRooms } from '../server/schema.ts'
import { fakeBridge, secrets, type FakeBridge, type FakeLight } from './fake-bridge.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')
const at = (seconds: number) => ({ now: new Date(T0.getTime() + seconds * 1_000) })

/** Room 7: twelve colour lights, half of them on, and one light that shows only whites. */
function roomBridge() {
  const lights: Record<string, FakeLight> = {}
  for (let i = 1; i <= 12; i++) {
    lights[String(30 + i)] = {
      name: `Bulb ${String(i)}`,
      state: {
        on: i % 2 === 0,
        bri: 20 * i,
        colormode: 'xy',
        xy: [0.3 + i / 100, 0.3],
        reachable: true,
      },
    }
  }
  lights['50'] = {
    name: 'White bulb',
    state: { on: true, bri: 120, colormode: 'ct', ct: 300, reachable: true },
  }
  return fakeBridge({
    lights,
    groups: { '7': { name: 'Room A', type: 'Room', lights: Object.keys(lights) } },
    scenes: {},
  })
}

function setup(bridge: FakeBridge = roomBridge()) {
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const db = testDb(plugin.migrations)
  const make = (o: FakeContextOptions = {}) =>
    fakeContext({ now: T0, secrets: secrets(), db, ...o })
  const run = async (name: string, input: object, o: FakeContextOptions = {}) => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return await a.run(a.contract.input.parse(input), make(o).ctx)
  }
  const tick = async (seconds: number) => {
    await plugin.jobs.find((j) => j.name === 'hue.effects')?.run(make(at(seconds)).job)
  }
  const puts = () => bridge.calls.filter((c) => c.method === 'PUT')
  return { bridge, db, plugin, make, run, tick, puts }
}

describe('hue.startEffect and the hue.effects job (#938)', () => {
  it('keeps a snapshot, steps the lights within the budget and puts them back on stop', async () => {
    const s = setup()
    const before = structuredClone(s.bridge.state.lights)
    const input = { room: '7', effect: 'drift', theme: 'neon-night', speed: 'fast' }
    expect(await s.run('hue.startEffect', input)).toEqual({ started: true })
    const [row] = await s.db.select().from(effects)
    expect(Object.keys(row?.snapshot ?? {})).toHaveLength(13)
    // The light as it was, without its reachability.
    expect(row?.snapshot['31']).toEqual({
      on: false,
      bri: 20,
      colormode: 'xy',
      xy: before['31']?.state.xy,
    })
    const dash = dashboardContract.output.parse(await s.run('hue.dashboard', {}))
    expect(dash.effects).toEqual([
      {
        room: '7',
        effect: 'drift',
        theme: 'neon-night',
        speed: 'fast',
        startedAt: T0.toISOString(),
        endsAt: null,
      },
    ])

    // A tick sends at most 8 light writes and no group write; the rest go on the next tick.
    let n = s.puts().length
    await s.tick(0)
    const first = s.puts().slice(n)
    expect(first).toHaveLength(8)
    expect(first.every((c) => c.path.startsWith('/lights/'))).toBe(true)
    expect(first[0]).toMatchObject({
      path: '/lights/31/state',
      body: { on: true, bri: 178, xy: xyFor('#ff2bd6', { name: 'any', state: { on: true } }) },
    })
    n = s.puts().length
    await s.tick(1)
    expect(s.puts().length - n).toBeLessThanOrEqual(8)
    for (const [id, l] of Object.entries(s.bridge.state.lights)) {
      expect(l.state, id).not.toEqual(before[id]?.state)
    }
    expect(s.bridge.light('50').state).toMatchObject({ on: true, ct: 250, bri: 178 })

    // A new animation in its place keeps the first one's snapshot.
    expect(await s.run('hue.startEffect', { room: '7', effect: 'party' }, at(2))).toEqual({
      started: true,
    })
    const [again] = await s.db.select().from(effects)
    expect(again?.effect).toBe('party')
    expect(again?.snapshot).toEqual(row?.snapshot)
    await s.tick(3)

    expect(await s.run('hue.stopEffect', { room: '7' }, at(4))).toEqual({ stopped: true })
    expect(s.bridge.state.lights).toEqual(before)
    expect(await s.db.select().from(effects)).toEqual([])
  })

  it('leaves a room switched off as it is, and puts a room back before a lock saves it', async () => {
    const s = setup(fakeBridge())
    // Studio (2): its lights come on with the first step, then someone switches them off.
    await s.run('hue.startEffect', { room: '2', effect: 'party' })
    await s.tick(0)
    s.bridge.light('3').state.on = false
    s.bridge.light('5').state.on = false
    await s.tick(12)
    expect(s.bridge.light('3').state.on || s.bridge.light('5').state.on).toBe(false)
    expect(await s.db.select().from(effects)).toEqual([])

    expect(await s.run('hue.startEffect', { room: '1', effect: 'drift' })).toEqual({
      started: false,
      reason: 'needs-theme',
    })
    expect(await s.run('hue.startEffect', { room: '1', effect: 'candle' })).toEqual({
      started: true,
    })
    await s.tick(1)
    // The lock's snapshot is the room's own look, not a flicker of the candle.
    await s.run('hue.lock', { room: '1', key: 'zorbulon:2026-03-01', fadeMinutes: 0 }, at(2))
    const [saved] = await s.db.select().from(lockRooms)
    expect(saved?.snapshot).toEqual({
      '1': { on: true, bri: 254, colormode: 'xy', xy: [0.6915, 0.3083], hue: 0, sat: 254 },
      '2': { on: false, bri: 100, colormode: 'ct', ct: 366 },
    })
    expect(await s.db.select().from(effects)).toEqual([])

    expect(await s.run('hue.startEffect', { room: '0', effect: 'party' })).toEqual({
      started: false,
      reason: 'locked',
    })
    await expect(s.run('hue.applyTheme', { room: '1', theme: 'relax' })).rejects.toMatchObject({
      code: 'locked',
    })
  })

  it('keeps a newer reading of the lights when an older one comes back after it', async () => {
    // Studio (2), all off before the start. A poll asked for the lights at 11.5 s, and its answer,
    // with them still off, is the last to come back: after the tick's own reading at 12 s.
    const bridge = fakeBridge()
    bridge.light('3').state.on = false
    const before = JSON.stringify(bridge.state.lights)
    let older: string | null = null
    const s = setup({
      ...bridge,
      fetch: (url, init) => {
        if (older !== null && (init.method ?? 'GET') === 'GET' && url.endsWith('/lights')) {
          const body = older
          older = null
          return Promise.resolve(new Response(body))
        }
        return bridge.fetch(url, init)
      },
    })
    await s.run('hue.startEffect', { room: '2', effect: 'party' })
    await s.tick(0)
    expect(bridge.light('3').state.on && bridge.light('5').state.on).toBe(true)
    await s.tick(12)
    older = before
    await s.plugin.jobs.find((j) => j.name === 'hue.poll')?.run(s.make(at(11.5)).job)
    expect(older).toBeNull()

    await s.tick(13)
    expect(await s.db.select().from(effects)).toHaveLength(1)
  })

  it('keeps running when a reading asked for before its first step comes back after it', async () => {
    // Studio (2), all off. The start's own re-read of the lights is on its way back, with them
    // still off, while the first tick turns them on: that reading says nothing of a switch-off.
    const bridge = fakeBridge()
    bridge.light('3').state.on = false
    let clock = T0.getTime()
    let lightReads = 0
    let midRead: (() => Promise<void>) | null = null
    const s = setup({
      ...bridge,
      fetch: async (url, init) => {
        const res = await bridge.fetch(url, init)
        if ((init.method ?? 'GET') === 'GET' && url.endsWith('/lights') && ++lightReads === 2) {
          await midRead?.()
        }
        return res
      },
    })
    midRead = async () => {
      await s.tick(1)
      clock = T0.getTime() + 1_100
    }
    const start = s.plugin.actions.find((a) => a.contract.name === 'hue.startEffect')
    const ctx = { ...s.make().ctx, now: () => new Date(clock) }
    await start?.run(start.contract.input.parse({ room: '2', effect: 'party' }), ctx)
    expect(bridge.light('3').state.on && bridge.light('5').state.on).toBe(true)

    await s.tick(2)
    expect(await s.db.select().from(effects)).toHaveLength(1)
    expect(bridge.light('3').state.on && bridge.light('5').state.on).toBe(true)
  })

  it("ends a newer build's animation alone, and steps the others (after a rollback)", async () => {
    const s = setup()
    expect(await s.run('hue.startEffect', { room: '7', effect: 'party' })).toEqual({
      started: true,
    })
    // Written by a newer build, an effect this one doesn't know, waiting longer than room 7's.
    await s.db.insert(effects).values({
      room: '9',
      effect: 'fireplace' as never,
      theme: null,
      speed: 'medium',
      startedAt: new Date(T0.getTime() - 60_000).toISOString(),
      endsAt: null,
      snapshot: {},
      state: { order: ['50'] },
    })
    const n = s.puts().length
    await s.tick(0)
    expect(s.puts().length).toBeGreaterThan(n)
    expect((await s.db.select().from(effects)).map((r) => r.room)).toEqual(['7'])
  })
})
