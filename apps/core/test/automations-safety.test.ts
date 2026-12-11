// Automation safety (#158): the loop guard, the rate limits, the dry run and the run log, against
// a synthetic portal, a fake clock and lat 0 lon 0. Each test is one of the issue's "Done when"
// items; every name and value is invented.
import {
  defineAction,
  defineEvent,
  defineManifest,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { testApp, type TestApp } from './helpers.ts'

const pinged = defineEvent({
  topic: 'zorbulon.pinged',
  description: 'The synthetic ping went out.',
  payload: z.object({ n: z.number() }),
  retain: false,
})
const ponged = defineEvent({
  topic: 'zorbulon.ponged',
  description: 'The synthetic pong came back.',
  payload: z.object({ n: z.number() }),
  retain: false,
})
const level = defineEvent({
  topic: 'zorbulon.level',
  description: 'The synthetic level now.',
  payload: z.object({ level: z.number() }),
})
const rang = defineEvent({
  topic: 'zorbulon.rang',
  description: 'A synthetic bell rang.',
  payload: z.object({ bell: EventId }),
  retain: false,
})

const ping = defineAction({
  name: 'zorbulon.ping',
  description: 'Sends a synthetic ping.',
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
  mutates: false,
})
const pong = defineAction({
  name: 'zorbulon.pong',
  description: 'Sends a synthetic pong.',
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
  mutates: false,
})
const glow = defineAction({
  name: 'zorbulon.glow',
  description: 'Sets a synthetic lamp.',
  input: z.object({ lamp: z.string(), note: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
  mutates: false,
})
const lamps = defineAction({
  name: 'zorbulon.lamps',
  description: 'The synthetic lamps.',
  input: z.object({}),
  output: z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) }),
  mutates: false,
})

/** Every call an action got, by action. */
const called: { action: string; input: unknown }[] = []

const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
  }),
  events: [pinged, ponged, level, rang],
  actions: [
    implement(ping, (_input, ctx) => {
      called.push({ action: 'ping', input: {} })
      ctx.emit(pinged, { n: 1 })
      return { ok: true }
    }),
    implement(pong, (_input, ctx) => {
      called.push({ action: 'pong', input: {} })
      ctx.emit(ponged, { n: 1 })
      return { ok: true }
    }),
    implement(glow, (input) => {
      called.push({ action: 'glow', input })
      return { ok: true }
    }),
    implement(lamps, () => ({ choices: [] })),
  ],
})

let clock = new Date('2026-03-20T07:00:00.000Z')
const now = () => clock
const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms)
}

async function app(log?: pino.Logger): Promise<TestApp> {
  called.length = 0
  clock = new Date('2026-03-20T07:00:00.000Z')
  const t = await testApp({
    plugins: [zorbulon],
    now,
    automations: true,
    ...(log === undefined ? {} : { log }),
  })
  // A synthetic chat, so alerts go to the fake Telegram.
  await t.telegramStore.update({ mode: 'on', chatId: 4242 })
  return t
}

/** Until no event waits and no run goes, through every hop of a chain. */
const settle = async (t: TestApp) => {
  for (let i = 0; i < 20; i++) {
    await t.delivery?.idle()
    await t.automations?.idle()
  }
}

const create = (t: TestApp, body: unknown) =>
  t.call('POST', '/v1/automations', { token: t.admin, body })

const json = async <T>(res: Response | Promise<Response>): Promise<T> =>
  (await (await res).json()) as T

interface Run {
  outcome: string
  trigger: string
  topic: string | null
  depth: number
  actions: { name: string; outcome: string }[]
}
const runsOf = async (t: TestApp, id: string) =>
  (await json<{ runs: Run[] }>(t.call('GET', `/v1/automations/${id}/runs`, { token: t.admin })))
    .runs

