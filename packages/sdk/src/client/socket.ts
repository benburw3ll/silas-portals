// One WebSocket to core's /v1/events per window, shared by every subscription in it. It
// connects on the first subscription, re-subscribes after every reconnect (core may restart),
// and backs off with jitter while core is down. See apps/core/src/http/routes/events.ts.

export const EVENTS_PROTOCOL = 'silas.v1'

/** The close code core sends when it revokes the socket's token (#75): no reconnect follows. */
export const REVOKED_CLOSE = 4401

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
  /** Null for a paired browser: its cookie goes with the upgrade, the browser's own doing. */
  readonly #token: string | null
  readonly #WebSocket: WebSocketFactory
  readonly #retry: RetryOptions
  readonly #listeners = new Map<string, Set<Listener>>()
  readonly #statusListeners = new Set<(status: ConnectionStatus) => void>()
  /**
   * The last value of each topic core retains, as this socket last heard it. Core replays retained
   * values only for patterns new to the socket, so a listener that joins a pattern already
   * subscribed gets them from here.
   */
  readonly #retained = new Map<string, { event: EventMessage; stamp: number }>()
  /**
   * Each listener's last event per topic, by its stamp (core's seq, else its time): a new pattern
   * makes core replay its retained values to every pattern they match, so a listener that already
   * had one would get it twice.
   */
  readonly #seen = new Map<Listener, Map<string, number>>()
  #socket: WebSocketLike | null = null
  #status: ConnectionStatus = 'idle'
  #attempt = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false

  constructor(url: string, token: string | null, WebSocket: WebSocketFactory, retry: RetryOptions) {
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
    } else if (this.#socket?.readyState === OPEN) {
      // While not open, the subscribe onopen sends brings core's replay to every listener.
      this.#replay(pattern, listener)
    }
    set.add(listener)
    if (this.#socket === null && !this.#closed && this.#timer === undefined) this.#connect()
    return () => {
      const current = this.#listeners.get(pattern)
      if (current === undefined) return
      current.delete(listener)
      this.#seen.delete(listener)
      if (current.size === 0) {
        this.#listeners.delete(pattern)
        this.#send({ type: 'unsubscribe', topics: [pattern] })
        // A topic no pattern matches any more is no longer heard, so its value would go stale.
        const patterns = [...this.#listeners.keys()]
        for (const topic of [...this.#retained.keys()]) {
          if (!patterns.some((p) => topicMatches(p, topic))) this.#retained.delete(topic)
        }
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
      socket = new this.#WebSocket(
        this.#url,
        this.#token === null ? [EVENTS_PROTOCOL] : [EVENTS_PROTOCOL, `bearer.${this.#token}`],
      )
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
    socket.onclose = (ev) => {
      if (this.#socket !== socket) return
      this.#socket = null
      // The next socket's subscribe brings core's replay afresh.
      this.#retained.clear()
      // A restarted core counts its seq afresh.
      this.#seen.clear()
      // Core revoked the token (#75): another try would only fail, and count against the lockout.
      if ((ev as { code?: unknown } | null)?.code === REVOKED_CLOSE) {
        this.#closed = true
        this.#setStatus('offline')
        return
      }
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
    const stamp = typeof msg.seq === 'number' ? msg.seq : event.at.getTime()
    if (event.retained || this.#retained.has(event.topic)) {
      this.#retained.set(event.topic, { event, stamp })
    }
    for (const [pattern, listeners] of this.#listeners) {
      if (!topicMatches(pattern, event.topic)) continue
      for (const listener of listeners) this.#deliver(listener, event, stamp)
    }
  }

  /** Hands a listener an event, but a retained replay only when it hasn't had that one yet. */
  #deliver(listener: Listener, event: EventMessage, stamp: number): void {
    let seen = this.#seen.get(listener)
    if (seen === undefined) {
      seen = new Map()
      this.#seen.set(listener, seen)
    }
    if (event.retained && (seen.get(event.topic) ?? -Infinity) >= stamp) return
    seen.set(event.topic, stamp)
    listener(event)
  }

  /** Gives a listener that joined `pattern` late the retained values core won't replay to it. */
  #replay(pattern: string, listener: Listener): void {
    const events = [...this.#retained.values()].filter((r) => topicMatches(pattern, r.event.topic))
    if (events.length === 0) return
    // Later, as core's replay would arrive, and only while the listener is still there.
    queueMicrotask(() => {
      for (const { event, stamp } of events) {
        if (this.#listeners.get(pattern)?.has(listener) !== true) return
        this.#deliver(listener, { ...event, retained: true }, stamp)
      }
    })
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
  /** Core's running count of events, which a retained replay keeps. */
  seq?: number
}

const isEvent = (m: unknown): m is WireEvent =>
  typeof m === 'object' &&
  m !== null &&
  (m as { type?: unknown }).type === 'event' &&
  typeof (m as { topic?: unknown }).topic === 'string' &&
  typeof (m as { at?: unknown }).at === 'string'
