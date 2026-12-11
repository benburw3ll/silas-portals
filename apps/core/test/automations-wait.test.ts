// Automations that wait (ADR-0068 decision 5, #1256): some minutes, or until an event, then carry
// on or stop. Against a synthetic portal and a fake clock; every name and value is invented.
import {
  AutomationSpec,
  defineAction,
  defineEvent,
  defineManifest,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { join } from 'node:path'
import { pino } from 'pino'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AutomationEngine } from '../src/automations/engine.ts'
import { summarize } from '../src/automations/summary.ts'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { DB_FILE } from '../src/paths.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { randomToken, tempHome, testApp, testConfig, type TestApp } from './helpers.ts'

const rang = defineEvent({
  topic: 'zorbulon.rang',
  description: 'Sent when a synthetic bell rings.',
  payload: z.object({ bell: EventId }),
  retain: false,
})
const timerEnded = defineEvent({
  topic: 'zorbulon.timerEnded',
  description: 'Sent when the synthetic timer ends.',
  payload: z.object({ level: z.number() }),
  retain: false,
})
const pinged = defineEvent({
  topic: 'zorbulon.pinged',
  description: 'The synthetic ping went out.',
  payload: z.object({ n: z.number() }),
  retain: false,
})
const glow = defineAction({
  name: 'zorbulon.glow',
  description: 'Sets a synthetic lamp.',
  input: z.object({ lamp: z.string(), note: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
  mutates: false,
})
const ping = defineAction({
  name: 'zorbulon.ping',
  description: 'Sends a synthetic ping.',
  input: z.object({}),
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

let clock = new Date('2026-03-20T07:00:00.000Z')
const now = () => clock
const later = (minutes: number) => {
  clock = new Date(clock.getTime() + minutes * 60_000)
}

/** Each glow and ping, with the fake clock's time when it ran. */
const called: { lamp: string; at: string }[] = []

const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
  }),
  events: [rang, timerEnded, pinged],
  actions: [
    implement(glow, ({ lamp }) => {
      called.push({ lamp, at: clock.toISOString().slice(11, 16) })
      return { ok: true }
    }),
    implement(ping, (_input, ctx) => {
      called.push({ lamp: 'ping', at: clock.toISOString().slice(11, 16) })
      ctx.emit(pinged, { n: 1 })
      return { ok: true }
    }),
    implement(lamps, () => ({ choices: [] })),
  ],
})

async function app(): Promise<TestApp & { engine: AutomationEngine }> {
  called.length = 0
  clock = new Date('2026-03-20T07:00:00.000Z')
  const t = await testApp({ plugins: [zorbulon], now, automations: true })
  if (t.automations === undefined) throw new Error('no engine')
  return { ...t, engine: t.automations }
}

/** Until no event waits and no run goes, through every hop of a chain. */
const settle = async (t: TestApp, engine = t.automations) => {
  for (let i = 0; i < 20; i++) {
    await t.delivery?.idle()
    await engine?.idle()
  }
}

const tick = async (t: TestApp, engine: AutomationEngine) => {
  await engine.tick(clock)
  await settle(t, engine)
}

const create = async (t: TestApp, body: unknown) => {
  const res = await t.call('POST', '/v1/automations', { token: t.admin, body })
  expect(res.status).toBe(201)
}

const ring = async (t: TestApp, bell = 'front') => {
  t.bus.publish('zorbulon.rang', { bell }, { retain: false })
  await settle(t)
}

const parked = (t: TestApp) =>
  t.db.sqlite.prepare('SELECT * FROM automation_waits').all() as Record<string, unknown>[]

const steps = async (engine: AutomationEngine, id: string) =>
  (await engine.runs(id)).map((r) => ({
    at: r.at.slice(11, 16),
    outcome: r.outcome,
    steps: r.actions.map((a) => `${a.name} ${a.outcome}`),
  }))

/** Polls a condition, with room for a loaded PC. */
const WAIT_FOR = { timeout: 10_000, interval: 20 }

const lamp = (name: string) => ({ call: 'zorbulon.glow', input: { lamp: name } })

