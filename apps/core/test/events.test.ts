import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { startCore, type RunningCore } from '../src/core.ts'
import { EventBus, matches, TOPIC_PATTERN, type BusEvent } from '../src/events/bus.ts'
import { BEARER_PROTOCOL_PREFIX } from '../src/http/middleware/auth.ts'
import { EVENTS_PROTOCOL } from '../src/http/routes/events.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import { randomToken, silentLogger, tempHome, testConfig } from './helpers.ts'

describe('EventBus', () => {
  it('matches exact topics, one plugin, or everything', () => {
    expect(matches('usage.updated', 'usage.updated')).toBe(true)
    expect(matches('usage.*', 'usage.updated')).toBe(true)
    expect(matches('use.*', 'usage.updated')).toBe(false)
    expect(matches('*', 'hue.changed')).toBe(true)
    for (const ok of ['*', 'usage.*', 'hue-lights.changed'])
      expect(TOPIC_PATTERN.test(ok)).toBe(true)
    for (const bad of ['usage', 'usage.', '*.updated', 'Usage.x', 'a.b.c']) {
      expect(TOPIC_PATTERN.test(bad)).toBe(false)
    }
  })

  it('delivers to matching subscribers, retains state topics, and isolates failures', () => {
    const bus = new EventBus(silentLogger())
    const seen: string[] = []
    bus.subscribe(['a.*'], () => {
      throw new Error('broken subscriber')
    })
    const off = bus.subscribe(['a.*'], (e) => seen.push(e.topic))
    bus.publish('a.state', 1, { retain: true })
    bus.publish('a.news', 2, { retain: false })
    bus.publish('b.state', 3, { retain: true })
    off()
    bus.publish('a.state', 4, { retain: true })
    expect(seen).toEqual(['a.state', 'a.news'])
    expect(bus.retainedFor(['*']).map((e) => e.payload)).toEqual([3, 4])
  })
})

interface Client {
  ws: WebSocket
  /** The next message from the server, or null if none comes within `ms`. */
  next: (ms?: number) => Promise<Record<string, unknown> | null>
  send: (message: unknown) => void
}

let core: RunningCore
let admin: string
let cleanup: () => Promise<void>
const clients: WebSocket[] = []

beforeAll(async () => {
  const home = await tempHome()
  cleanup = home.cleanup
  admin = randomToken()
  core = await startCore(testConfig(home.home, { devPlugins: true, bootstrapToken: admin }), {
    stdout: false,
  })
})

afterAll(async () => {
  for (const ws of clients) ws.terminate()
  await core.stop('test done')
  await cleanup()
})

function connect(token: string, opts: { origin?: string } = {}): Promise<Client> {
  const ws = new WebSocket(
    `ws://127.0.0.1:${String(core.port)}/v1/events`,
    [EVENTS_PROTOCOL, BEARER_PROTOCOL_PREFIX + token],
    opts,
  )
  clients.push(ws)
  const queue: Record<string, unknown>[] = []
  const waiting: ((m: Record<string, unknown>) => void)[] = []
  ws.on('message', (data) => {
    const text = Array.isArray(data)
      ? Buffer.concat(data).toString()
      : data instanceof ArrayBuffer
        ? Buffer.from(data).toString()
        : data.toString()
    const message = JSON.parse(text) as Record<string, unknown>
    const waiter = waiting.shift()
    if (waiter) waiter(message)
    else queue.push(message)
  })
  const client: Client = {
    ws,
    send: (message) => {
      ws.send(typeof message === 'string' ? message : JSON.stringify(message))
    },
    next: (ms = 1_000) => {
      const queued = queue.shift()
      if (queued !== undefined) return Promise.resolve(queued)
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(done), 1)
          resolve(null)
        }, ms)
        const done = (m: Record<string, unknown>) => {
          clearTimeout(timer)
          resolve(m)
        }
        waiting.push(done)
      })
    },
  }
  return new Promise((resolve, reject) => {
    ws.once('open', () => {
      resolve(client)
    })
    ws.once('unexpected-response', (_req, res) => {
      reject(new Error(`HTTP ${String(res.statusCode)}`))
    })
    ws.once('error', reject)
  })
}

