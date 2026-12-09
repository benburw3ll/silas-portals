import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { defineAction } from '../action.ts'
import { defineEvent } from '../event.ts'
import { MockActionError, MockCore } from '../testing/mock-core.ts'
import { CoreClient, CoreError } from './client.ts'
import { topicMatches, type ConnectionStatus } from './socket.ts'

const logWeight = defineAction({
  name: 'weight.log',
  description: 'x',
  input: z.object({ lbs: z.number().positive(), note: z.string().default('') }),
  output: z.object({ id: z.number() }),
})
const logged = defineEvent({
  topic: 'weight.logged',
  description: 'x',
  payload: z.object({ lbs: z.number() }),
})
const ping = defineEvent({
  topic: 'weight.ping',
  description: 'x',
  payload: z.object({}),
  retain: false,
})

/** Lets queued socket events and replies run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

let clients: CoreClient[] = []
afterEach(() => {
  for (const c of clients) c.close()
  clients = []
  vi.useRealTimers()
})
const connect = (mock: MockCore, retry = { minMs: 100, maxMs: 1_000 }) => {
  const client = mock.client({ plugin: 'weight', retry })
  clients.push(client)
  return client
}

describe('CoreClient.call', () => {
  it('sends the token and returns the parsed output', async () => {
    const mock = new MockCore().handle(logWeight, ({ lbs }) => ({ id: Math.round(lbs) }))
    expect(await connect(mock).call(logWeight, { lbs: 172.4 })).toEqual({ id: 172 })
    // Core applied the default, as the real one would.
    expect(mock.calls).toEqual([{ action: 'weight.log', input: { lbs: 172.4, note: '' } }])
  })

  it('refuses bad input before sending it', async () => {
    const mock = new MockCore().handle(logWeight, () => ({ id: 1 }))
    const err: unknown = await connect(mock)
      .call(logWeight, { lbs: -1 })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CoreError)
    expect(err).toMatchObject({ status: 400, code: 'invalid_input' })
    expect((err as CoreError).issues?.[0]?.path).toEqual(['lbs'])
    expect(mock.calls).toEqual([])
  })

  it('passes core’s expected errors through with their code and message', async () => {
    const mock = new MockCore().handle(logWeight, () => {
      throw new MockActionError('duplicate', 'Already logged today.', 409)
    })
    await expect(connect(mock).call(logWeight, { lbs: 170 })).rejects.toMatchObject({
      status: 409,
      code: 'duplicate',
      message: 'Already logged today.',
    })
  })

  it('says when core is unreachable, the action is unknown, or the answer breaks the contract', async () => {
    const mock = new MockCore()
    const client = connect(mock)
    await expect(client.call(logWeight, { lbs: 1 })).rejects.toMatchObject({
      status: 404,
      code: 'unknown_action',
    })
    mock.handle(logWeight, () => ({ id: 'one' }) as never)
    await expect(client.call(logWeight, { lbs: 1 })).rejects.toMatchObject({
      code: 'invalid_output',
    })
    mock.disconnect({ stayDown: true })
    await expect(client.call(logWeight, { lbs: 1 })).rejects.toMatchObject({
      status: 0,
      code: 'offline',
    })
  })

  it('sends a wrong token as core would see it', async () => {
    const mock = new MockCore('right').handle(logWeight, () => ({ id: 1 }))
    const client = new CoreClient({
      baseUrl: 'http://core.test',
      token: 'wrong',
      fetch: mock.fetch,
    })
    clients.push(client)
    await expect(client.call(logWeight, { lbs: 1 })).rejects.toMatchObject({ status: 401 })
  })

  it('with no token (a paired browser, #99), sends no Authorization and no bearer protocol', async () => {
    const headers: Headers[] = []
    const protocols: string[][] = []
    const sockets: { onclose: ((ev: unknown) => void) | null }[] = []
    const client = new CoreClient({
      baseUrl: 'https://hub.example.test',
      token: null,
      fetch: (_input, init) => {
        headers.push(new Headers(init?.headers))
        return Promise.resolve(Response.json({ ok: true, result: { id: 1 } }))
      },
      WebSocket: class {
        readyState = 0
        onclose: ((ev: unknown) => void) | null = null
        constructor(_url: string, p: string[]) {
          protocols.push(p)
          sockets.push(this)
        }
        addEventListener = vi.fn()
        removeEventListener = vi.fn()
        send = vi.fn()
        close = vi.fn()
      } as unknown as NonNullable<ConstructorParameters<typeof CoreClient>[0]['WebSocket']>,
    })
    clients.push(client)
    await client.call(logWeight, { lbs: 1 }).catch(() => undefined)
    expect(headers[0]?.has('authorization')).toBe(false)
    client.events.subscribe('weight.logged', () => undefined)
    expect(protocols).toEqual([['silas.v1']])
    // Core revoked the device (close 4401): no reconnect follows.
    vi.useFakeTimers()
    sockets[0]?.onclose?.({ code: 4401 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(protocols).toHaveLength(1)
    expect(client.events.status).toBe('offline')
  })
})

describe('events', () => {
  it('connects on the first subscription, replays the retained value, then streams', async () => {
    const mock = new MockCore()
    mock.emit(logged, { lbs: 171 })
    const client = connect(mock)
    expect(client.connection).toBe('idle')
    const seen: unknown[] = []
    client.subscribe(logged, (payload, info) => seen.push({ ...payload, retained: info.retained }))
    expect(client.connection).toBe('connecting')
    await settle()
    expect(client.connection).toBe('open')
    mock.emit(logged, { lbs: 172 })
    await settle()
    expect(seen).toEqual([
      { lbs: 171, retained: true },
      { lbs: 172, retained: false },
    ])
  })

  it('replays the retained value to a listener that joins a topic already subscribed', async () => {
    const mock = new MockCore()
    mock.emit(logged, { lbs: 171 })
    const client = connect(mock)
    const first: unknown[] = []
    client.subscribe(logged, (payload, info) => first.push({ ...payload, retained: info.retained }))
    await settle()
    mock.emit(logged, { lbs: 172 })
    await settle()
    // Core replays retained values only for topics new to the socket, so the late one would wait
    // for the next event.
    const late: unknown[] = []
    client.subscribe(logged, (payload, info) => late.push({ ...payload, retained: info.retained }))
    await settle()
    expect(late).toEqual([{ lbs: 172, retained: true }])
    expect(first).toEqual([
      { lbs: 171, retained: true },
      { lbs: 172, retained: false },
    ])
  })

  it('gives a listener its retained value once when a wider pattern is subscribed later', async () => {
    const mock = new MockCore()
    mock.emit(logged, { lbs: 171 })
    const client = connect(mock)
    const exact = vi.fn()
    client.subscribe(logged, exact)
    await settle()
    // Core replays the retained value for the new pattern, and it matches the older one too.
    const wide = vi.fn()
    client.events.subscribe('weight.*', wide)
    await settle()
    expect(exact).toHaveBeenCalledTimes(1)
    expect(wide).toHaveBeenCalledTimes(1)
    mock.emit(logged, { lbs: 172 })
    await settle()
    expect(exact).toHaveBeenCalledTimes(2)
    expect(wide).toHaveBeenCalledTimes(2)
  })

  it('shares one socket and one subscription, and drops payloads outside the contract', async () => {
    const mock = new MockCore()
    const client = connect(mock)
    const a = vi.fn()
    const b = vi.fn()
    const offA = client.subscribe(logged, a)
    client.subscribe(logged, b)
    await settle()
    expect(mock.openSockets).toBe(1)
    // A malformed payload: the mock's emit checks, so sneak one past the contract.
    mock.emit(defineEvent({ topic: 'weight.logged', description: 'x', payload: z.any() }), {
      lbs: 'x',
    })
    mock.emit(logged, { lbs: 170 })
    await settle()
    offA()
    mock.emit(logged, { lbs: 169 })
    await settle()
    expect(a.mock.calls.map((c): unknown => c[0])).toEqual([{ lbs: 170 }])
    expect(b.mock.calls.map((c): unknown => c[0])).toEqual([{ lbs: 170 }, { lbs: 169 }])
  })

  it('goes offline when core drops, reconnects with backoff and subscribes again', async () => {
    vi.useFakeTimers()
    const mock = new MockCore()
    const client = connect(mock)
    const statuses: ConnectionStatus[] = []
    client.events.onStatus((s) => statuses.push(s))
    const seen = vi.fn()
    client.subscribe(ping, seen)
    await vi.advanceTimersByTimeAsync(0)

    mock.disconnect({ stayDown: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(client.connection).toBe('offline')
    // Still down: every retry fails, each waiting longer, up to the 1 s cap.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mock.openSockets).toBe(0)

    mock.up()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(client.connection).toBe('open')
    mock.emit(ping, {})
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toHaveBeenCalledOnce()
    expect(statuses[0]).toBe('connecting')
    expect(statuses.at(-1)).toBe('open')
    expect(statuses).toContain('offline')
  })

  it('stops for good on close', async () => {
    vi.useFakeTimers()
    const mock = new MockCore()
    const client = connect(mock)
    client.subscribe(ping, () => undefined)
    await vi.advanceTimersByTimeAsync(0)
    client.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect([client.connection, mock.openSockets]).toEqual(['idle', 0])
  })

  it('matches topic patterns the way core does', () => {
    expect(topicMatches('*', 'a.b')).toBe(true)
    expect(topicMatches('a.*', 'a.b')).toBe(true)
    expect(topicMatches('a.*', 'ab.c')).toBe(false)
    expect(topicMatches('a.b', 'a.bc')).toBe(false)
  })
})