describe('a wait of some minutes (ADR-0068)', () => {
  it('runs the next call that many minutes later, logs one run when it ends, and parks no payload, input or param value', async () => {
    const t = await app()
    const mark = { payload: 'zqWaitPayload1', input: 'zqWaitInput2', param: 'zqWaitParam3' }
    await create(t, {
      slug: 'porchFor',
      title: 'Porch for a while',
      on: true,
      params: { lamp: mark.param },
      spec: {
        trigger: { event: 'zorbulon.rang' },
        actions: [
          { call: 'zorbulon.glow', input: { lamp: { param: 'lamp' }, note: mark.input } },
          { wait: { minutes: 10 } },
          lamp('off'),
        ],
        params: { lamp: { type: 'choice', label: 'Lamp', from: 'zorbulon.lamps' } },
      },
    })
    await ring(t, mark.payload)
    expect(called).toEqual([{ lamp: mark.param, at: '07:00' }])
    // Parked: one row of ids, kinds and times, and no run-log row until the run ends.
    expect(parked(t)).toHaveLength(1)
    const row = JSON.stringify(parked(t))
    for (const m of Object.values(mark)) expect(row).not.toContain(m)
    expect(await steps(t.engine, 'core.porchFor')).toEqual([])
    expect((await t.engine.dryRun({ id: 'core.porchFor' })).actions[1]).toEqual({
      at: 'actions.1',
      wait: { minutes: 10 },
    })

    later(9)
    await tick(t, t.engine)
    expect(called).toHaveLength(1)
    later(1)
    await tick(t, t.engine)
    expect(called).toEqual([
      { lamp: mark.param, at: '07:00' },
      { lamp: 'off', at: '07:10' },
    ])
    expect(parked(t)).toEqual([])
    expect(await steps(t.engine, 'core.porchFor')).toEqual([
      {
        at: '07:00',
        outcome: 'done',
        steps: ['zorbulon.glow ok', 'wait time', 'zorbulon.glow ok'],
      },
    ])
  })
})

describe('a wait until an event (ADR-0068)', () => {
  it('carries on at the event, stops at it with onEvent stop, and carries on at the minutes when no event comes', async () => {
    const t = await app()
    for (const [slug, onEvent] of [
      ['goOn', 'continue'],
      ['halt', 'stop'],
    ] as const) {
      await create(t, {
        slug,
        title: slug,
        on: true,
        spec: {
          trigger: { event: 'zorbulon.rang' },
          actions: [
            lamp(`${slug}1`),
            {
              wait: {
                minutes: 60,
                until: {
                  event: 'zorbulon.timerEnded',
                  payload: [{ path: 'level', op: 'gte', value: { param: 'least' } }],
                },
                onEvent,
              },
            },
            lamp(`${slug}2`),
          ],
          params: { least: { type: 'number', label: 'Least', default: 5 } },
          cooldownSeconds: 0,
        },
      })
    }
    const lit = () => called.map((c) => c.lamp).sort()
    await ring(t)
    expect(lit()).toEqual(['goOn1', 'halt1'])
    expect(parked(t)).toHaveLength(2)

    // A payload that misses the match is no answer; one that holds it is.
    t.bus.publish('zorbulon.timerEnded', { level: 3 }, { retain: false })
    await settle(t)
    expect(parked(t)).toHaveLength(2)
    later(5)
    t.bus.publish('zorbulon.timerEnded', { level: 7 }, { retain: false })
    await settle(t)
    expect(lit()).toEqual(['goOn1', 'goOn2', 'halt1'])
    expect(parked(t)).toEqual([])
    expect(await steps(t.engine, 'core.goOn')).toEqual([
      {
        at: '07:00',
        outcome: 'done',
        steps: ['zorbulon.glow ok', 'wait event', 'zorbulon.glow ok'],
      },
    ])
    expect(await steps(t.engine, 'core.halt')).toEqual([
      { at: '07:00', outcome: 'done', steps: ['zorbulon.glow ok', 'wait stopped'] },
    ])

    // No event: both carry on when the minutes come.
    later(2)
    await ring(t)
    later(60)
    await tick(t, t.engine)
    expect(lit()).toEqual(['goOn1', 'goOn1', 'goOn2', 'goOn2', 'halt1', 'halt1', 'halt2'])
    for (const id of ['core.goOn', 'core.halt']) {
      expect((await steps(t.engine, id))[0]?.steps[1]).toBe('wait time')
    }
  })
})