async function callAction(name: string, body: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${String(core.port)}/v1/actions/${name}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('/v1/events', () => {
  it('streams live events, and sends retained ones to late subscribers', async () => {
    const live = await connect(admin)
    expect(live.ws.protocol).toBe(EVENTS_PROTOCOL)
    live.send({ type: 'subscribe', topics: ['example.*'] })
    expect(await live.next()).toEqual({ type: 'subscribed', topics: ['example.*'] })

    expect((await callAction('example.echo', { text: 'hello' })).status).toBe(200)
    const event = (await live.next()) as unknown as BusEvent & { type: string }
    expect(event).toMatchObject({ type: 'event', topic: 'example.echoed', payload: { length: 5 } })

    const late = await connect(admin)
    late.send({ type: 'subscribe', topics: ['example.echoed'] })
    expect(await late.next()).toMatchObject({ type: 'subscribed' })
    expect(await late.next()).toMatchObject({
      type: 'event',
      topic: 'example.echoed',
      seq: event.seq,
      retained: true,
    })
  })

  it('stops sending after unsubscribe', async () => {
    const c = await connect(admin)
    c.send({ type: 'subscribe', topics: ['example.echoed'] })
    await c.next()
    await c.next() // the retained echo from the test above
    c.send({ type: 'unsubscribe', topics: ['example.echoed'] })
    expect(await c.next()).toEqual({ type: 'subscribed', topics: [] })
    await callAction('example.echo', { text: 'again' })
    expect(await c.next(150)).toBeNull()
  })

  it('keeps plugin tokens to their own topics', async () => {
    const { token } = await core.tokens.create('widget:example', ['plugin:example'])
    const c = await connect(token)
    c.send({ type: 'subscribe', topics: ['*'] })
    expect(await c.next()).toEqual({ type: 'error', error: 'forbidden', topics: ['*'] })
    c.send({ type: 'subscribe', topics: ['usage.*', 'example.*'] })
    expect(await c.next()).toEqual({ type: 'error', error: 'forbidden', topics: ['usage.*'] })
    c.send({ type: 'subscribe', topics: ['example.*'] })
    expect(await c.next()).toEqual({ type: 'subscribed', topics: ['example.*'] })
  })

  it('lets the scene token hear core.sceneChanged, retained, and nothing else (#387)', async () => {
    const { token } = await core.tokens.create('scene', ['scene'])
    const c = await connect(token)
    c.send({ type: 'subscribe', topics: ['example.*', 'example.updated', 'core.*'] })
    expect(await c.next()).toMatchObject({ type: 'error', error: 'forbidden' })
    c.send({ type: 'subscribe', topics: ['core.sceneChanged'] })
    expect(await c.next()).toEqual({ type: 'subscribed', topics: ['core.sceneChanged'] })
    expect(await c.next()).toMatchObject({
      type: 'event',
      topic: 'core.sceneChanged',
      payload: { mode: 'windows', gate: { idleSize: 620 } },
      retained: true,
    })
    const widget = await core.tokens.create('widget:example', ['plugin:example'])
    const w = await connect(widget.token)
    w.send({ type: 'subscribe', topics: ['core.sceneChanged'] })
    expect(await w.next()).toEqual({
      type: 'error',
      error: 'forbidden',
      topics: ['core.sceneChanged'],
    })
  })

  it('answers malformed messages', async () => {
    const c = await connect(admin)
    for (const bad of ['nope', { type: 'subscribe', topics: ['Bad Topic'] }, { type: 'x' }]) {
      c.send(bad)
      expect(await c.next()).toEqual({ type: 'error', error: 'invalid_message' })
    }
  })

  it('refuses sockets without a valid token or from a foreign origin', async () => {
    await expect(connect(randomToken())).rejects.toThrow('HTTP 401')
    await expect(connect(admin, { origin: 'https://evil.test' })).rejects.toThrow('HTTP 403')
  })
})

describe('the running core', () => {
  it('schedules the nightly backup and the plugin jobs', async () => {
    const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1/jobs`, {
      headers: { authorization: `Bearer ${admin}` },
    })
    const { jobs } = (await res.json()) as { jobs: { name: string; nextRunAt: string }[] }
    // Exactly the compiled-in plugins' jobs: these for the plugins this test knows, and what a
    // newer one declares, so a freshly scaffolded portal needs no edit here.
    const known: Record<string, string[]> = {
      example: ['example.heartbeat'],
      gratitude: ['gratitude.export', 'gratitude.prompts'],
      // With no bridge secret, Hue's poll only records why; Ring and WHOOP without a token too.
      hue: ['hue.poll'],
      meal: ['meal.turn_day', 'meal.export'],
      physique: ['physique.export'],
      'quit-that': [],
      ring: ['ring.poll'],
      usage: ['usage.refresh'],
      weight: ['weight.export'],
      whoop: ['whoop.fetch'],
    }
    const expected = PLUGINS.flatMap((p) => known[p.manifest.id] ?? p.jobs.map((j) => j.name))
    expect(jobs.map((j) => j.name)).toEqual([
      'core.backup',
      'core.dailySummary',
      'core.auditTrim',
      'core.automations',
      'core.logRotate',
      'core.proposals',
      'core.nudges',
      'core.alive',
      'core.alerts',
      ...expected,
    ])
    expect(jobs[0]?.nextRunAt).toMatch(/^\d{4}-/)
  })

  it('closes open sockets when it stops', async () => {
    const home = await tempHome()
    const token = randomToken()
    const other = await startCore(testConfig(home.home, { bootstrapToken: token }), {
      stdout: false,
    })
    const ws = new WebSocket(`ws://127.0.0.1:${String(other.port)}/v1/events`, [
      EVENTS_PROTOCOL,
      BEARER_PROTOCOL_PREFIX + token,
    ])
    await new Promise((resolve) => ws.once('open', resolve))
    const closed = new Promise<number>((resolve) => ws.once('close', resolve))
    await other.stop('test')
    expect(await closed).toBe(1001)
    await home.cleanup()
  })
})
