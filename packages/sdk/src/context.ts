import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite'
import type { z } from 'zod'
import type { PluginAi } from './ai.ts'
import type { PluginAlerts } from './alert.ts'
import type { PluginBlobs } from './blobs.ts'
import type { EventContract } from './event.ts'
import type { PluginExports } from './exports.ts'
import type { PluginLoopback } from './loopback.ts'
import type { PluginMode } from './mode.ts'
import type { OwnerInfo } from './profile.ts'
import type { PluginSecrets } from './secrets.ts'

/**
 * Core's SQLite database, through Drizzle. A plugin uses only its own tables, named "<id>_..."
 * (ADR-0012), defined in its server/schema.ts and created by its migrations.
 */
export type PluginDb = NodeSQLiteDatabase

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
  /** Claude, priced and capped. Calls are aborted along with `signal`. Refused in shadow mode. */
  readonly ai: PluginAi
  /** The database, for this plugin's own tables. */
  readonly db: PluginDb
  /**
   * Readable copies in the owner's export folders, if the owner set any (ADR-0013); otherwise
   * writes go nowhere. Writing is refused in shadow mode.
   */
  readonly exports: PluginExports
  /**
   * The plugin's own secrets ("tokens" is stored as "<id>.tokens"), encrypted in core's store.
   * Changing them is refused in shadow mode, so a rotating token has one owner (ADR-0016).
   */
  readonly secrets: PluginSecrets
  /** The plugin's own image files in the data home, named by their SHA-256 (ADR-0016). */
  readonly blobs: PluginBlobs
  /**
   * A one-time OAuth callback on a port the manifest declares in `callbackPorts` (ADR-0016).
   * Refused in shadow mode.
   */
  readonly loopback: PluginLoopback
  /**
   * The plugin's own alerts, sent to the owner over Telegram (ADR-0015). In shadow mode raise
   * sends nothing: v0.1 still alerts until the cutover.
   */
  readonly alerts: PluginAlerts
  /**
   * "shadow" until a plugin that replaces a v0.1 widget is cut over, then "write" (ADR-0012).
   * In shadow, core refuses the plugin's actions marked `mutates` and its AI calls; read v0.1's
   * files and write nothing v0.1 owns. Fixed while core runs.
   */
  mode(): PluginMode
  /**
   * Core's data home, for reading files that tools outside core leave there, like the Claude
   * statusline's claude-limits.json; null only in tests that don't give one. Keep the plugin's
   * own data in its tables, ctx.blobs and ctx.secrets.
   */
  readonly dataHome: string | null
  /**
   * The v0.1 checkout, while v0.1 still runs beside core, for importers and shadow mode;
   * null when it isn't set. Read its files only: v0.1 owns them until a plugin's cutover.
   */
  readonly legacyRoot: string | null
  /**
   * v0.1's Documents folder, where its widgets keep their logs and journals, while a legacy root
   * is set; null otherwise. For shadow imports: read only (ADR-0013).
   */
  readonly legacyDocuments: string | null
}

export type ActionContext = PluginContext

export interface JobContext extends PluginContext {
  /** The scheduled time this run is for; earlier than now() when it is catching up. */
  readonly scheduledFor: Date
}
