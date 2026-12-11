import { ActionError, type ActionImpl } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { ctRgb, hsRgb, stateHex, xyRgb } from '../colour.ts'
import {
  dashboard as dashboardContract,
  set as setContract,
  status as statusContract,
} from '../contract.ts'
import { huePlugin } from '../server/index.ts'
import { clampToGamut, GAMUTS, miredsFor, xyFor } from '../server/paint.ts'
import { onSince } from '../server/schema.ts'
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
      { name: 'Desk lamp', room: 'Den', on: true, bri_pct: 100, reachable: true, kind: 'color' },
      {
        name: 'Shelf strip',
        room: 'Den',
        on: false,
        bri_pct: 39,
        reachable: true,
        kind: 'ambiance',
      },
      {
        name: 'Floor light',
        room: 'Studio',
        on: true,
        bri_pct: 50,
        reachable: true,
        kind: 'ambiance',
      },
      {
        name: 'Porch bulb',
        room: 'Studio',
        on: false,
        bri_pct: 20,
        reachable: false,
        kind: 'dimmable',
      },
      {
        name: 'Signe gradient',
        room: 'Studio',
        on: false,
        bri_pct: 4,
        reachable: true,
        kind: 'color',
      },
    ])
    expect(out.scenes).toEqual(['Relax (Den)', 'Bright (Studio)', 'Relax (Studio)', 'Wake up'])
  })

  it('says the bridge isn’t set up, or didn’t answer, without ever showing its key', async () => {
    const { action, make, bridge } = setup()
    await expect(
      action('hue.status').run({}, make({ secrets: new Map() }).ctx),
    ).rejects.toMatchObject({
      code: 'not_set_up',
    })
    bridge.down = true
    const err = (await action('hue.status')
      .run({}, make().ctx)
      .catch((e: unknown) => e)) as ActionError
    expect(err).toBeInstanceOf(ActionError)
    expect(err.code).toBe('bridge_unreachable')
    expect(err.message).not.toContain(KEY)
  })

  it('reports needs setup without a bridge, and failing while the last poll failed (#206)', async () => {
    const { plugin, make, poll, bridge } = setup()
    const status = plugin.status
    // It throws the same NotSetUpError its tools do; core reads that as needs setup.
    await expect(
      Promise.resolve().then(() => status?.(make({ secrets: new Map() }).ctx)),
    ).rejects.toMatchObject({
      code: 'not_set_up',
      step: expect.stringContaining('cli secrets set hue.bridge') as unknown,
    })
    expect(await status?.(make().ctx)).toEqual({ state: 'ready' })
    bridge.down = true
    await poll()
    expect(await status?.(make().ctx)).toEqual({
      state: 'failing',
      cause: "The Hue bridge isn't answering.",
    })
    bridge.down = false
    await poll()
    expect(await status?.(make().ctx)).toEqual({ state: 'ready' })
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
    // Part of a name finds the room's own scene, never another room's of that name.
    await run({ target: 'studio', scene: 'rel' }, s)
    expect(s.bridge.calls.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({ scene: 's3' })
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

  it('counts only the lights the bridge took, and says how many it refused', async () => {
    const bridge = fakeBridge()
    bridge.refuse.add('/lights/3/state')
    const s = setup({ bridge })
    const out = await s
      .action('hue.mood')
      .run({ description: 'cozy' }, s.make({ json: () => reply }).ctx)
    expect(out).toEqual({
      ok: true,
      result: 'Cozy and warm.',
      lights_changed: 2,
      skipped_unreachable: 2,
      error: 'The bridge refused 1 light',
    })
  })

  it('says when no light changed', async () => {
    const s = setup()
    const out = await s
      .action('hue.mood')
      .run({ description: 'x' }, s.make({ json: () => ({ summary: 'Hm.', lights: [] }) }).ctx)
    expect(out).toMatchObject({ ok: false, error: 'No reachable lights were changed' })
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

  it("stores each group's type, and fills a row's missing type on the next poll (#584)", async () => {
    const s = setup()
    await s.poll()
    const types = async () =>
      (await s.db.select().from(onSince).orderBy(onSince.room)).map((r) => [r.room, r.type])
    expect(await types()).toEqual([
      ['1', 'Room'],
      ['2', 'Room'],
      ['3', 'Zone'],
    ])
    // A row from before the migration: no type, so the daily line leaves it out until a poll.
    await s.db.update(onSince).set({ type: null }).where(eq(onSince.room, '2'))
    const day = T0.toISOString().slice(0, 10)
    const f = s.make({ owner: { timeZone: 'UTC' } })
    expect(await s.plugin.knows?.dailyLine(day, f.ctx)).toBe('Lights on in Den.')
    await s.poll(s.make({ now: new Date(T0.getTime() + 60_000) }))
    expect((await types())[1]).toEqual(['2', 'Room'])
    expect(await s.plugin.knows?.dailyLine(day, f.ctx)).toBe('Lights on in Den and Studio.')
  })

  it('ends the alert when the room is seen off, and starts its timer afresh', async () => {
    const s = setup()
    const switched = (f: { emitted: { topic: string; payload: unknown }[] }) =>
      f.emitted.filter((e) => e.topic === 'hue.roomSwitched').map((e) => e.payload)
    const at = T0.toISOString()
    expect(switched(await s.poll())).toEqual([
      { roomId: '1', type: 'Room', on: true, at },
      { roomId: '2', type: 'Room', on: true, at },
      { roomId: '3', type: 'Zone', on: true, at },
    ])
    s.bridge.light('1').state.on = false
    const later = new Date(T0.getTime() + 60_000)
    const f = await s.poll(s.make({ now: later }))
    expect(switched(f)).toEqual([{ roomId: '1', type: 'Room', on: false, at: later.toISOString() }])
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

  it('says the room went off once when the alert’s Turn off turns it off', async () => {
    const s = setup()
    await s.poll()
    const later = new Date(T0.getTime() + 60_000)
    const pressed = s.make({ now: later })
    await s.alert.onButton({ key: '1', button: 'off' }, pressed.ctx)
    const next = await s.poll(s.make({ now: new Date(T0.getTime() + 120_000) }))
    const den = [...pressed.emitted, ...next.emitted].filter(
      (e) => e.topic === 'hue.roomSwitched' && (e.payload as { roomId: string }).roomId === '1',
    )
    expect(den.map((e) => e.payload)).toEqual([
      { roomId: '1', type: 'Room', on: false, at: later.toISOString() },
    ])
  })
})

describe('hue.dashboard', () => {
  it('shows each room’s lights, colours and scenes, counting rooms only', async () => {
    const s = setup()
    const dash = dashboardContract.output.parse(
      await s.action('hue.dashboard').run({}, s.make().ctx),
    )
    expect(dash).toMatchObject({ lightsOn: 2, lightsTotal: 5, error: null })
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

  it('sends hue.updated when something changed, and again after a minute without a change', async () => {
    const s = setup()
    const f = s.make()
    const updates = () => f.emitted.filter((e) => e.topic === 'hue.updated')
    await s.poll(f)
    await s.poll(f)
    expect(updates()).toHaveLength(1)
    s.bridge.light('3').state.on = false
    await s.poll(f)
    expect(updates()).toHaveLength(2)
    const g = s.make({ now: new Date(T0.getTime() + 60_000) })
    await s.poll(g)
    expect(g.emitted.filter((e) => e.topic === 'hue.updated')).toHaveLength(1)
  })
})

describe('hue.lightFor and hue.rooms (#160)', () => {
  const minutesOn = (n: number) => ({ now: new Date(T0.getTime() + n * 60_000) })

  it('holds an off room on across a restart, extends it, then the poll turns it off', async () => {
    const s = setup()
    // Room 1's lamp is someone's: nothing changes and nothing is held.
    const busy = await s.action('hue.lightFor').run({ roomId: '1', minutes: 5 }, s.make().ctx)
    expect(busy).toEqual({ changed: false, extended: false, until: null })
    s.bridge.light('1').state.on = false
    const lamp = () => s.bridge.light('1').state
    const first = await s
      .action('hue.lightFor')
      .run({ roomId: '1', minutes: 5, brightness: 50 }, s.make().ctx)
    expect(first).toMatchObject({ changed: true, until: '2026-03-01T12:05:00.000Z' })
    expect([lamp().on, lamp().bri, s.bridge.light('2').state.on]).toEqual([true, 127, true])
    const again = await s
      .action('hue.lightFor')
      .run({ roomId: '1', minutes: 10 }, s.make(minutesOn(2)).ctx)
    expect(again).toEqual({ changed: false, extended: true, until: '2026-03-01T12:12:00.000Z' })

    // A restart: a new plugin on the same database keeps the hold.
    const after = setup({ bridge: s.bridge, db: s.db })
    await after.poll(after.make(minutesOn(11)))
    expect(lamp().on).toBe(true)
    await after.poll(after.make(minutesOn(12)))
    expect([lamp().on, s.bridge.light('2').state.on]).toEqual([false, false])
  })

  it('keeps the hold when the read-back fails, and the poll still ends it', async () => {
    const bridge = fakeBridge()
    bridge.light('1').state.on = false
    // The bridge drops off the network right after the turn-on.
    const plugin = huePlugin({
      fetch: bridge.fetch,
      sleep: () => {
        bridge.down = true
        return Promise.resolve()
      },
    })
    const db = testDb(plugin.migrations)
    const make = (n: number) => fakeContext({ secrets: secrets(), db, ...minutesOn(n) })
    const lightFor = plugin.actions.find((a) => a.contract.name === 'hue.lightFor')
    expect(await lightFor?.run({ roomId: '1', minutes: 5 }, make(0).ctx)).toMatchObject({
      changed: true,
    })
    bridge.down = false
    const poll = (n: number) => plugin.jobs.find((j) => j.name === 'hue.poll')?.run(make(n).job)
    await poll(2)
    expect(bridge.light('1').state.on).toBe(true)
    await poll(5)
    expect(bridge.light('1').state.on).toBe(false)
  })

  it('lists rooms and zones as choices', async () => {
    const s = setup()
    expect(await s.action('hue.rooms').run({}, s.make().ctx)).toEqual({
      choices: [
        { id: '1', label: 'Den' },
        { id: '2', label: 'Studio' },
        { id: '3', label: 'Reading corner (zone)' },
      ],
    })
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

  it("never cuts an emoji in half in a scene button's command", async () => {
    const s = setup()
    // "/hue " and 53 letters are 58 bytes: the moon's 4 don't fit, and half of it would.
    s.bridge.state.scenes.moon = { name: `${'x'.repeat(53)}🌙`, type: 'GroupScene', group: '1' }
    const reply = await s.command.run('', s.make().ctx)
    const moon = reply.buttons?.flat().find((b) => b.text.endsWith('🌙'))
    expect(moon?.command).toBe(`/hue ${'x'.repeat(53)}`)
    expect(moon?.command.isWellFormed()).toBe(true)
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

describe('hue.paint, with no AI (#138)', () => {
  const puts = (s: ReturnType<typeof setup>) => s.bridge.calls.filter((c) => c.method === 'PUT')

  it('is Silas’s tool for colours, and hue.mood stays for the widget only', () => {
    const tools = huePlugin()
      .actions.filter((a) => a.contract.tool)
      .map((a) => a.contract.name)
    expect(tools).toContain('hue.paint')
    expect(tools).not.toContain('hue.mood')
  })

  it('turns a colour into xy within the light’s gamut, and kelvin into mireds within its range', () => {
    const light = (control?: object) =>
      ({
        name: 'Lamp',
        state: { on: true },
        ...(control ? { capabilities: { control } } : {}),
      }) as never
    // Pure red lies outside Gamut C, so it lands on its red corner; white stays inside.
    expect(xyFor('#ff0000', light())).toEqual([0.6915, 0.3083])
    expect(xyFor('#ffffff', light())).toEqual([0.3227, 0.329])
    // Green on a light that reports Gamut B, by type and by its corners.
    expect(xyFor('#00ff00', light({ colorgamuttype: 'B' }))).toEqual([0.409, 0.518])
    expect(xyFor('#00ff00', light({ colorgamut: GAMUTS.B }))).toEqual([0.409, 0.518])
    // A point beyond the red–green edge moves to the closest point on it.
    const [x, y] = clampToGamut([0.5, 0.5], GAMUTS.C)
    expect(x).toBeCloseTo(0.477, 3)
    expect(y).toBeCloseTo(0.4694, 3)
    expect(clampToGamut([0.3, 0.3], GAMUTS.C)).toEqual([0.3, 0.3])
    expect(miredsFor(2700, light())).toBe(370)
    expect(miredsFor(2000, light({ ct: { min: 153, max: 454 } }))).toBe(454)
    expect(miredsFor(10_000, light())).toBe(153)
  })

  it('sets a warm, dim room light by light, skips the unreachable, and reads it back', async () => {
    const s = setup()
    const warmDim = { kelvin: 2200, brightness: 20 }
    const out = await s.action('hue.paint').run(
      {
        lights: [
          { light: 'floor', ...warmDim },
          { light: 'Shelf strip', ...warmDim },
          { light: 'Porch bulb', brightness: 20 },
          { light: 'Desk lamp', color: '#FF0000' },
        ],
      },
      s.make().ctx,
    )
    expect(puts(s)).toEqual([
      {
        method: 'PUT',
        path: '/lights/3/state',
        body: { bri: 51, ct: 455, on: true, transitiontime: 4 },
      },
      {
        method: 'PUT',
        path: '/lights/2/state',
        body: { bri: 51, ct: 455, on: true, transitiontime: 4 },
      },
      {
        method: 'PUT',
        path: '/lights/1/state',
        body: { xy: [0.6915, 0.3083], on: true, transitiontime: 4 },
      },
    ])
    expect(out).toEqual({
      ok: true,
      painted: [
        { light: 'Floor light', on: true, bri_pct: 20, kelvin: 2198, verified: true },
        { light: 'Shelf strip', on: true, bri_pct: 20, kelvin: 2198, verified: true },
        {
          light: 'Desk lamp',
          on: true,
          bri_pct: 100,
          color: expect.stringMatching(/^#[0-9a-f]{6}$/) as unknown,
          verified: true,
        },
      ],
      skipped_unreachable: ['Porch bulb'],
    })
  })

  it('refuses a colour a light can’t show, or a light it can’t find, and changes nothing', async () => {
    const s = setup()
    const paint = (light: string, more: object) =>
      s.action('hue.paint').run(
        {
          lights: [
            { light: 'Desk lamp', kelvin: 3000 },
            { light, ...more },
          ],
        },
        s.make().ctx,
      )
    await expect(paint('Floor light', { color: '#0000ff' })).rejects.toMatchObject({
      code: 'cannot_show',
      message: 'Floor light can’t show a colour: it does only whites (give kelvin).'.replace(
        '’',
        "'",
      ),
    })
    await expect(paint('Porch bulb', { kelvin: 2700 })).rejects.toMatchObject({
      code: 'cannot_show',
    })
    await expect(paint('Attic', { on: false })).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    })
    await expect(paint('Desk lamp', { color: '#ffffff', kelvin: 2700 })).rejects.toBeInstanceOf(
      ActionError,
    )
    // Black would light it up white: dark means off.
    await expect(paint('Desk lamp', { color: '#000000' })).rejects.toMatchObject({ code: 'black' })
    expect(puts(s)).toEqual([])
  })
})
