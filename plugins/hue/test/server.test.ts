import { ActionError, type ActionImpl } from '@widgetbutler/sdk'
import { fakeContext, type FakeContextOptions } from '@widgetbutler/sdk/testing'
import { testDb } from '@widgetbutler/sdk/testing/db'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ctRgb, hsRgb, stateHex, xyRgb } from '../colour.ts'
import {
  dashboard as dashboardContract,
  set as setContract,
  status as statusContract,
} from '../contract.ts'
import { huePlugin } from '../server/index.ts'
import { fakeBridge, KEY, secrets, type FakeBridge } from './fake-bridge.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')

function setup(opts: FakeContextOptions & { bridge?: FakeBridge } = {}) {
  const bridge = opts.bridge ?? fakeBridge()
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const db = opts.db ?? testDb(plugin.migrations)
  const make = (o: FakeContextOptions = {}) =>
    fakeContext({ now: T0, secrets: secrets(), db, ...opts, ...o })
  const action = (name: string): ActionImpl => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return a
  }
  const command = plugin.commands[0]
  if (command === undefined) throw new Error('no command')
  const alert = plugin.alerts[0]
  if (alert === undefined) throw new Error('no alert')
  const poll = async (f = make()) => {
    const job = plugin.jobs.find((j) => j.name === 'hue.poll')
    await job?.run(f.job)
    return f
  }
  return { bridge, plugin, db, make, action, command, alert, poll }
}

let tmp: string | null = null
afterEach(async () => {
  if (tmp !== null) await rm(tmp, { recursive: true, force: true })
  tmp = null
})

describe('hue.status (v0.1’s hue_status)', () => {
  it('lists rooms and zones, lights with their room, and scene names with their room', async () => {
    const { action, make } = setup()
    const out = statusContract.output.parse(await action('hue.status').run({}, make().ctx))
    expect(out.rooms).toEqual([
      { name: 'Den', type: 'Room', on: 'some', bri_pct: 79 },
      { name: 'Studio', type: 'Room', on: 'some', bri_pct: 50 },
      { name: 'Reading corner', type: 'Zone', on: 'all' },
    ])
    expect(out.lights).toEqual([
      { name: 'Desk lamp', room: 'Den', on: true, bri_pct: 100, reachable: true },
      { name: 'Shelf strip', room: 'Den', on: false, bri_pct: 39, reachable: true },
      { name: 'Floor light', room: 'Studio', on: true, bri_pct: 50, reachable: true },
      { name: 'Porch bulb', room: 'Studio', on: false, bri_pct: 20, reachable: false },
      { name: 'Signe gradient', room: 'Studio', on: false, bri_pct: 4, reachable: true },
    ])
    expect(out.scenes).toEqual(['Relax (Den)', 'Bright (Studio)', 'Relax (Studio)', 'Wake up'])
  })

  it('says the bridge isn’t set up, or didn’t answer, without ever showing its key', async () => {
    const { action, make, bridge } = setup()
    await expect(
      action('hue.status').run({}, make({ secrets: new Map() }).ctx),
    ).rejects.toMatchObject({
      code: 'hue_not_set_up',
    })
    bridge.down = true
    const err = (await action('hue.status')
      .run({}, make().ctx)
      .catch((e: unknown) => e)) as ActionError
    expect(err).toBeInstanceOf(ActionError)
    expect(err.code).toBe('bridge_unreachable')
    expect(err.message).not.toContain(KEY)
  })
})

