// Delivers bus events to code that runs on them (ADR-0026, #156): the plugins' listeners now,
// and the automations (#109) through the same `subscribe`. Each subscriber gets its own bounded
// FIFO queue, drained one event at a time in publish order, under its time limit and core's
// stop. The bus callback only queues, so `emit` returns as fast as before and no subscriber code
// runs in the emitter's stack. At most once and in memory: no outbox and no retries.
//
// Logs carry the subscriber, the topic and an error's name, never a payload or a cause's chain.
import { abortable, timedOut } from '../abort.ts'
import type { Logger } from '../log.ts'
import type { BusEvent, EventBus } from './bus.ts'
import { MAX_DEPTH } from './cause.ts'

/** Events that may wait per subscriber; when full, the oldest is dropped. */
export const MAX_WAITING = 100
/** Failures in a row that pause a subscriber, and for how long. */
export const MAX_FAILURES = 10
export const PAUSE_MS = 10 * 60_000
/** At most one warning a minute per subscriber about dropped or too-deep events. */
export const WARN_EVERY_MS = 60_000
/** The longest a timed-out run is waited for before the next event starts. */
const MAX_GRACE_MS = 5_000

export interface Subscriber {
  /** Whose code runs: a plugin's id, or "core" for core's own (#109's automations). */
  readonly owner: string
  /** Which of its subscribers this is, for logs and causes, like "<plugin>:<topic>". */
  readonly name: string
  /** Exact topics, aliases already resolved; no wildcards. */
  readonly topics: readonly string[]
  readonly timeoutMs: number
  /**
   * Handles one event. `signal` aborts at the time limit and when core stops; the queue stops
   * waiting for it then. A throw is logged and the event dropped for this subscriber.
   */
  run(event: BusEvent, signal: AbortSignal): Promise<void>
}

interface Queue {
  readonly sub: Subscriber
  readonly waiting: BusEvent[]
  running: boolean
  failures: number
  /** Until when (ms since the epoch) it is paused; events that arrive meanwhile are dropped. */
  pausedUntil: number
  dropped: number
  lastDropWarn: number
  lastDepthWarn: number
  unsubscribe: () => void
}

export class Delivery {
  readonly #bus: EventBus
  readonly #log: Logger
  readonly #retained: (topic: string) => boolean
  readonly #now: () => number
  readonly #stop = new AbortController()
  readonly #queues = new Set<Queue>()

  constructor(deps: {
    bus: EventBus
    log: Logger
    /** Whether a topic is retained: a newer event of one replaces a waiting older one. */
    retained: (topic: string) => boolean
    /** The clock, in ms; pauses and warnings are timestamps, never timers. */
    now?: () => number
  }) {
    this.#bus = deps.bus
    this.#log = deps.log
    this.#retained = deps.retained
    this.#now = deps.now ?? Date.now
  }

