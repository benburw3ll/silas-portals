// Listeners (ADR-0026, #156): a portal's server code that runs when another portal's event (one
// its manifest `listens` to) or one of its own is published. Core delivers each event after
// `emit` has returned, one at a time and in publish order per listener, under a time limit.
import type { PluginContext } from './context.ts'
import { assertQualifiedName } from './names.ts'

/** Like an action's default limit (`DEFAULT_ACTION_TIMEOUT_MS`). */
export const DEFAULT_LISTENER_TIMEOUT_MS = 30_000
/** A listener's time limit is a whole number of ms from 1 up to this (10 minutes, like a job's). */
export const MAX_LISTENER_TIMEOUT_MS = 10 * 60_000

/** Problems with a listener's time limit, for defineListener and core's registry. */
export const listenerTimeoutProblem = (ms: number): string | null =>
  Number.isInteger(ms) && ms >= 1 && ms <= MAX_LISTENER_TIMEOUT_MS
    ? null
    : `timeoutMs must be a whole number of ms from 1 to ${String(MAX_LISTENER_TIMEOUT_MS)}`

/**
 * An event as a listener gets it. `payload` is `unknown`: core checked it against the emitter's
 * contract, and the listener parses it with its own zod schema, never the other plugin's.
 */
export interface ListenerEvent {
  /** The event's topic, "<plugin>.<name>": the one the emitter declares, never an alias. */
  readonly topic: string
  readonly payload: unknown
  /** When it was published (ISO). */
  readonly at: string
  /** Goes up by one per event in core. */
  readonly seq: number
}

/**
 * The context a listener runs with. Its `ctx.ai` always refuses with `ActionError('no_ai')`
 * (ADR-0026: no AI down a chain), and its `emit` carries the event's cause one level deeper.
 */
export type ListenerContext = PluginContext

export interface ListenerDef {
  /**
   * The topic it listens to: one of its own plugin's events, or one in its manifest's `listens`.
   * Exact, no wildcards.
   */
  readonly topic: string
  readonly description: string
  readonly timeoutMs: number
  /**
   * Handles one event. A throw is logged (plugin, topic and the error's name) and that event is
   * dropped, with no retry; ten in a row pause the listener for ten minutes. Tolerate a lost or
   * repeated event: delivery is at most once, in memory.
   */
  run(event: ListenerEvent, ctx: ListenerContext): Promise<void>
}

export function defineListener(def: {
  topic: string
  description: string
  timeoutMs?: number
  run: (event: ListenerEvent, ctx: ListenerContext) => void | Promise<void>
}): ListenerDef {
  assertQualifiedName('Listener topic', def.topic)
  const timeoutMs = def.timeoutMs ?? DEFAULT_LISTENER_TIMEOUT_MS
  const wrong = listenerTimeoutProblem(timeoutMs)
  if (wrong !== null) throw new Error(`Listener on "${def.topic}": ${wrong}.`)
  const { run, ...rest } = def
  return {
    ...rest,
    timeoutMs,
    run: async (event, ctx) => {
      await run(event, ctx)
    },
  }
}