describe('hue.set (v0.1’s hue_set)', () => {
  const run = async (input: object, s = setup()) =>
    setContract.output.parse(
      await s.action('hue.set').run(setContract.input.parse(input), s.make().ctx),
    )

  it('finds a room by name without "the" or "lights", and reads the change back', async () => {
    const s = setup()
    expect(await run({ target: 'the den lights', power: 'off' }, s)).toEqual({
      ok: true,
      target: 'Den',
      type: 'group',
      requested: { on: false },
      verified_state: { any_on: false, all_on: false, bri: 200 },
    })
    expect(s.bridge.calls.find((c) => c.method === 'PUT')).toEqual({
      method: 'PUT',
      path: '/groups/1/action',
      body: { on: false },
    })
  })

  it('takes "all" as every light, brightness as a percentage, and finds single lights', async () => {
    const s = setup()
    expect((await run({ target: 'all', power: 'on' }, s)).target).toBe('All lights')
    const out = await run({ target: 'floor', brightness: 50 }, s)
    expect(out).toMatchObject({
      target: 'Floor light',
      type: 'light',
      requested: { bri: 127, on: true },
    })
    expect(out.verified_state).toEqual({ on: true, bri: 127 })
  })

  it('applies a named scene to a room, and refuses one for a single light', async () => {
    const s = setup()
    expect(await run({ target: 'studio', scene: 'relax' }, s)).toMatchObject({
      requested: { scene: 'relax' },
    })
    expect(s.bridge.calls.find((c) => c.method === 'PUT')?.body).toEqual({ scene: 's3' })
    await expect(run({ target: 'desk lamp', scene: 'relax' }, s)).rejects.toMatchObject({
      code: 'not_a_room',
    })
    await expect(run({ target: 'den', scene: 'disco' }, s)).rejects.toMatchObject({
      message: 'No scene "disco"',
    })
  })

  it('names the rooms when it can’t find one, and refuses a request with nothing to do', async () => {
    await expect(run({ target: 'garage', power: 'on' })).rejects.toMatchObject({
      message: 'No room or light named "garage". Rooms: Den, Studio',
    })
    await expect(run({ target: 'den' })).rejects.toMatchObject({ code: 'nothing_to_change' })
  })

  it('says so when the bridge accepts a change it doesn’t carry out', async () => {
    const s = setup()
    s.bridge.ignorePuts = true
    expect(await run({ target: 'den', power: 'off' }, s)).toMatchObject({
      ok: false,
      error: 'Bridge accepted the command but state did not change',
    })
  })

  it('is refused in shadow mode, by core', () => {
    expect(setContract.mutates).toBe(true)
  })
})

describe('hue.mood', () => {
  const reply = {
    summary: 'Cozy and warm.',
    lights: [
      { id: '1', on: true, bri: 300, xy: [0.58, 0.4], ct: null },
      { id: '3', on: true, bri: 120, xy: [0.5, 0.5], ct: 600 },
      { id: '2', on: true, bri: 80, xy: null, ct: 400 },
      { id: '4', on: true, bri: 100, xy: null, ct: null },
      { id: '99', on: true, bri: 100, xy: null, ct: null },
    ],
  }

  it('describes each light to Claude, applies colours by kind, and skips the unreachable', async () => {
    const s = setup()
    const f = s.make({ json: () => reply })
    const out = await s.action('hue.mood').run({ description: 'cozy' }, f.ctx)
    expect(out).toEqual({
      ok: true,
      result: 'Cozy and warm.',
      lights_changed: 3,
      skipped_unreachable: 2,
    })
    const [asked] = f.asked
    expect(asked).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' })
    expect(asked?.system).toContain(
      '- id 1: "Desk lamp" in Den; color; reachable; currently on bri 254',
    )
    expect(asked?.system).toContain(
      '- id 4: "Porch bulb" in Studio; dimmable; UNREACHABLE (do not use); currently off',
    )
    expect(asked?.system).toContain('gradient strip (single color only)')
    const puts = s.bridge.calls.filter((c) => c.method === 'PUT')
    expect(puts).toEqual([
      {
        method: 'PUT',
        path: '/lights/1/state',
        body: { transitiontime: 4, on: true, bri: 254, xy: [0.58, 0.4] },
      },
      // An ambiance light gets white, not colour.
      {
        method: 'PUT',
        path: '/lights/3/state',
        body: { transitiontime: 4, on: true, bri: 120, ct: 500 },
      },
      {
        method: 'PUT',
        path: '/lights/2/state',
        body: { transitiontime: 4, on: true, bri: 80, ct: 400 },
      },
    ])
  })

  it('says when no light changed', async () => {
    const s = setup()
    const out = await s
      .action('hue.mood')
      .run({ description: 'x' }, s.make({ json: () => ({ summary: 'Hm.', lights: [] }) }).ctx)
    expect(out).toMatchObject({ ok: false, error: 'No reachable lights were changed' })
  })

  it('makes no AI call in shadow mode', async () => {
    const s = setup()
    const f = s.make({ mode: 'shadow', json: () => reply })
    await expect(s.action('hue.mood').run({ description: 'x' }, f.ctx)).rejects.toMatchObject({
      code: 'read_only',
    })
    expect(f.asked).toEqual([])
  })
})

