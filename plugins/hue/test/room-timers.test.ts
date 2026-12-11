// A room's own timer (#1240): off after a set time, with a warning and Keep on. The fake bridge
// and a fake clock; invented rooms and lights.
import type { PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { dashboard, roomTimers, setRoomTimer } from '../contract.ts'
import { huePlugin } from '../server/index.ts'
import { onSince } from '../server/schema.ts'
import { fakeBridge, secrets, type FakeGroup, type FakeLight } from './fake-bridge.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')
const at = (minutes: number): FakeContextOptions => ({
  now: new Date(T0.getTime() + minutes * 60_000),
})

/**
 * Room A (two lights), Room B (one), and a zone over a light of each. `alerts`, when given, is
 * the one ctx.alerts every call shares, as core keeps one open alert per key across them.
 */
function setup(alerts?: PluginContext['alerts']) {
  const lights: Record<string, FakeLight> = {
    '51': { name: 'Lamp one', state: { on: false, bri: 200, reachable: true } },
    '52': { name: 'Lamp two', state: { on: false, bri: 150, reachable: true } },
    '53': { name: 'Lamp three', state: { on: false, bri: 120, reachable: true } },
  }
  const groups: Record<string, FakeGroup> = {
    '7': { name: 'Room A', type: 'Room', lights: ['51', '52'] },
    '8': { name: 'Room B', type: 'Room', lights: ['53'] },
    '9': { name: 'Zone C', type: 'Zone', lights: ['51', '53'] },
  }
  const bridge = fakeBridge({ lights, groups, scenes: {} })
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const db = testDb(plugin.migrations)
  const raised: { alert: string; key: string; text: string; status: string }[] = []
  const resolved: { alert: string; key: string }[] = []
  const make = (o: FakeContextOptions = {}) => {
    const f = fakeContext({ now: T0, secrets: secrets(), db, ...o })
    return alerts === undefined ? f : { ...f, ctx: { ...f.ctx, alerts }, job: { ...f.job, alerts } }
  }
  const run = async (name: string, input: object, o: FakeContextOptions = {}) => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return await a.run(a.contract.input.parse(input), make(o).ctx)
  }
  const poll = async (o: FakeContextOptions = {}) => {
    const f = make(o)
    await plugin.jobs.find((j) => j.name === 'hue.poll')?.run(f.job)
    raised.push(
      ...f.raised.map((r) => ({
        alert: r.alert,
        key: r.key,
        text: r.message.text,
        status: r.status,
      })),
    )
    resolved.push(...f.resolved.map((r) => ({ alert: r.alert, key: r.key })))
  }
  const press = async (key: string, button: string, o: FakeContextOptions = {}) => {
    const alert = plugin.alerts.find((x) => x.name === 'hue.autoOff')
    if (alert === undefined) throw new Error('no hue.autoOff')
    return await alert.onButton({ key, button }, make(o).ctx)
  }
  const on = (...ids: string[]) => {
    for (const id of ids) bridge.light(id).state.on = true
  }
  const isOn = (id: string) => bridge.light(id).state.on
  const autoOffs = () => raised.filter((r) => r.alert === 'hue.autoOff')
  return { bridge, db, run, poll, press, on, isOn, raised, resolved, autoOffs }
}

