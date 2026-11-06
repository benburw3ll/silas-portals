// Portals listen to other portals' events (ADR-0026, #156): delivery after emit returns, in
// order, isolated and bounded; the depth limit; the registry's and check-plugins' refusals; and
// what a widget token may subscribe to. Synthetic plugins ("alpha", "beta"...) only.
import {
  defineAction,
  defineEvent,
  defineListener,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type EventContract,
  type ListenerDef,
  type PluginDef,
} from '@silas/sdk'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { z } from 'zod'
import { checkFiles } from '../../../scripts/lib/check-plugins.ts'
import { startCore } from '../src/core.ts'
import { EventBus, type BusEvent } from '../src/events/bus.ts'
import { MAX_DEPTH } from '../src/events/cause.ts'
import { Delivery, MAX_WAITING } from '../src/events/delivery.ts'
import { BEARER_PROTOCOL_PREFIX } from '../src/http/middleware/auth.ts'
import { EVENTS_PROTOCOL } from '../src/http/routes/events.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { listensTargets, PluginRegistry } from '../src/plugins/registry.ts'
import { fakeAi, randomToken, tempHome, testConfig, testProfile } from './helpers.ts'

interface Line {
  level: number
  msg?: string
  [field: string]: unknown
}

function logged() {
  const lines: Line[] = []
  const log = pino({ level: 'info' }, { write: (s: string) => lines.push(JSON.parse(s) as Line) })
  return { log, lines }
}

const manifest = (id: string, listens?: readonly string[]) =>
  defineManifest({
    id,
    name: id,
    version: '0.1.0',
    description: 'test',
    apiVersion: SDK_API_VERSION,
    ...(listens === undefined ? {} : { listens }),
  })

const hit = (topic: string, retain = false) =>
  defineEvent({ topic, description: 'x', payload: z.object({ n: z.number() }), retain })

/** An action "<id>.send" that emits `event` once for each n in its input. */
const sender = (id: string, event: EventContract, during?: (n: number) => void) =>
  implement(
    defineAction({
      name: `${id}.send`,
      description: 'x',
      input: z.object({ ns: z.array(z.number()) }),
      output: z.object({}),
    }),
    ({ ns }, ctx) => {
      for (const n of ns) {
        ctx.emit(event, { n })
        during?.(n)
      }
      return {}
    },
  )

const n = (payload: unknown) => z.object({ n: z.number() }).parse(payload).n

function running(plugins: readonly PluginDef[], log = logged().log) {
  const bus = new EventBus(log)
  const registry = new PluginRegistry(plugins)
  const host = new PluginHost(registry, { bus, log, ai: fakeAi().ai, profile: () => testProfile() })
  const delivery = new Delivery({
    bus,
    log,
    retained: (topic) => registry.event(topic)?.retain ?? false,
  })
  for (const listener of host.listeners()) delivery.subscribe(listener)
  return { bus, host, delivery }
}