describe('the poll, on-for times and the alert', () => {
  it('keeps when each room turned on, and asks about a room on too long', async () => {
    const s = setup()
    const f0 = await s.poll()
    expect(f0.raised).toEqual([])
    const later = new Date(T0.getTime() + (3 * 60 + 5) * 60_000)
    const f1 = await s.poll(s.make({ now: later }))
    // Rooms only: the zone is on too, but v0.1 never asks about zones.
    expect(f1.raised).toEqual([
      {
        alert: 'hue.onTooLong',
        key: '1',
        status: 'sent',
        message: {
          text: '💡 **Den** has been on for 3h 5m. Turn it off?',
          buttons: [
            [
              { text: 'Turn off', id: 'off' },
              { text: 'Snooze 1h', id: 'snooze' },
            ],
            [{ text: 'Keep on until I turn it off', id: 'keep' }],
          ],
        },
      },
      expect.objectContaining({
        key: '2',
        message: expect.objectContaining({
          text: '💡 **Studio** has been on for 3h 5m. Turn it off?',
        }) as unknown,
      }),
    ])
    const dash = dashboardContract.output.parse(await s.action('hue.dashboard').run({}, f1.ctx))
    expect(dash.rooms.find((r) => r.name === 'Den')?.onSince).toBe(T0.toISOString())
  })

  it('ends the alert when the room is seen off, and starts its timer afresh', async () => {
    const s = setup()
    await s.poll()
    s.bridge.light('1').state.on = false
    const later = new Date(T0.getTime() + 60_000)
    const f = await s.poll(s.make({ now: later }))
    s.bridge.light('1').state.on = true
    await s.poll(s.make({ now: new Date(T0.getTime() + 120_000) }))
    const dash = dashboardContract.output.parse(
      await s
        .action('hue.dashboard')
        .run({}, s.make({ now: new Date(T0.getTime() + 120_000) }).ctx),
    )
    expect(dash.rooms.find((r) => r.name === 'Den')?.onSince).toBe(
      new Date(T0.getTime() + 120_000).toISOString(),
    )
    expect(f.raised).toEqual([])
  })

  it('asks nothing when the owner set hours to 0, and uses their snooze length', async () => {
    const s = setup()
    await s.poll()
    const later = new Date(T0.getTime() + 24 * 3_600_000)
    expect(
      (await s.poll(s.make({ now: later, alertOptions: { 'hue.onTooLong': { hours: 0 } } })))
        .raised,
    ).toEqual([])
    const f = await s.poll(
      s.make({ now: later, alertOptions: { 'hue.onTooLong': { snoozeMinutes: 90 } } }),
    )
    expect(f.raised[0]?.message.buttons?.[0]?.[1]?.text).toBe('Snooze 90 min')
  })

  it('answers the alert’s buttons as v0.1 did', async () => {
    const s = setup()
    await s.poll()
    const ctx = s.make().ctx
    expect(await s.alert.onButton({ key: '1', button: 'keep' }, ctx)).toEqual({
      text: "💡 Keeping Den on. I won't ask again until it's been turned off.",
      mute: true,
    })
    expect(await s.alert.onButton({ key: '1', button: 'snooze' }, ctx)).toEqual({
      text: "⏰ Keeping Den on. I'll ask again in 1h if it's still on.",
      snoozeMinutes: 60,
    })
    expect(await s.alert.onButton({ key: '1', button: 'off' }, ctx)).toEqual({
      text: '✅ Den turned off.',
      resolve: true,
    })
    expect(s.bridge.calls.at(-1)).toEqual({
      method: 'PUT',
      path: '/groups/1/action',
      body: { on: false },
    })
    await expect(s.alert.onButton({ key: '77', button: 'off' }, ctx)).rejects.toMatchObject({
      message: "Couldn't turn off Room 77: resource, /groups/77, not available",
    })
  })

  it('shadow mode: mirrors v0.1’s on-since file, idempotently, and never alerts', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'wb-hue-'))
    await mkdir(join(tmp, 'data', 'hub'), { recursive: true })
    const file = {
      groups: {
        '1': { name: 'Den', since: '2026-03-01T06:00:00.000Z', alerted: true, msgId: 12 },
        '2': { name: 'Studio', since: 'not a date' },
      },
      lights: { '1': { name: 'Desk lamp', since: '2026-03-01T06:00:00.000Z' } },
      updated: '2026-03-01T11:58:00.000Z',
    }
    await writeFile(join(tmp, 'data', 'hub', 'hue-onsince.json'), `\uFEFF${JSON.stringify(file)}`)
    const s = setup({ mode: 'shadow', legacyRoot: tmp })
    const f = await s.poll()
    await s.poll()
    const dash = dashboardContract.output.parse(await s.action('hue.dashboard').run({}, f.ctx))
    expect(dash.mode).toBe('shadow')
    expect(dash.rooms.map((r) => [r.name, r.onSince])).toEqual([
      ['Den', '2026-03-01T06:00:00.000Z'],
      ['Studio', null],
      ['Reading corner', null],
    ])
    expect(f.raised).toEqual([])
    expect(f.emitted.filter((e) => e.topic === 'hue.updated')).toHaveLength(1)
  })

  it('shadow mode: logs v0.1’s every-2-minute rewrite only when its times change', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'wb-hue-'))
    await mkdir(join(tmp, 'data', 'hub'), { recursive: true })
    const path = join(tmp, 'data', 'hub', 'hue-onsince.json')
    const write = (updated: string, since: string) =>
      writeFile(
        path,
        JSON.stringify({ groups: { '1': { name: 'Den', since } }, lights: {}, updated }),
      )
    const lines: string[] = []
    const log = {
      debug: () => undefined,
      info: (_o: object, msg?: string) => lines.push(msg ?? ''),
      warn: () => undefined,
      error: () => undefined,
    }
    const s = setup({ mode: 'shadow', legacyRoot: tmp, log })
    await write('2026-03-01T11:58:00.000Z', '2026-03-01T06:00:00.000Z')
    await s.poll()
    await write('2026-03-01T12:00:00.000Z', '2026-03-01T06:00:00.000Z')
    await s.poll()
    await write('2026-03-01T12:02:00.000Z', '2026-03-01T11:59:00.000Z')
    await s.poll()
    expect(lines.filter((l) => l.startsWith('imported'))).toHaveLength(2)
  })
})