describe('the loop guard (#158)', () => {
  it('stops two automations that trigger each other the second time one is in the chain, and the third stop in an hour switches it off with one alert', async () => {
    const t = await app()
    const limits = { cooldownSeconds: 0, maxRunsPerHour: 120 }
    const a = await create(t, {
      slug: 'pingToPong',
      title: 'Ping to pong',
      on: true,
      spec: {
        trigger: { event: 'zorbulon.pinged' },
        actions: [{ call: 'zorbulon.pong' }],
        ...limits,
      },
    })
    expect(a.status).toBe(201)
    // Saved, with a warning: it calls its own trigger's portal.
    expect(((await a.json()) as { warnings: string[] }).warnings).toEqual([
      expect.stringMatching(/^actions\.0\.call: .*may trigger itself$/) as unknown,
    ])
    await create(t, {
      slug: 'pongToPing',
      title: 'Pong to ping',
      on: true,
      spec: {
        trigger: { event: 'zorbulon.ponged' },
        actions: [{ call: 'zorbulon.ping' }],
        ...limits,
      },
    })

    for (let i = 1; i <= 3; i++) {
      t.bus.publish('zorbulon.pinged', { n: i }, { retain: false })
      await settle(t)
      // Each chain: pingToPong ran, pongToPing ran, then pingToPong came round again: stopped.
      expect(called.map((c) => c.action)).toHaveLength(2 * i)
      later(5 * 60_000)
    }
    const runs = await runsOf(t, 'core.pingToPong')
    expect(runs.map((r) => r.outcome)).toEqual(['loop', 'done', 'loop', 'done', 'loop', 'done'])
    expect(runs[0]).toMatchObject({
      trigger: 'event',
      topic: 'zorbulon.pinged',
      depth: 3,
      actions: [],
    })
    expect(runs[1]).toMatchObject({ depth: 1, actions: [{ name: 'zorbulon.pong', outcome: 'ok' }] })

    // Off on its row, so a restart keeps it off, and the owner was told once.
    const view = await json<{ on: boolean }>(
      t.call('GET', '/v1/automations/core.pingToPong', { token: t.admin }),
    )
    expect(view.on).toBe(false)
    expect(t.fakeTelegram.sent.map((m) => m.text)).toEqual([
      expect.stringContaining('"Ping to pong" kept triggering itself') as unknown,
    ])

    // Off: a new chain no longer runs it.
    t.bus.publish('zorbulon.pinged', { n: 4 }, { retain: false })
    await settle(t)
    expect(called).toHaveLength(6)
    expect(await runsOf(t, 'core.pingToPong')).toHaveLength(6)
    expect(t.fakeTelegram.sent).toHaveLength(1)
  })
})

describe('the rate limits (#158)', () => {
  it('skip and count a trigger inside the cooldown or over the hourly limit, and a hand edit cannot lift them', async () => {
    const t = await app()
    const res = await create(t, {
      slug: 'levelGlow',
      title: 'Level glow',
      on: true,
      spec: {
        trigger: { event: 'zorbulon.level' },
        actions: [{ call: 'zorbulon.glow', input: { lamp: 'hall' } }],
        cooldownSeconds: 60,
        maxRunsPerHour: 2,
      },
    })
    expect(res.status).toBe(201)
    const step = async (ms: number) => {
      later(ms)
      t.bus.publish('zorbulon.level', { level: 1 }, { retain: true })
      await settle(t)
      return called.length
    }
    expect(await step(0)).toBe(1)
    expect(await step(10_000)).toBe(1) // inside the cooldown
    expect(await step(61_000)).toBe(2)
    expect(await step(70_000)).toBe(2) // a third run in the hour
    await t.automations?.flushSkips()
    const view = await json<{ skips: Record<string, number>; lastSkipReason: string }>(
      t.call('GET', '/v1/automations/core.levelGlow', { token: t.admin }),
    )
    expect(view.skips).toMatchObject({ cooldown: 1, hourly: 1 })
    expect(view.lastSkipReason).toBe('hourly')
    expect((await runsOf(t, 'core.levelGlow')).map((r) => r.outcome)).toEqual(['done', 'done'])

    // A row edited by hand to lift the limits is pulled back into range when it loads.
    const row = t.db.sqlite.prepare("SELECT spec FROM automations WHERE key = 'core.levelGlow'")
    const spec = JSON.parse((row.get() as { spec: string }).spec) as Record<string, unknown>
    t.db.sqlite
      .prepare("UPDATE automations SET spec = ? WHERE key = 'core.levelGlow'")
      .run(JSON.stringify({ ...spec, cooldownSeconds: -5, maxRunsPerHour: 100_000 }))
    const edited = await json<{ spec: { cooldownSeconds: number; maxRunsPerHour: number } }>(
      t.call('GET', '/v1/automations/core.levelGlow', { token: t.admin }),
    )
    expect(edited.spec).toMatchObject({ cooldownSeconds: 0, maxRunsPerHour: 120 })
  })

  it('start over for an automation made again under a removed one’s id', async () => {
    const t = await app()
    const body = {
      slug: 'bellGlow',
      title: 'Bell glow',
      on: true,
      spec: {
        trigger: { event: 'zorbulon.rang' },
        actions: [{ call: 'zorbulon.glow', input: { lamp: 'hall' } }],
        cooldownSeconds: 300,
      },
    }
    const ring = async () => {
      t.bus.publish('zorbulon.rang', { bell: 'b1' }, { retain: false })
      await settle(t)
    }
    expect((await create(t, body)).status).toBe(201)
    await ring()
    later(10_000)
    await ring() // inside the cooldown: a skip
    expect(called).toHaveLength(1)
    const gone = await t.call('DELETE', '/v1/automations/core.bellGlow', { token: t.admin })
    expect(gone.status).toBe(200)

    later(20_000)
    expect((await create(t, body)).status).toBe(201)
    await ring()
    expect(called).toHaveLength(2)
    await t.automations?.flushSkips()
    const view = await json<{ skips: Record<string, number>; lastSkipReason: string | null }>(
      t.call('GET', '/v1/automations/core.bellGlow', { token: t.admin }),
    )
    expect(Object.values(view.skips).every((n) => n === 0)).toBe(true)
    expect(view.lastSkipReason).toBeNull()
  })
})