  /** Starts delivering `sub`'s topics to it; answers what stops it. */
  subscribe(sub: Subscriber): () => void {
    if (this.#stop.signal.aborted) return () => undefined
    const queue: Queue = {
      sub,
      waiting: [],
      running: false,
      failures: 0,
      pausedUntil: 0,
      dropped: 0,
      lastDropWarn: -Infinity,
      lastDepthWarn: -Infinity,
      unsubscribe: () => undefined,
    }
    queue.unsubscribe = this.#bus.subscribe(sub.topics, (event) => {
      this.#enqueue(queue, event)
    })
    this.#queues.add(queue)
    return () => {
      queue.unsubscribe()
      queue.waiting.length = 0
      this.#queues.delete(queue)
    }
  }

  /**
   * Stops delivery for good: no more events queue, waiting ones are dropped, and a running one's
   * signal aborts. Holds no timer, so nothing here keeps the process alive.
   */
  stop(): void {
    this.#stop.abort(new Error('core is stopping'))
    for (const queue of this.#queues) {
      queue.unsubscribe()
      queue.waiting.length = 0
    }
    this.#queues.clear()
  }

  /** Settles once no subscriber has an event waiting or running (for tests). */
  async idle(): Promise<void> {
    const busy = () => [...this.#queues].some((q) => q.running || q.waiting.length > 0)
    while (busy()) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  /** The bus callback, in the emitter's stack: it only queues, and never throws. */
  #enqueue(queue: Queue, event: BusEvent): void {
    if (this.#stop.signal.aborted) return
    const now = this.#now()
    const { owner, name } = queue.sub
    if ((event.cause?.depth ?? 0) >= MAX_DEPTH) {
      if (now - queue.lastDepthWarn >= WARN_EVERY_MS) {
        queue.lastDepthWarn = now
        this.#log.warn(
          { plugin: owner, listener: name, topic: event.topic, depth: MAX_DEPTH },
          'event not delivered: its chain is too deep (a loop?)',
        )
      }
      return
    }
    if (now < queue.pausedUntil) return
    if (this.#retained(event.topic)) {
      // A retained topic's newer event replaces a waiting one: only the latest state matters.
      const older = queue.waiting.findIndex((e) => e.topic === event.topic)
      if (older !== -1) queue.waiting.splice(older, 1)
    }
    queue.waiting.push(event)
    if (queue.waiting.length > MAX_WAITING) {
      queue.waiting.shift()
      queue.dropped += 1
      if (now - queue.lastDropWarn >= WARN_EVERY_MS) {
        queue.lastDropWarn = now
        this.#log.warn(
          { plugin: owner, listener: name, dropped: queue.dropped, waiting: MAX_WAITING },
          'events dropped: the listener is behind',
        )
        queue.dropped = 0
      }
    }
    if (!queue.running) {
      queue.running = true
      // Next turn of the event loop, after the emitter's own code has gone on.
      setImmediate(() => {
        void this.#drain(queue)
      })
    }
  }

  async #drain(queue: Queue): Promise<void> {
    try {
      while (!this.#stop.signal.aborted && this.#queues.has(queue)) {
        const event = queue.waiting.shift()
        if (event === undefined) break
        await this.#runOne(queue, event)
      }
    } catch (err) {
      // #runOne never throws; this keeps a bug here from becoming an unhandled rejection.
      this.#log.error({ listener: queue.sub.name, error: (err as Error).name }, 'delivery failed')
    } finally {
      queue.running = false
    }
  }

  /** Runs one event; never throws. */
  async #runOne(queue: Queue, event: BusEvent): Promise<void> {
    const { sub } = queue
    let signal = this.#stop.signal
    let running: Promise<void> | undefined
    try {
      signal = AbortSignal.any([AbortSignal.timeout(sub.timeoutMs), this.#stop.signal])
      running = sub.run(event, signal)
      await abortable(running, signal)
      queue.failures = 0
    } catch (err) {
      if (this.#stop.signal.aborted) return
      queue.failures += 1
      // Past its time limit, a run that ignores its signal gets as long again (5 s at most) to
      // end before the next event starts, so events stay one at a time when they can.
      const late = timedOut(signal) && running !== undefined
      const ended = late ? await this.#settles(running, sub.timeoutMs) : true
      // The error's name only: its message could quote the payload.
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn(
        {
          plugin: sub.owner,
          listener: sub.name,
          topic: event.topic,
          error,
          timeout: late,
          ...(ended ? {} : { stillRunning: true }),
        },
        'listener failed; the event is dropped for it',
      )
      if (queue.failures >= MAX_FAILURES) {
        queue.failures = 0
        queue.pausedUntil = this.#now() + PAUSE_MS
        queue.waiting.length = 0
        this.#log.warn(
          {
            plugin: sub.owner,
            listener: sub.name,
            failures: MAX_FAILURES,
            minutes: PAUSE_MS / 60_000,
          },
          'listener paused after failing in a row',
        )
      }
    }
  }

  /** Whether `run` settles within `ms` (5 s at most), or before core stops. */
  async #settles(run: Promise<void> | undefined, ms: number): Promise<boolean> {
    const grace = AbortSignal.any([
      AbortSignal.timeout(Math.min(ms, MAX_GRACE_MS)),
      this.#stop.signal,
    ])
    try {
      await abortable(
        (run ?? Promise.resolve()).catch(() => undefined),
        grace,
      )
      return true
    } catch {
      return false
    }
  }
}