describe('hue.dashboard', () => {
  it('shows each room’s lights, colours and scenes, counting rooms only', async () => {
    const s = setup()
    const dash = dashboardContract.output.parse(
      await s.action('hue.dashboard').run({}, s.make().ctx),
    )
    expect(dash).toMatchObject({ lightsOn: 2, lightsTotal: 5, mode: 'write', error: null })
    const den = dash.rooms[0]
    expect(den).toMatchObject({
      id: '1',
      name: 'Den',
      anyOn: true,
      allOn: false,
      bri: 254,
      lightsOn: 1,
      lightsTotal: 2,
    })
    expect(den?.colors).toEqual([stateHex({ colormode: 'xy', xy: [0.6915, 0.3083] })])
    expect(den?.lights.map((l) => [l.name, l.kind, l.color === null])).toEqual([
      ['Desk lamp', 'color', false],
      ['Shelf strip', 'ambiance', true],
    ])
    expect(den?.scenes).toEqual([{ id: 's1', name: 'Relax', swatches: [stateHex({ ct: 400 })] }])
    expect(dash.rooms.map((r) => r.name)).toEqual(['Den', 'Studio', 'Reading corner'])
  })

  it('keeps the last state, marked with the reason, while the bridge is away', async () => {
    const s = setup()
    await s.poll()
    s.bridge.down = true
    const f = await s.poll(s.make({ now: new Date(T0.getTime() + 20_000) }))
    const last = f.emitted.at(-1)?.payload as { error: string; rooms: unknown[] }
    expect(last.error).toBe("The Hue bridge didn't answer.")
    expect(last.rooms).toHaveLength(3)
  })

  it('sends hue.updated only when something changed', async () => {
    const s = setup()
    const f = s.make()
    await s.poll(f)
    await s.poll(f)
    expect(f.emitted).toHaveLength(1)
    s.bridge.light('3').state.on = false
    await s.poll(f)
    expect(f.emitted).toHaveLength(2)
  })
})