describe('the dry run (#158)', () => {
  it('explains a would-fire case and two wouldn’t-fire cases (a condition false; no location set) without calling an action', async () => {
    const t = await app()
    const spec = {
      trigger: { event: 'zorbulon.level' },
      conditions: [{ payload: 'level', op: 'gt', value: 5 }],
      actions: [{ call: 'zorbulon.glow', input: { lamp: { param: 'lamp' } } }],
      params: { lamp: { type: 'choice', label: 'Lamp', from: 'zorbulon.lamps' } },
    }
    // An unsaved spec's, as the admin's screens ask it (the engine's; no route takes one).
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    const draft = (payload: unknown) =>
      engine.dryRun({ ask: true, spec, params: { lamp: 'hall' }, payload })
    // A saved automation's, through its route.
    const dry = (body: unknown, path: string) =>
      json<{
        verdict: { fires: boolean; reason?: string; warnings: string[] }
        conditions: { holds: boolean; value?: unknown }[]
        actions: { input: unknown; fits: boolean; loaded: boolean; automatable: boolean }[]
        trigger: {
          payload?: { from: string; matches: boolean }
          next?: string | null
          sun: unknown
        }
      }>(t.call('POST', path, { token: t.admin, body }))

    const fires = await draft({ level: 8 })
    expect(fires.verdict).toEqual({ fires: true, warnings: [expect.any(String) as unknown] })
    expect(fires.trigger.payload).toMatchObject({ from: 'sample', matches: true })
    expect(fires.conditions).toEqual([{ at: 'conditions.0', holds: true, value: 8 }])
    expect(fires.actions).toEqual([
      expect.objectContaining({
        call: 'zorbulon.glow',
        input: { lamp: 'hall' },
        fits: true,
        loaded: true,
        automatable: true,
      }) as unknown,
    ])

    const low = await draft({ level: 3 })
    expect(low.verdict).toMatchObject({ fires: false, reason: 'condition 1 is false' })
    expect(low.conditions[0]).toMatchObject({ holds: false, value: 3 })

    const saved = await create(t, {
      slug: 'duskGlow',
      title: 'Dusk glow',
      spec: {
        trigger: { sun: 'sunset' },
        actions: [{ call: 'zorbulon.glow', input: { lamp: 'hall' } }],
      },
    })
    expect(saved.status).toBe(201)
    const dark = await dry({}, '/v1/automations/core.duskGlow/dry-run')
    expect(dark.verdict).toMatchObject({ fires: false, reason: 'no location set' })
    expect(dark.trigger).toMatchObject({ next: null, sun: 'no location set' })
    await t.profile.update({ location: { lat: 0, lon: 0 } })
    const lit = await dry({}, '/v1/automations/core.duskGlow/dry-run')
    expect(lit.verdict.fires).toBe(true)
    expect(lit.trigger.next).toMatch(/^2026-03-20T18:/)
    expect(lit.trigger.sun).toMatchObject({
      sunset: expect.stringMatching(/^2026-03-20T18:/) as unknown,
    })

    // Nothing ran, was sent or stored, and only an admin gets in.
    await settle(t)
    expect(called).toEqual([])
    expect(t.fakeTelegram.sent).toEqual([])
    expect(t.fakeAi.requests).toEqual([])
    expect(t.db.sqlite.prepare('SELECT count(*) AS n FROM automation_runs').get()).toEqual({ n: 0 })
    const widget = (await t.tokens.create('widget', ['plugin:zorbulon'])).token
    for (const [method, path] of [
      ['POST', '/v1/automations/core.duskGlow/dry-run'],
      ['GET', '/v1/automations/core.duskGlow/runs'],
    ] as const) {
      const body = method === 'POST' ? { body: { spec } } : {}
      expect((await t.call(method, path, { token: widget, ...body })).status).toBe(403)
    }
  })
})

