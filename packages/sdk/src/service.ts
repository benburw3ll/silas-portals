// A portal's long-lived service (ADR-0034): code that runs for as long as the portal is on and
// core runs, such as the Echo's Matter bridge on the home network. Core calls `start` once, after
// the portal loaded and its migrations ran, and only when the home's own switch turned the
// portal on (never from SILAS_DEV_PLUGINS alone); it calls the handle's `stop` when core stops,
// before the database closes, and waits SERVICE_STOP_TIMEOUT_MS at most. A `start` that throws
// is logged with the plugin's id and the error's name, the portal reports failing (an
// ActionError's message is the cause), and core keeps running.
//
// The context carries a job's cause, one step deep ("service:<id>"), never the owner's: nothing
// a service does stands in for the owner's click, so a write it calls answers `needs_ok`, and
// neither it nor what it calls gets AI. A service is a listener on the network, so `pnpm check`
// and core refuse one in a portal not on SERVICE_PORTALS.
import type { PluginContext } from './context.ts'

/** How long core waits for every service's `stop()` together before closing the database. */
export const SERVICE_STOP_TIMEOUT_MS = 2_000

/** A portal allowed a service, and the ADR that allows it. */
export interface ServicePortal {
  readonly id: string
  readonly adr: string
}

/**
 * The portals that may have a service. A new one needs its own ADR first: a service is how a
 * portal listens on the network (ADR-0034, decision 4). Frozen, so no code can add to it.
 */
export const SERVICE_PORTALS: readonly ServicePortal[] = Object.freeze([
  Object.freeze({ id: 'echo', adr: 'ADR-0034' }),
])

/** Whether a portal may have a service (SERVICE_PORTALS). */
export const mayRunService = (id: string): boolean => SERVICE_PORTALS.some((p) => p.id === id)

/** What a started service hands back. Core calls `stop()` once, when core stops. */
export interface ServiceHandle {
  /**
   * Ends the service: every socket it opened is closed when this settles. The context's signal
   * is already aborted by then, so `ctx.call` and `ctx.loopback` refuse; `ctx.secrets` and
   * `ctx.db` still write, so the last state lands before the database closes.
   */
  stop: () => Promise<void> | void
}

/** `definePlugin({ service })`: one per portal. Tests call `start` and `stop` themselves. */
export interface PortalService {
  /**
   * Starts the service. `signal` aborts when core stops, also while `start` still runs; then
   * core still calls the handle's `stop()` once `start` returns one.
   */
  start: (ctx: PluginContext, signal: AbortSignal) => Promise<ServiceHandle> | ServiceHandle
}
