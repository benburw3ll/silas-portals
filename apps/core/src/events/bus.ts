// In-process publish/subscribe for plugin events; /v1/events streams them to widgets. A retained
// topic keeps its latest event, so a widget that subscribes later gets the current state at once.
import type { Logger } from '../log.ts'
import type { Cause } from './cause.ts'

export interface BusEvent {
  topic: string
  payload: unknown
  /** When it was published (ISO). */
  at: string
  /** Goes up by one per event, so a client can tell which of two events is newer. */
  seq: number
  /**
   * Why it was published (ADR-0026), for delivery's depth limit. Core's only: the /v1/events
   * stream sends topic, payload, at and seq, never this.
   */
  cause?: Cause
}

export type Listener = (event: BusEvent) => void

/** "*" (everything), "<plugin>.*" (one plugin's events) or an exact topic. */
export const TOPIC_PATTERN = /^(\*|[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.(\*|[a-z][a-zA-Z0-9_]*))$/

export function matches(pattern: string, topic: string): boolean {
  if (pattern === '*') return true
  if (pattern.endsWith('.*')) return topic.startsWith(pattern.slice(0, -1))
  return pattern === topic
}

interface Subscription {
  patterns: readonly string[]
  listener: Listener
}

export class EventBus {
  readonly #log: Logger
  readonly #now: () => Date
  readonly #retained = new Map<string, BusEvent>()
  readonly #subs = new Set<Subscription>()
  readonly #drops = new Set<(topic: string) => void>()
  #seq = 0

  constructor(log: Logger, now: () => Date = () => new Date()) {
    this.#log = log
    this.#now = now
  }

  publish(topic: string, payload: unknown, opts: { retain: boolean; cause?: Cause }): BusEvent {
    const event: BusEvent = { topic, payload, at: this.#now().toISOString(), seq: ++this.#seq }
    if (opts.cause !== undefined) event.cause = opts.cause
    if (opts.retain) this.#retained.set(topic, event)
    for (const sub of this.#subs) {
      if (!sub.patterns.some((p) => matches(p, topic))) continue
      // One broken subscriber must not stop the others or the publisher.
      try {
        sub.listener(event)
      } catch (err) {
        this.#log.error({ err, topic }, 'event listener failed')
      }
    }
    return event
  }

  /** Calls `listener` for each event matching any pattern; returns the unsubscribe function. */
  subscribe(patterns: readonly string[], listener: Listener): () => void {
    const sub = { patterns, listener }
    this.#subs.add(sub)
    return () => {
      this.#subs.delete(sub)
    }
  }

  /**
   * Forgets a retained topic's latest event, so a later subscriber gets none for it (ADR-0036
   * decision 4: a sense's "Delete everything"), and tells `onDrop`'s listeners, which keep a copy
   * of their own. Answers whether one was kept. Nothing is sent to the event subscribers.
   */
  dropRetained(topic: string): boolean {
    const kept = this.#retained.delete(topic)
    for (const listener of this.#drops) {
      try {
        listener(topic)
      } catch (err) {
        this.#log.error({ err, topic }, 'drop listener failed')
      }
    }
    return kept
  }

  /** Calls `listener` with each topic `dropRetained` drops; returns the unsubscribe function. */
  onDrop(listener: (topic: string) => void): () => void {
    this.#drops.add(listener)
    return () => {
      this.#drops.delete(listener)
    }
  }

  /** The retained events matching any pattern, oldest first. */
  retainedFor(patterns: readonly string[]): BusEvent[] {
    return [...this.#retained.values()]
      .filter((e) => patterns.some((p) => matches(p, e.topic)))
      .sort((a, b) => a.seq - b.seq)
  }
}
