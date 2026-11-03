import type { z } from 'zod'
import type { PluginAi } from './ai.ts'
import type { EventContract } from './event.ts'
import type { OwnerInfo } from './profile.ts'

/**
 * Structured logging. Log ids, counts and durations, never user content: no journal text,
 * messages, meal names, weights or other personal values.
 */
export interface PluginLogger {
  debug(obj: object, msg?: string): void
  info(obj: object, msg?: string): void
  warn(obj: object, msg?: string): void
  error(obj: object, msg?: string): void
}

/** What core hands a plugin's actions and jobs. */
export interface PluginContext {
  /** Already tagged with the plugin id. */
  readonly log: PluginLogger
  /** Aborted when the call times out or core stops; pass it on to fetch() and the like. */
  readonly signal: AbortSignal
  /** The current time. Use it instead of new Date() so tests can fake the clock. */
  now(): Date
  /** The owner's name, time zone and units, as they are now (they can change at any time). */
  owner(): OwnerInfo
  /** The owner's calendar day (YYYY-MM-DD) at `at`, now by default: the key for daily records. */
  dayOf(at?: Date): string
  /** Publishes one of this plugin's own events. The payload is checked against its schema. */
  emit<P extends z.ZodType>(event: EventContract<P>, payload: z.input<P>): void
  /** Claude, priced and capped. Calls are aborted along with `signal`. */
  readonly ai: PluginAi
  /**
   * The v0.1 checkout, while v0.1 still runs beside core, for importers and shadow mode;
   * null when it isn't set. Read its files only: v0.1 owns them until a plugin's cutover.
   */
  readonly legacyRoot: string | null
}

export type ActionContext = PluginContext

export interface JobContext extends PluginContext {
  /** The scheduled time this run is for; earlier than now() when it is catching up. */
  readonly scheduledFor: Date
}