describe('a parked run (ADR-0068)', () => {
  it('is replaced by a new run, resumes after core restarts, and ends when its automation is switched off', async () => {
    const t = await app()
    await create(t, {
      slug: 'hallFor',
      title: 'Hall for a while',
      on: true,
      spec: {
        trigger: { event: 'zorbulon.rang' },
        actions: [lamp('on'), { wait: { minutes: 10 } }, lamp('off')],
        cooldownSeconds: 0,
      },
    })
    await ring(t)
    later(1)
    await ring(t)
    // One parked run: the first ended at its wait, the new one counts from the last ring.
    expect(parked(t)).toHaveLength(1)
    expect(await steps(t.engine, 'core.hallFor')).toEqual([
      { at: '07:00', outcome: 'done', steps: ['zorbulon.glow ok', 'wait ended'] },
    ])

    // Core stops; its minutes pass while it is down; a new engine on the same database.
    t.engine.stop()
    later(30)
    const engine = new AutomationEngine({
      db: t.db,
      registry: new PluginRegistry([zorbulon]),
      host: t.host,
      alerts: t.alerts,
      bus: t.bus,
      profile: () => t.profile.get(),
      log: pino({ level: 'silent' }),
      now,
    })
    if (t.delivery === undefined) throw new Error('no delivery')
    await engine.start(t.delivery)
    expect(called.map((c) => c.lamp)).toEqual(['on', 'on'])
    await tick(t, engine)
    expect(called.at(-1)).toEqual({ lamp: 'off', at: '07:31' })
    expect((await steps(engine, 'core.hallFor'))[0]).toEqual({
      at: '07:01',
      outcome: 'done',
      steps: ['zorbulon.glow ok', 'wait time', 'zorbulon.glow ok'],
    })

    // Switched off while parked: the run ends there, and "off" never comes.
    t.bus.publish('zorbulon.rang', { bell: 'front' }, { retain: false })
    await settle(t, engine)
    expect(parked(t)).toHaveLength(1)
    await engine.edit('core.hallFor', { on: false })
    await settle(t, engine)
    expect(parked(t)).toEqual([])
    expect((await steps(engine, 'core.hallFor'))[0]?.steps).toEqual([
      'zorbulon.glow ok',
      'wait ended',
    ])
    later(20)
    await tick(t, engine)
    expect(called.map((c) => c.lamp)).toEqual(['on', 'on', 'off', 'on'])
    engine.stop()
  })

  it('is kept in the database file of a temp home when core stops, and carries on at the first tick after core starts again', async () => {
    called.length = 0
    const home = await tempHome()
    const admin = randomToken()
    const config = testConfig(home.home, { bootstrapToken: admin })
    const start = () => startCore(config, { stdout: false, plugins: [zorbulon] })
    const waits = (core: RunningCore) =>
      core.db.sqlite.prepare('SELECT count(*) AS n FROM automation_waits').get()
    let core: RunningCore | undefined
    try {
      core = await start()
      const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1/automations`, {
        method: 'POST',
        headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          slug: 'stairFor',
          title: 'Stair for a while',
          on: true,
          spec: {
            trigger: { event: 'zorbulon.rang' },
            actions: [lamp('on'), { wait: { minutes: 10 } }, lamp('off')],
          },
        }),
      })
      expect(res.status).toBe(201)
      core.bus.publish('zorbulon.rang', { bell: 'front' }, { retain: false })
      const parkedIn = core
      await vi.waitFor(() => {
        expect(waits(parkedIn)).toEqual({ n: 1 })
      }, WAIT_FOR)
      expect(called.map((c) => c.lamp)).toEqual(['on'])
      await core.stop('test restart')
      core = undefined

      // Its ten minutes pass while core is down: parked eleven minutes ago, due one minute ago.
      const file = openDatabase(join(home.home, DB_FILE))
      try {
        const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
        file.sqlite
          .prepare('UPDATE automation_waits SET parked_at = ?, resume_at = ?')
          .run(ago(11), ago(1))
      } finally {
        file.close()
      }

      core = await start()
      expect(called.map((c) => c.lamp)).toEqual(['on'])
      expect(['started', 'running']).toContain(core.scheduler.runNow('core.automations'))
      await core.scheduler.idle()
      const resumedIn = core
      // The run carries on after the job's tick, in the engine's own time.
      await vi.waitFor(() => {
        expect(called.map((c) => c.lamp)).toEqual(['on', 'off'])
        expect(waits(resumedIn)).toEqual({ n: 0 })
      }, WAIT_FOR)
    } finally {
      await core?.stop('test done')
      await home.cleanup()
    }
  }, 30_000)

  it('put off by the minute’s limit after its event came, still ends its wait by the event after a restart', async () => {
    const t = await app()
    await create(t, {
      slug: 'doorFor',
      title: 'Door until the timer',
      on: true,
      spec: {
        trigger: { event: 'zorbulon.rang' },
        actions: [
          lamp('on'),
          { wait: { minutes: 30, until: { event: 'zorbulon.timerEnded' }, onEvent: 'continue' } },
          lamp('off'),
        ],
        cooldownSeconds: 0,
      },
    })
    // Three automations that use all of a minute's actions between them when the ping goes out.
    for (const slug of ['burstA', 'burstB', 'burstC']) {
      await create(t, {
        slug,
        title: slug,
        on: true,
        spec: {
          trigger: { event: 'zorbulon.pinged' },
          actions: Array.from({ length: 10 }, (_, i) => lamp(`${slug}${String(i)}`)),
        },
      })
    }
    await ring(t)
    later(2)
    t.bus.publish('zorbulon.pinged', { n: 0 }, { retain: false })
    await settle(t)
    t.bus.publish('zorbulon.timerEnded', { level: 1 }, { retain: false })
    await settle(t)
    // Its event came with the minute's actions used: put off, not carried on.
    expect(called.map((c) => c.lamp)).not.toContain('off')
    expect(parked(t)).toEqual([expect.objectContaining({ topic: null })])

    // Core restarts before the next tick; the new engine carries it on at its first.
    t.engine.stop()
    later(1)
    const engine = new AutomationEngine({
      db: t.db,
      registry: new PluginRegistry([zorbulon]),
      host: t.host,
      alerts: t.alerts,
      bus: t.bus,
      profile: () => t.profile.get(),
      log: pino({ level: 'silent' }),
      now,
    })
    if (t.delivery === undefined) throw new Error('no delivery')
    await engine.start(t.delivery)
    await tick(t, engine)
    expect(called.at(-1)).toEqual({ lamp: 'off', at: '07:03' })
    expect((await steps(engine, 'core.doorFor'))[0]?.steps).toEqual([
      'zorbulon.glow ok',
      'wait event',
      'zorbulon.glow ok',
    ])
    engine.stop()
  })

  it('keeps its cause, so an event a resumed call sends meets the loop guard', async () => {
    const t = await app()
    await create(t, {
      slug: 'pingBack',
      title: 'Ping back',
      on: true,
      spec: {
        trigger: { event: 'zorbulon.pinged' },
        actions: [{ wait: { minutes: 1 } }, { call: 'zorbulon.ping' }],
        cooldownSeconds: 0,
      },
    })
    t.bus.publish('zorbulon.pinged', { n: 0 }, { retain: false })
    await settle(t)
    const [row] = parked(t)
    const kept = { origin: row?.cause_id, chain: JSON.parse(String(row?.chain)) as string[] }
    expect(kept.chain).toEqual(['automation:core.pingBack'])
    const causes: unknown[] = []
    t.bus.subscribe(['zorbulon.pinged'], (e) => causes.push(e.cause))
    later(1)
    await tick(t, t.engine)
    // The resumed call ran in the kept chain, so its event met the loop guard: no new run.
    expect(causes).toEqual([expect.objectContaining(kept)])
    expect(called.map((c) => c.lamp)).toEqual(['ping'])
    expect(parked(t)).toEqual([])
    const runs = await steps(t.engine, 'core.pingBack')
    expect(runs.map((r) => r.outcome).sort()).toEqual(['done', 'loop'])
    expect(runs.find((r) => r.outcome === 'done')?.steps).toEqual(['wait time', 'zorbulon.ping ok'])
  })
})

describe('summarize (ADR-0068)', () => {
  it('reads a wait in words, and says when its event stops the run', async () => {
    const t = await app()
    const line = (wait: unknown) =>
      summarize(
        AutomationSpec.parse({
          trigger: { event: 'zorbulon.rang' },
          actions: [lamp('on'), wait, lamp('off')],
          params: { least: { type: 'number', label: 'Least', default: 5 } },
        }),
        t.engine.targets,
      )
    const until = {
      event: 'zorbulon.timerEnded',
      payload: [{ path: 'level', op: 'gte', value: { param: 'least' } }],
    }
    expect(line({ wait: { minutes: 10 } })).toBe(
      'When a synthetic bell rings: zorbulon glow, then after 10 min, zorbulon glow',
    )
    expect(line({ wait: { minutes: 60, until, onEvent: 'continue' } })).toBe(
      'When a synthetic bell rings: zorbulon glow, then when the synthetic timer ends and level is at least the set least, or after 60 min, zorbulon glow',
    )
    expect(line({ wait: { minutes: 60, until, onEvent: 'stop' } })).toBe(
      'When a synthetic bell rings: zorbulon glow, then after 60 min (or stop when the synthetic timer ends and level is at least the set least), zorbulon glow',
    )
  })

  it('names the action that ends a hold (ADR-0088): whatever is given the key is in the line', async () => {
    const t = await app()
    const spec = AutomationSpec.parse({
      trigger: { event: 'zorbulon.rang' },
      actions: [
        { call: 'zorbulon.glow', input: { lamp: 'on', key: 'k1' } },
        { wait: { minutes: 60, until: { event: 'zorbulon.timerEnded' }, onEvent: 'continue' } },
        // Any action given the same key and nothing else reads as the hold's end.
        { call: 'zorbulon.ping', input: { key: 'k1' } },
      ],
    })
    expect(summarize(spec, t.engine.targets)).toBe(
      'When a synthetic bell rings: zorbulon glow until the synthetic timer ends, at most 1 hour, then zorbulon ping',
    )
  })
})