describe('hue.apply', () => {
  it('changes a room or a light from the widget, turning it on for a colour', async () => {
    const s = setup()
    const run = (input: object) => s.action('hue.apply').run(input, s.make().ctx)
    await run({ kind: 'light', id: '2', hue: 8000, sat: 140 })
    await run({ kind: 'room', id: '2', scene: 's2' })
    await run({ kind: 'room', id: '0', on: false })
    expect(s.bridge.calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
      ['/lights/2/state', { hue: 8000, sat: 140, on: true }],
      ['/groups/2/action', { scene: 's2' }],
      ['/groups/0/action', { on: false }],
    ])
    await expect(run({ kind: 'light', id: '1', scene: 's1' })).rejects.toMatchObject({
      code: 'not_a_room',
    })
  })
})

describe('/hue', () => {
  it('offers on, off and scenes as buttons, within Telegram’s 64 bytes', async () => {
    const s = setup()
    s.bridge.state.scenes.long = { name: 'é'.repeat(40), type: 'GroupScene', group: '1' }
    const reply = await s.command.run('', s.make().ctx)
    expect(reply.text).toBe('Usage: /hue on | off | <scene name>')
    expect(reply.buttons?.[0]).toEqual([
      { text: 'On', command: '/hue on' },
      { text: 'Off', command: '/hue off' },
    ])
    expect(reply.buttons?.slice(1).map((r) => r[0]?.text)).toEqual([
      'Relax',
      'Bright',
      'Wake up',
      'é'.repeat(40),
    ])
    for (const row of reply.buttons ?? []) {
      for (const b of row)
        expect(new TextEncoder().encode(`wb:${b.command}`).length).toBeLessThanOrEqual(64)
    }
  })

  it('turns every light on or off, or applies a scene by name', async () => {
    const s = setup()
    expect((await s.command.run('OFF', s.make().ctx)).text).toBe('💡 Lights off')
    expect((await s.command.run('bright', s.make().ctx)).text).toBe('💡 Scene "Bright" activated')
    expect((await s.command.run('rel', s.make().ctx)).text).toBe('💡 Scene "Relax" activated')
    expect((await s.command.run('disco', s.make().ctx)).text).toBe('No scene matching "disco"')
    expect(s.bridge.calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
      ['/groups/0/action', { on: false }],
      ['/groups/2/action', { scene: 's2' }],
      ['/groups/1/action', { scene: 's1' }],
    ])
  })
})

describe('colours (v0.1’s widget maths)', () => {
  const round = (rgb: readonly number[]) => rgb.map((v) => Math.round(v))

  it('turns xy, white temperature and hue/saturation into RGB', () => {
    expect(round(xyRgb(0.6915, 0.3083))).toEqual([255, 39, 0])
    expect(round(xyRgb(0.17, 0.7))).toEqual([0, 255, 65])
    expect(round(ctRgb(153))).toEqual([255, 255, 251])
    expect(round(ctRgb(500))).toEqual([255, 137, 14])
    expect(round(hsRgb(0, 254))).toEqual([255, 0, 0])
    expect(round(hsRgb(43690, 254))).toEqual([0, 0, 255])
  })

  it('picks the colour by the light’s colour mode, warm white when it has none', () => {
    expect(stateHex({ colormode: 'xy', xy: [0.6915, 0.3083], ct: 153 })).toBe('#ff2700')
    expect(stateHex({ colormode: 'hs', hue: 0, sat: 0 })).toBe('#ffffff')
    expect(stateHex({})).toBe('#ffd6a0')
  })
})