describe('the run log and the logs (#158)', () => {
  it('hold no payload, input, param value or alert text: a synthetic marker in each is in neither', async () => {
    const lines: string[] = []
    const log = pino({ level: 'debug' }, { write: (line: string) => lines.push(line) })
    const t = await app(log)
    const mark = {
      payload: 'zqPayloadMarker1',
      input: 'zqInputMarker2',
      param: 'zqParamMarker3',
      alert: 'zqAlertMarker4',
    }
    const res = await create(t, {
      slug: 'markGlow',
      title: 'Mark glow',
      on: true,
      params: { lamp: mark.param },
      spec: {
        trigger: { event: 'zorbulon.rang' },
        actions: [
          { call: 'zorbulon.glow', input: { lamp: { param: 'lamp' }, note: mark.input } },
          { alert: { text: `Rang: ${mark.alert}` } },
        ],
        params: { lamp: { type: 'choice', label: 'Lamp', from: 'zorbulon.lamps' } },
      },
    })
    expect(res.status).toBe(201)
    t.bus.publish('zorbulon.rang', { bell: mark.payload }, { retain: false })
    await settle(t)
    // A second ring inside the cooldown: a skip, counted and logged at debug.
    t.bus.publish('zorbulon.rang', { bell: mark.payload }, { retain: false })
    await settle(t)
    await t.automations?.flushSkips()
    // A dry run shows the values to the admin, and keeps none.
    const dry = await t.call('POST', '/v1/automations/core.markGlow/dry-run', {
      token: t.admin,
      body: { payload: { bell: mark.payload } },
    })
    expect(JSON.stringify(await dry.json())).toContain(mark.payload)

    // The markers really went where they were put: into the call and the alert.
    expect(called).toEqual([{ action: 'glow', input: { lamp: mark.param, note: mark.input } }])
    expect(t.fakeTelegram.sent.map((m) => m.text)).toEqual([
      expect.stringContaining(mark.alert) as unknown,
    ])
    expect(lines.some((l) => l.includes('"automation ran"'))).toBe(true)
    expect(lines.some((l) => l.includes('"automation trigger skipped"'))).toBe(true)

    const rows = (table: string) =>
      t.db.sqlite.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]
    const runs = rows('automation_runs')
    expect(runs).toHaveLength(1)
    const [automation] = rows('automations')
    expect(automation).toMatchObject({ skips_cooldown: 1, last_skip_reason: 'cooldown' })
    // The owner's own spec and params hold what the owner wrote; nothing else does.
    const meta = Object.entries(automation ?? {}).filter(([k]) => k !== 'spec' && k !== 'params')
    for (const marker of Object.values(mark)) {
      for (const line of lines) expect(line).not.toContain(marker)
      expect(JSON.stringify(runs)).not.toContain(marker)
      expect(JSON.stringify(meta)).not.toContain(marker)
      expect(JSON.stringify(rows('call_audit'))).not.toContain(marker)
    }
    expect(JSON.stringify(automation)).not.toContain(mark.payload)
  })
})
