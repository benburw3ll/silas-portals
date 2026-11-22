// A stand-in for core in UI tests (`@silas/sdk/testing`). It answers actions from
// handlers, checked against their contracts the way core checks them, and plays the event
// socket's protocol in memory, with switches to drop connections or stay down.
import type { z } from 'zod'
import type { ActionContract } from '../action.ts'
import { CoreClient, type CoreClientOptions } from '../client/client.ts'
import {
  EVENTS_PROTOCOL,
  topicMatches,
  type WebSocketFactory,
  type WebSocketLike,
} from '../client/socket.ts'
import type { EventContract } from '../event.ts'
import type { OwnerInfo } from '../profile.ts'

/** Thrown by a handler for an expected failure, like the SDK's ActionError on the server. */
export class MockActionError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 422) {
    super(message)
    this.code = code
    this.status = status
  }
}

interface Handler {
  contract: ActionContract
  run: (input: unknown) => unknown
}

interface Retained {
  topic: string
  payload: unknown
  at: string
  seq: number
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export class MockCore {
  readonly token: string
  /** What GET /v1/profile answers, as core answers a widget's token. */
  owner: OwnerInfo = {
    name: 'Sam',
    timeZone: 'UTC',
    units: { weight: 'kg', length: 'cm', temperature: 'c' },
  }
  /** Every action call that reached a handler, in order. */
  readonly calls: { action: string; input: unknown }[] = []
  /** Every call to a route answered by `route()`, in order, with its JSON body. */
  readonly requests: { method: string; path: string; body: unknown }[] = []
  readonly #handlers = new Map<string, Handler>()
  readonly #routes = new Map<string, (body: unknown) => unknown>()
  readonly #retained = new Map<string, Retained>()
  readonly #sockets = new Set<MockSocket>()
  #seq = 0
  #down = false

  constructor(token = 'mock-token') {
    this.token = token
  }

  /** Answers an action. The handler gets the parsed input, defaults applied. */
  handle<C extends ActionContract>(
    action: C,
    run: (input: z.output<C['input']>) => z.input<C['output']> | Promise<z.input<C['output']>>,
  ): this {
    this.#handlers.set(action.name, { contract: action, run: run as (input: unknown) => unknown })
    return this
  }

  /**
   * Answers one of core's own routes, such as `GET /v1/browser-link`: the handler gets the JSON
   * body and its value is the answer; a MockActionError is answered as core's error.
   */
  route(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    run: (body: unknown) => unknown,
  ): this {
    this.#routes.set(`${method} ${path}`, run)
    return this
  }

  /** Publishes an event to every matching subscriber, keeping it if the event is retained. */
  emit<P extends z.ZodType>(event: EventContract<P>, payload: z.input<P>): void {
    const message: Retained = {
      topic: event.topic,
      payload: event.payload.parse(payload),
      at: new Date().toISOString(),
      seq: ++this.#seq,
    }
    if (event.retain) this.#retained.set(event.topic, message)
    for (const socket of this.#sockets) socket.deliver(message, false)
  }

  /** Drops every connection, as when core restarts. With `stayDown`, refuses new ones too. */
  disconnect({ stayDown = false }: { stayDown?: boolean } = {}): void {
    this.#down = stayDown
    for (const socket of [...this.#sockets]) socket.drop()
  }

  /** Accepts connections and calls again after disconnect({ stayDown: true }). */
  up(): void {
    this.#down = false
  }

  get openSockets(): number {
    return this.#sockets.size
  }

  readonly fetch: typeof fetch = async (input, init) => {
    if (this.#down) throw new TypeError('fetch failed')
    const url = new URL(input instanceof Request ? input.url : String(input))
    const headers = new Headers(init?.headers)
    if (headers.get('authorization') !== `Bearer ${this.token}`) {
      return json(401, { error: 'unauthorized' })
    }
    if ((init?.method ?? 'GET') === 'GET' && url.pathname === '/v1/profile') {
      return json(200, { profile: this.owner, updatedAt: null })
    }
    const method = init?.method ?? 'GET'
    const route = this.#routes.get(`${method} ${url.pathname}`)
    if (route !== undefined) {
      const raw = typeof init?.body === 'string' ? init.body : ''
      const body: unknown = raw === '' ? undefined : JSON.parse(raw)
      this.requests.push({ method, path: url.pathname, body })
      try {
        return json(200, await route(body))
      } catch (err) {
        if (err instanceof MockActionError) {
          return json(err.status, { error: err.code, message: err.message })
        }
        return json(500, { error: 'internal' })
      }
    }
    const name = /^\/v1\/actions\/([^/]+)$/.exec(url.pathname)?.[1]
    if (init?.method !== 'POST' || name === undefined) return json(404, { error: 'not_found' })
    const handler = this.#handlers.get(name)
    if (handler === undefined) return json(404, { error: 'unknown_action' })
    const body = typeof init.body === 'string' ? init.body : '{}'
    const parsed = handler.contract.input.safeParse(JSON.parse(body))
    if (!parsed.success) return json(400, { error: 'invalid_input', issues: parsed.error.issues })
    this.calls.push({ action: name, input: parsed.data })
    try {
      return json(200, { output: await handler.run(parsed.data) })
    } catch (err) {
      if (err instanceof MockActionError) {
        return json(err.status, { error: err.code, message: err.message })
      }
      return json(500, { error: 'action_failed' })
    }
  }

  /** The WebSocket class to give a CoreClient; its sockets connect to this mock. */
  get WebSocket(): WebSocketFactory {
    return socketClassFor(this)
  }

  /** A client wired to this mock. */
  client(opts: Partial<Omit<CoreClientOptions, 'fetch' | 'WebSocket'>> = {}): CoreClient {
    return new CoreClient({
      baseUrl: 'http://core.test',
      token: this.token,
      fetch: this.fetch,
      WebSocket: this.WebSocket,
      ...opts,
    })
  }

  /** @internal */
  accept(socket: MockSocket, protocols: readonly string[]): boolean {
    const ok =
      !this.#down &&
      protocols.includes(EVENTS_PROTOCOL) &&
      protocols.includes(`bearer.${this.token}`)
    if (ok) this.#sockets.add(socket)
    return ok
  }

  /** @internal */
  forget(socket: MockSocket): void {
    this.#sockets.delete(socket)
  }

  /** @internal */
  retainedFor(patterns: readonly string[]): Retained[] {
    return [...this.#retained.values()]
      .filter((r) => patterns.some((p) => topicMatches(p, r.topic)))
      .sort((a, b) => a.seq - b.seq)
  }
}

const socketClassFor = (core: MockCore): WebSocketFactory =>
  class extends MockSocket {
    constructor(url: string, protocols: string[]) {
      super(core, url, protocols)
    }
  }

class MockSocket implements WebSocketLike {
  readyState = 0
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev: unknown) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  readonly #core: MockCore
  readonly #topics = new Set<string>()

  constructor(core: MockCore, _url: string, protocols: string[]) {
    this.#core = core
    const accepted = core.accept(this, protocols)
    // Like a real socket, nothing happens until the current task is done.
    queueMicrotask(() => {
      if (!accepted) {
        this.readyState = 3
        this.onerror?.({})
        this.onclose?.({ code: 1006 })
        return
      }
      this.readyState = 1
      this.onopen?.({})
    })
  }

  send(data: string): void {
    const msg = JSON.parse(data) as { type: string; topics: string[] }
    if (msg.type === 'unsubscribe') {
      for (const t of msg.topics) this.#topics.delete(t)
      return
    }
    const fresh = msg.topics.filter((t) => !this.#topics.has(t))
    for (const t of fresh) this.#topics.add(t)
    this.#push({ type: 'subscribed', topics: [...this.#topics] })
    for (const r of this.#core.retainedFor(fresh)) this.deliver(r, true)
  }

  close(): void {
    this.drop()
  }

  /** @internal */
  deliver(message: Retained, retained: boolean): void {
    if (![...this.#topics].some((p) => topicMatches(p, message.topic))) return
    this.#push({ type: 'event', ...message, ...(retained ? { retained } : {}) })
  }

  /** @internal */
  drop(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.#core.forget(this)
    queueMicrotask(() => {
      this.onclose?.({ code: 1001 })
    })
  }

  #push(message: object): void {
    const data = JSON.stringify(message)
    queueMicrotask(() => {
      if (this.readyState === 1) this.onmessage?.({ data })
    })
  }
}
