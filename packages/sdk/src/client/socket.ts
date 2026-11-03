// One WebSocket to core's /v1/events per window, shared by every subscription in it. It
// connects on the first subscription, re-subscribes after every reconnect (core may restart),
// and backs off with jitter while core is down. See apps/core/src/http/routes/events.ts.

export const EVENTS_PROTOCOL = 'widgetbutler.v1'

/** The slice of the browser WebSocket this uses, so tests can pass a fake. */
export interface WebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: ((ev: unknown) => void) | null
  onerror: ((ev: unknown) => void) | null
}
export type WebSocketFactory = new (url: string, protocols: string[]) => WebSocketLike

/**
 * idle: nothing subscribed yet, so no socket. connecting: the first attempt. open: events
 * flow. offline: the connection was lost (or never made) and is being retried.
 */
export type ConnectionStatus = 'idle' | 'connecting' | 'open' | 'offline'

export interface EventMessage {
  topic: string
  payload: unknown
  /** When core published it. */
  at: Date
  /** Replayed on subscribe: the last value, not a new event. */
  retained: boolean
}

export interface RetryOptions {
  minMs: number
  maxMs: number
}

const OPEN = 1

/** A topic pattern as core reads it: "*", "<plugin>.*" or an exact topic. */
export const topicMatches = (pattern: string, topic: string): boolean =>
  pattern === '*' ||
  pattern === topic ||
  (pattern.endsWith('.*') && topic.startsWith(pattern.slice(0, -1)))

type Listener = (message: EventMessage) => void

export class EventSocket {
  readonly #url: string
  readonly #token: string
  readonly #WebSocket: WebSocketFactory
  readonly #retry: RetryOptions
  readonly #listeners = new Map<string, Set<Listener>>()
  readonly #statusListeners = new Set<(status: ConnectionStatus) => void>()
  #socket: WebSocketLike | null = null
  #status: ConnectionStatus = 'idle'
  #attempt = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false

  constructor(url: string, token: string, WebSocket: WebSocketFactory, retry: RetryOptions) {
    this.#url = url
    this.#token = token
    this.#WebSocket = WebSocket
    this.#retry = retry
  }

  get status(): ConnectionStatus {
    return this.#status
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.#statusListeners.add(listener)
    return () => {
      this.#statusListeners.delete(listener)
    }
  }

  /** Listens to a topic or pattern; the returned function stops it. */
  subscribe(pattern: string, listener: Listener): () => void {
    let set = this.#listeners.get(pattern)
    if (set === undefined) {
      set = new Set()
      this.#listeners.set(pattern, set)
      this.#send({ type: 'subscribe', topics: [pattern] })
    }
    set.add(listener)
    if (this.#socket === null && !this.#closed && this.#timer === undefined) this.#connect()
    return () => {
      const current = this.#listeners.get(pattern)
      if (current === undefined) return
      current.delete(listener)
      if (current.size === 0) {
        this.#listeners.delete(pattern)
        this.#send({ type: 'unsubscribe', topics: [pattern] })
      }
    }
  }

  /** Closes for good: no more reconnects. */
  close(): void {
    this.#closed = true
    clearTimeout(this.#timer)
    this.#timer = undefined
    const socket = this.#socket
    this.#socket = null
    socket?.close(1000, 'closed')
    this.#setStatus('idle')
  }

  #connect(): void {
    this.#timer = undefined
    this.#setStatus(this.#attempt === 0 ? 'connecting' : 'offline')
    let socket: WebSocketLike
    try {
      socket = new this.#WebSocket(this.#url, [EVENTS_PROTOCOL, `bearer.${this.#token}`])
    } catch {
      this.#scheduleReconnect()
      return
    }
    this.#socket = socket
    socket.onopen = () => {
      this.#attempt = 0
      this.#setStatus('open')
      const topics = [...this.#listeners.keys()]
      if (topics.length > 0) this.#send({ type: 'subscribe', topics })
    }
    socket.onmessage = (ev) => {
      this.#receive(ev.data)
    }
    socket.onerror = () => {
      // A close always follows; reconnecting happens there.
    }
    socket.onclose = () => {
      if (this.#socket !== socket) return
      this.#socket = null
      if (!this.#closed) this.#scheduleReconnect()
    }
  }

  #scheduleReconnect(): void {
    this.#setStatus('offline')
    const ceiling = Math.min(this.#retry.maxMs, this.#retry.minMs * 2 ** this.#attempt)
    this.#attempt++
    // Half fixed, half random, so many windows don't all retry at the same moment.
    const delay = ceiling / 2 + Math.random() * (ceiling / 2)
    this.#timer = setTimeout(() => {
      this.#connect()
    }, delay)
  }

  #send(message: { type: 'subscribe' | 'unsubscribe'; topics: string[] }): void {
    // While not open, there is nothing to tell: onopen sends the full list.
    if (this.#socket?.readyState === OPEN) this.#socket.send(JSON.stringify(message))
  }

  #receive(data: unknown): void {
    if (typeof data !== 'string') return
    let msg: unknown
    try {
      msg = JSON.parse(data)
    } catch {
      return
    }
    if (!isEvent(msg)) return
    const event: EventMessage = {
      topic: msg.topic,
      payload: msg.payload,
      at: new Date(msg.at),
      retained: msg.retained === true,
    }
    for (const [pattern, listeners] of this.#listeners) {
      if (!topicMatches(pattern, event.topic)) continue
      for (const listener of listeners) listener(event)
    }
  }

  #setStatus(status: ConnectionStatus): void {
    if (status === this.#status) return
    this.#status = status
    for (const listener of this.#statusListeners) listener(status)
  }
}

interface WireEvent {
  type: 'event'
  topic: string
  payload: unknown
  at: string
  retained?: boolean
}

const isEvent = (m: unknown): m is WireEvent =>
  typeof m === 'object' &&
  m !== null &&
  (m as { type?: unknown }).type === 'event' &&
  typeof (m as { topic?: unknown }).topic === 'string' &&
  typeof (m as { at?: unknown }).at === 'string'