describe('listeners', () => {
  it("gets another plugin's events after emit has returned, in publish order", async () => {
    const sent = hit('alpha.sent')
    const seen: number[] = []
    const seenDuringEmit: number[] = []
    const alpha = definePlugin({
      manifest: manifest('alpha'),
      events: [sent],
      actions: [sender('alpha', sent, () => seenDuringEmit.push(seen.length))],
    })
    const beta = definePlugin({
      manifest: manifest('beta', ['alpha.sent']),
      listeners: [
        defineListener({
          topic: 'alpha.sent',
          description: 'x',
          run: (event) => {
            seen.push(n(event.payload))
          },
        }),
      ],
    })
    const { host, delivery } = running([alpha, beta])
    expect(await host.call('alpha.send', { ns: [1, 2, 3] })).toEqual({ ok: true, output: {} })
    // Nothing ran inside the emitter's stack, nor before its call came back.
    expect(seenDuringEmit).toEqual([0, 0, 0])
    expect(seen).toEqual([])
    await delivery.idle()
    expect(seen).toEqual([1, 2, 3])
    delivery.stop()
  })

  it('isolates a throwing or slow listener from the emitter and the others, logging no payload', async () => {
    const sent = hit('alpha.sent')
    const seen: number[] = []
    let slowRuns = 0
    const listener = (run: ListenerDef['run'], timeoutMs?: number) =>
      defineListener({
        topic: 'alpha.sent',
        description: 'x',
        run,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
    const beta = definePlugin({
      manifest: manifest('beta', ['alpha.sent']),
      listeners: [
        listener(() => Promise.reject(new TypeError('synthetic failure -31337.25'))),
        listener(() => {
          slowRuns += 1
          return new Promise(() => undefined)
        }, 20),
        listener((event) => {
          seen.push(n(event.payload))
          return Promise.resolve()
        }),
      ],
    })
    const { log, lines } = logged()
    const alpha = definePlugin({
      manifest: manifest('alpha'),
      events: [sent],
      actions: [sender('alpha', sent)],
    })
    const { host, delivery } = running([alpha, beta], log)
    expect(await host.call('alpha.send', { ns: [-31337.25, 2, 3] })).toEqual({
      ok: true,
      output: {},
    })
    expect(slowRuns).toBe(0)
    await delivery.idle()
    expect(seen).toEqual([-31337.25, 2, 3])
    expect(slowRuns).toBe(3)
    const failed = lines.filter((l) => l.msg?.startsWith('listener failed'))
    expect(failed.map((l) => l.error).sort()).toEqual([
      ...Array<string>(3).fill('TimeoutError'),
      ...Array<string>(3).fill('TypeError'),
    ])
    expect(JSON.stringify(lines)).not.toContain('31337.25')
    delivery.stop()
  })

  it('stops two plugins that answer each other at depth 5, with one warning', async () => {
    const pingHit = hit('ping.hit')
    const pongHit = hit('pong.hit')
    const runs: string[] = []
    const answer = (topic: string, reply: EventContract) =>
      defineListener({
        topic,
        description: 'x',
        run: async (event, ctx) => {
          runs.push(topic)
          // A listener gets no AI: an answer it can catch, not a crash.
          await expect(ctx.ai.ask({ messages: [] } as never)).rejects.toMatchObject({
            code: 'no_ai',
          })
          ctx.emit(reply, { n: n(event.payload) + 1 })
        },
      })
    const ping = definePlugin({
      manifest: manifest('ping', ['pong.hit']),
      events: [pingHit],
      actions: [sender('ping', pingHit)],
      listeners: [answer('pong.hit', pingHit)],
    })
    const pong = definePlugin({
      manifest: manifest('pong', ['ping.hit']),
      events: [pongHit],
      listeners: [answer('ping.hit', pongHit)],
    })
    const { log, lines } = logged()
    const { bus, host, delivery } = running([ping, pong], log)
    const depths: (number | undefined)[] = []
    bus.subscribe(['*'], (e) => depths.push(e.cause?.depth))
    await host.call('ping.send', { ns: [0] })
    await delivery.idle()
    expect(runs).toHaveLength(MAX_DEPTH)
    // The last event still reached the bus (widgets) at depth 5, but no listener.
    expect(depths).toEqual([0, 1, 2, 3, 4, 5])
    expect(lines.filter((l) => l.msg?.includes('too deep'))).toHaveLength(1)
    delivery.stop()
  })

  it('bounds each queue: 100 waiting, oldest dropped with one warning, retained replaced', async () => {
    const { log, lines } = logged()
    const bus = new EventBus(log)
    const delivery = new Delivery({ bus, log, retained: (t) => t === 'gamma.state' })
    let open: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (open = resolve))
    const got: BusEvent[] = []
    delivery.subscribe({
      owner: 'delta',
      name: 'delta:all',
      topics: ['gamma.news', 'gamma.state'],
      timeoutMs: 5_000,
      run: async (event) => {
        got.push(event)
        await gate
      },
    })
    bus.publish('gamma.news', 0, { retain: false })
    await new Promise((resolve) => setImmediate(resolve)) // the first is running, held by the gate
    for (let i = 1; i <= 150; i++) bus.publish('gamma.news', i, { retain: false })
    for (let i = 1; i <= 5; i++) bus.publish('gamma.state', i, { retain: true })
    open()
    await delivery.idle()
    const news = got.filter((e) => e.topic === 'gamma.news').map((e) => e.payload)
    const state = got.filter((e) => e.topic === 'gamma.state').map((e) => e.payload)
    expect(state).toEqual([5])
    expect(news).toHaveLength(MAX_WAITING) // the running one, then the newest 99 of 150
    expect(news.slice(0, 2)).toEqual([0, 52])
    expect(got.map((e) => e.seq)).toEqual([...got.map((e) => e.seq)].sort((a, b) => a - b))
    expect(lines.filter((l) => l.msg?.startsWith('events dropped'))).toHaveLength(1)
    delivery.stop()
  })

  it('aborts a running listener when core stops, and delivers nothing after', async () => {
    const bus = new EventBus(logged().log)
    const delivery = new Delivery({ bus, log: logged().log, retained: () => false })
    let aborted = false
    let runs = 0
    delivery.subscribe({
      owner: 'delta',
      name: 'delta:news',
      topics: ['gamma.news'],
      timeoutMs: 60_000,
      run: (_, signal) => {
        runs += 1
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true
            resolve()
          })
        })
      },
    })
    bus.publish('gamma.news', 1, { retain: false })
    bus.publish('gamma.news', 2, { retain: false })
    await new Promise((resolve) => setImmediate(resolve))
    delivery.stop()
    bus.publish('gamma.news', 3, { retain: false })
    await delivery.idle()
    expect(aborted).toBe(true)
    expect(runs).toBe(1)
  })
})

