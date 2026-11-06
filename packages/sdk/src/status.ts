// A portal's state (#206): ready, needs setup with the one step to take, or failing with a
// cause. Every portal reports it the same way through one hook, `definePlugin({ status })`, so
// `cli doctor`, the hub and Silas read one answer: a portal that needs setup offers Silas no
// tools, and Silas says what to set up instead.
import { ActionError } from './action.ts'
import type { PluginContext } from './context.ts'

export const PORTAL_STATES = ['ready', 'needs-setup', 'failing'] as const
export type PortalStateName = (typeof PORTAL_STATES)[number]

/**
 * - `ready`: it works, or would, as far as its stored state says.
 * - `needs-setup`: the owner has a step to take first: `step` says it in one short sentence,
 *   such as "Store the bridge with `cli secrets set hue.bridge`."
 * - `failing`: it is set up, but doesn't work now: `cause` says why, in one short sentence.
 * Both texts reach the owner and Silas: no personal values, no tokens, no URLs with keys.
 */
export type PortalStatus =
  { state: 'ready' } | { state: 'needs-setup'; step: string } | { state: 'failing'; cause: string }

/** The longest step or cause; core cuts a longer one. */
export const MAX_STATUS_TEXT_CHARS = 140
/** How long the hook may take, like `terms` and the master's hooks: a late one counts as failing. */
export const STATUS_TIMEOUT_MS = 1_000

/**
 * The hook. Cheap: it derives the state from what the portal stored (its secrets, its tables,
 * what its last job saw), never from the network. Core asks at most every few seconds, and again
 * after the portal emits "<id>.updated". A hook that throws `NotSetUpError` reports needs-setup
 * with its step, so it can share the code its actions use to open their connection.
 */
export type PortalStatusHook = (ctx: PluginContext) => Promise<PortalStatus> | PortalStatus

export const READY: PortalStatus = Object.freeze({ state: 'ready' })
export const needsSetup = (step: string): PortalStatus => ({ state: 'needs-setup', step })
export const failing = (cause: string): PortalStatus => ({ state: 'failing', cause })

/** The error code every portal uses for "not set up" (#206). */
export const NOT_SET_UP = 'not_set_up'

/**
 * An action that can't run until the owner sets the portal up. Its message is the one step to
 * take, as the status hook says it; callers get `{ error: "not_set_up", message: step }` (503).
 */
export class NotSetUpError extends ActionError {
  /** The one step that sets the portal up. */
  readonly step: string

  constructor(step: string) {
    super(NOT_SET_UP, step, 503)
    this.step = step
  }
}

/** One line, within MAX_STATUS_TEXT_CHARS; null when there is nothing left. */
function line(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const one = text.replace(/\s+/g, ' ').trim()
  if (one === '') return null
  return one.length <= MAX_STATUS_TEXT_CHARS ? one : one.slice(0, MAX_STATUS_TEXT_CHARS - 1) + '…'
}

/**
 * What a hook answered, made safe to show: one line each, cut to the limit. Null for an answer
 * that isn't a status (an unknown state, a missing or empty step or cause).
 */
export function cleanStatus(raw: unknown): PortalStatus | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as { state?: unknown; step?: unknown; cause?: unknown }
  if (r.state === 'ready') return READY
  if (r.state === 'needs-setup') {
    const step = line(r.step)
    return step === null ? null : needsSetup(step)
  }
  if (r.state === 'failing') {
    const cause = line(r.cause)
    return cause === null ? null : failing(cause)
  }
  return null
}

/** A status in a few words, for logs and lists: "ready", "needs setup: …", "failing: …". */
export function describeStatus(s: PortalStatus): string {
  if (s.state === 'ready') return 'ready'
  return s.state === 'needs-setup' ? `needs setup: ${s.step}` : `failing: ${s.cause}`
}
