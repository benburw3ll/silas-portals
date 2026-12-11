// Why an event was published or a call made (ADR-0026, loop safety): the origin, its kind, a
// depth and the chain of listeners (and, with #109, automations) it passed through. A job, an
// HTTP call, a Telegram command, MCP or the assistant starts a fresh cause; every delivery to a
// listener goes one level deeper, and at MAX_DEPTH an event reaches widgets but no listener.
// The cause stays inside core: the /v1/events stream never sends it.
import { randomUUID } from 'node:crypto'
import type { CallVia } from '../plugins/host.ts'

/**
 * An event at this depth reaches the bus (widgets) but no listener; a call past it is refused
 * with `loop` (#157).
 */
export const MAX_DEPTH = 5

/** Where a chain began: a call's `via`, or a job (which has none). */
export type CauseKind = CallVia | 'job'

export interface Cause {
  /** One id per chain, so a warning can name the chain without naming what it carried. */
  readonly origin: string
  readonly kind: CauseKind
  /** 0 where the chain began; one more for each delivery to a listener. */
  readonly depth: number
  /** The listeners it passed through, oldest first, as "<plugin>:<topic>". */
  readonly chain: readonly string[]
}

export const freshCause = (kind: CauseKind): Cause => ({
  origin: randomUUID(),
  kind,
  depth: 0,
  chain: [],
})

/** The cause one level deeper, through `step` (a listener's name). */
export const deeper = (cause: Cause, step: string): Cause => ({
  ...cause,
  depth: cause.depth + 1,
  chain: [...cause.chain, step],
})

/**
 * The cause of a portal's ctx.call (#157): one level deeper, the chain unchanged, since it
 * lists only listeners and automations. A call whose cause is past MAX_DEPTH is refused with
 * `loop`, as an event at MAX_DEPTH reaches no listener: nothing runs deeper than MAX_DEPTH.
 */
export const called = (cause: Cause): Cause => ({ ...cause, depth: cause.depth + 1 })