describe('listens checks', () => {
  const sent = hit('alpha.sent')

  it('stops the registry for a listener on a topic outside listens', () => {
    const listener = defineListener({ topic: 'alpha.sent', description: 'x', run: () => undefined })
    const alpha = definePlugin({ manifest: manifest('alpha'), events: [sent] })
    expect(
      () =>
        new PluginRegistry([
          alpha,
          definePlugin({ manifest: manifest('beta'), listeners: [listener] }),
        ]),
    ).toThrow(/add the topic to the manifest's "listens"/)
    expect(() => manifest('beta', ['alpha.*'])).toThrow(/no wildcards/)
    expect(() => manifest('beta', ['beta.own'])).toThrow(/its own event/)
    expect(() => manifest('beta', ['alpha.updated'])).toThrow(/widget event/)
    expect(() =>
      defineListener({
        topic: 'alpha.sent',
        description: 'x',
        timeoutMs: -1,
        run: () => undefined,
      }),
    ).toThrow(/timeoutMs/)
  })

  it('finds unknown topics across plugins, and resolves aliases', () => {
    const renamed = defineEvent({
      topic: 'alpha.done',
      description: 'x',
      payload: z.object({ n: z.number() }),
      aliases: ['alpha.finished'],
    })
    const alpha = definePlugin({ manifest: manifest('alpha'), events: [renamed] })
    const beta = definePlugin({ manifest: manifest('beta', ['alpha.finished', 'nobody.thing']) })
    expect(listensTargets([alpha, beta])).toEqual([
      { plugin: 'beta', topic: 'alpha.finished', problem: 'alias' },
      { plugin: 'beta', topic: 'nobody.thing', problem: 'unknown' },
    ])
    const registry = new PluginRegistry([alpha, beta])
    expect([...registry.listensOf('beta')]).toEqual(['alpha.done', 'nobody.thing'])
  })

  it("fails check-plugins for an import of another plugin's file or package", async () => {
    const root = await mkdtemp(join(tmpdir(), 'listens-'))
    const dir = join(root, 'plugins', 'alpha')
    await mkdir(join(dir, 'server'), { recursive: true })
    await writeFile(
      join(dir, 'server', 'index.ts'),
      [
        "import { a } from '../../beta/contract.ts'",
        "import { b } from '@silas/plugin-gamma/contract'",
        "import { c } from '../contract.ts'",
      ].join('\n'),
    )
    try {
      const problems = (await checkFiles(dir, 'alpha')).filter((p) => p.includes("plugin's;"))
      expect(problems).toHaveLength(2)
      expect(problems[0]).toMatch(/"beta" plugin's/)
      expect(problems[1]).toMatch(/"gamma" plugin's/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('/v1/events and listens', () => {
  it('lets plugin:<id> subscribe to its listens, nothing more, and sends no cause', async () => {
    const sent = hit('alpha.sent')
    const other = hit('alpha.other')
    const alpha = definePlugin({
      manifest: manifest('alpha'),
      events: [sent, other],
      actions: [sender('alpha', sent)],
    })
    const beta = definePlugin({ manifest: manifest('beta', ['alpha.sent']) })
    const home = await tempHome()
    const admin = randomToken()
    const core = await startCore(testConfig(home.home, { bootstrapToken: admin }), {
      stdout: false,
      plugins: [alpha, beta],
    })
    const widget = randomToken()
    core.tokens.addEphemeral(widget, 'widget', ['plugin:beta'])
    const ws = new WebSocket(`ws://127.0.0.1:${String(core.port)}/v1/events`, [
      EVENTS_PROTOCOL,
      BEARER_PROTOCOL_PREFIX + widget,
    ])
    const messages: Record<string, unknown>[] = []
    ws.on('message', (data) => {
      const text = Array.isArray(data)
        ? Buffer.concat(data).toString()
        : data instanceof ArrayBuffer
          ? Buffer.from(data).toString()
          : data.toString()
      messages.push(JSON.parse(text) as Record<string, unknown>)
    })
    const next = async () => {
      while (messages.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
      return messages.shift()
    }
    try {
      await new Promise((resolve, reject) => {
        ws.once('open', resolve)
        ws.once('error', reject)
      })
      for (const denied of ['alpha.*', 'alpha.other', '*']) {
        ws.send(JSON.stringify({ type: 'subscribe', topics: [denied] }))
        expect(await next()).toMatchObject({ type: 'error', error: 'forbidden' })
      }
      ws.send(JSON.stringify({ type: 'subscribe', topics: ['alpha.sent'] }))
      expect(await next()).toEqual({ type: 'subscribed', topics: ['alpha.sent'] })
      await core.plugins.call('alpha.send', { ns: [7] })
      const event = await next()
      expect(Object.keys(event ?? {}).sort()).toEqual(['at', 'payload', 'seq', 'topic', 'type'])
      expect(event).toMatchObject({ topic: 'alpha.sent', payload: { n: 7 } })
    } finally {
      ws.terminate()
      await core.stop('test done')
      await home.cleanup()
    }
  })
})