describe("a room's own timer (#1240)", () => {
  it('warns once at 50 minutes and turns the room off at 60', async () => {
    const s = setup()
    expect(
      setRoomTimer.output.parse(
        await s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 60, warnMinutes: 10 }),
      ),
    ).toEqual({ timer: { room: '7', offAfterMinutes: 60, warnMinutes: 10 } })
    s.on('51', '52')
    await s.poll(at(0))
    for (const m of [20, 49]) await s.poll(at(m))
    expect(s.autoOffs()).toEqual([])
    for (const m of [50, 51, 55]) await s.poll(at(m))
    expect(s.autoOffs()).toEqual([
      {
        alert: 'hue.autoOff',
        key: '7',
        text: '💡 **Room A** turns off in 10 min.',
        status: 'sent',
      },
    ])
    // The row shows when it turns off.
    const d = dashboard.output.parse(await s.run('hue.dashboard', {}, at(55)))
    expect(d.rooms.find((r) => r.id === '7')?.timer).toEqual({
      offAfterMinutes: 60,
      warnMinutes: 10,
      offAt: at(60).now?.toISOString(),
      kept: false,
    })
    await s.poll(at(60))
    expect([s.isOn('51'), s.isOn('52')]).toEqual([false, false])
    expect(await s.db.select().from(onSince)).toEqual([])
    // Off and done: no new warning.
    await s.poll(at(61))
    expect(s.autoOffs()).toHaveLength(1)
  })

  it('counts a timer set on a room long on from when it was set, warning first', async () => {
    const s = setup()
    s.on('53')
    await s.poll(at(0))
    await s.run('hue.setRoomTimer', { room: '8', offAfterMinutes: 60, warnMinutes: 10 }, at(120))
    await s.poll(at(121))
    expect(s.isOn('53')).toBe(true)
    expect(s.autoOffs()).toEqual([])
    await s.poll(at(170))
    expect(s.autoOffs().map((r) => r.text)).toEqual(['💡 **Room B** turns off in 10 min.'])
    expect(s.isOn('53')).toBe(true)
    await s.poll(at(180))
    expect(s.isOn('53')).toBe(false)
  })

  it('Keep stops the off and warnings until the room is seen off; the next time on starts afresh', async () => {
    const s = setup()
    await s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 60, warnMinutes: 10 })
    s.on('51')
    await s.poll(at(0))
    await s.poll(at(50))
    expect(await s.press('7', 'keep', at(51))).toEqual({
      text: '💡 Keeping Room A on until you turn it off.',
      mute: true,
    })
    for (const m of [60, 90, 200]) await s.poll(at(m))
    expect(s.isOn('51')).toBe(true)
    expect(s.autoOffs()).toHaveLength(1)
    const d = dashboard.output.parse(await s.run('hue.dashboard', {}, at(201)))
    expect(d.rooms.find((r) => r.id === '7')?.timer).toMatchObject({ kept: true, offAt: null })
    // Seen off, then on again: its timer starts afresh.
    s.bridge.light('51').state.on = false
    await s.poll(at(210))
    s.on('51')
    await s.poll(at(220))
    await s.poll(at(270))
    expect(s.autoOffs()).toHaveLength(2)
    await s.poll(at(280))
    expect(s.isOn('51')).toBe(false)
  })

  it('ends the open warning when the timer is cleared or changed, so the next warning goes', async () => {
    const core = fakeContext({ now: T0 })
    const s = setup(core.ctx.alerts)
    await s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 60, warnMinutes: 10 })
    s.on('51')
    await s.poll(at(0))
    await s.poll(at(50))
    await s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: null }, at(52))
    expect(core.resolved.map((r) => r.key)).toEqual(['7'])
    // Set again: its own warning goes. Changed while that one is open: the next goes too.
    await s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 30, warnMinutes: 10 }, at(60))
    await s.poll(at(80))
    await s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 45, warnMinutes: 10 }, at(85))
    await s.poll(at(120))
    expect(core.raised.map((r) => r.status)).toEqual(['sent', 'sent', 'sent'])
    expect(s.isOn('51')).toBe(true)
  })

  it('Turn off now turns it off; a press once the room is off changes nothing', async () => {
    const s = setup()
    await s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 60, warnMinutes: 10 })
    s.on('51', '52')
    await s.poll(at(0))
    await s.poll(at(50))
    expect(await s.press('7', 'off', at(52))).toEqual({
      text: '✅ Room A turned off.',
      resolve: true,
    })
    expect([s.isOn('51'), s.isOn('52')]).toEqual([false, false])
    const n = s.bridge.calls.length
    expect(await s.press('7', 'keep', at(53))).toEqual({
      text: 'Room A is already off.',
      resolve: true,
    })
    expect(s.bridge.calls.slice(n).filter((c) => c.method === 'PUT')).toEqual([])
  })

  it('leaves a room without a timer as today, keeps a timed room out of hue.onTooLong, never turns a locked room off', async () => {
    const s = setup()
    await s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 60, warnMinutes: 10 })
    s.on('51', '53')
    await s.poll(at(0))
    // Room B has no timer: on past 3 hours it gets today's ask, and stays on.
    await s.poll(at(181))
    expect(s.isOn('53')).toBe(true)
    expect(s.raised.filter((r) => r.alert === 'hue.onTooLong').map((r) => r.key)).toEqual(['8'])
    // Room A turned off at its own time on that poll and was never asked about.
    expect(s.isOn('51')).toBe(false)

    const t = setup()
    await t.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 30, warnMinutes: 0 })
    t.on('51')
    await t.poll(at(0))
    await t.run('hue.lock', { room: '7', key: 'zorbulon:2026-03-01', fadeMinutes: 0 }, at(1))
    for (const m of [30, 60, 120]) await t.poll(at(m))
    expect(t.isOn('51')).toBe(true)
    expect(t.autoOffs()).toEqual([])
  })

  it('tries a refused off again on the next poll, and turns off on time with the warning off', async () => {
    const s = setup()
    await s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 60, warnMinutes: 10 })
    s.on('51')
    await s.poll({ ...at(0), alertsOff: ['hue.autoOff'] })
    await s.poll({ ...at(50), alertsOff: ['hue.autoOff'] })
    expect(s.autoOffs().map((r) => r.status)).toEqual(['off'])
    s.bridge.refuse.add('/groups/7/action')
    await s.poll({ ...at(60), alertsOff: ['hue.autoOff'] })
    expect(s.isOn('51')).toBe(true)
    s.bridge.refuse.delete('/groups/7/action')
    await s.poll({ ...at(60.2), alertsOff: ['hue.autoOff'] })
    expect(s.isOn('51')).toBe(false)
  })

  it('refuses a zone, an unknown room, minutes out of range and a warning not shorter than the timer', async () => {
    const s = setup()
    expect(roomTimers.output.parse(await s.run('hue.roomTimers', {}))).toEqual({ timers: [] })
    await expect(
      s.run('hue.setRoomTimer', { room: '9', offAfterMinutes: 60 }),
    ).rejects.toMatchObject({ code: 'unknown_room' })
    await expect(
      s.run('hue.setRoomTimer', { room: '99', offAfterMinutes: 60 }),
    ).rejects.toMatchObject({ code: 'unknown_room' })
    expect(() => setRoomTimer.input.parse({ room: '7', offAfterMinutes: 4 })).toThrow()
    expect(() => setRoomTimer.input.parse({ room: '7', offAfterMinutes: 721 })).toThrow()
    expect(() =>
      setRoomTimer.input.parse({ room: '7', offAfterMinutes: 60, warnMinutes: 61 }),
    ).toThrow()
    await expect(
      s.run('hue.setRoomTimer', { room: '7', offAfterMinutes: 15, warnMinutes: 15 }),
    ).rejects.toMatchObject({ code: 'warning_too_long' })
    await s.run('hue.setRoomTimer', { room: '8', offAfterMinutes: 90 })
    expect(await s.run('hue.roomTimers', {})).toEqual({
      timers: [{ room: '8', offAfterMinutes: 90, warnMinutes: 10 }],
    })
    await s.run('hue.setRoomTimer', { room: '8', offAfterMinutes: null })
    expect(await s.run('hue.roomTimers', {})).toEqual({ timers: [] })
  })
})
