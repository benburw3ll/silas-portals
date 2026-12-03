import type { BatchItem, BatchResponse } from 'drizzle-orm/batch'
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite'
import type { z } from 'zod'
import type { PluginAi } from './ai.ts'
import type { PluginAlerts } from './alert.ts'
import type { PluginBlobs } from './blobs.ts'
import type { PluginBrowser } from './browser.ts'
import type { EventContract } from './event.ts'
import type { PluginExports } from './exports.ts'
import type { PluginLoopback } from './loopback.ts'
import type { PluginMemory } from './memory.ts'
import type { PluginNudges } from './nudge.ts'
import type { OwnerInfo } from './profile.ts'
import type { PluginProposals } from './proposals.ts'
import type { PluginSecrets } from './secrets.ts'
import type { PluginTimeline } from './timeline.ts'

/**
 * Core's SQLite database, through Drizzle. A plugin uses only its own tables, named "<id>_..."
 * (ADR-0012), defined in its server/schema.ts and created by its migrations.
 *
 * Every call is awaited: `await ctx.db.select()...`, never `.all()`, `.get()`, `.run()` or
 * `.values()`, and no `ctx.db.transaction(...)` (ADR-0020 rule 10; `pnpm check` refuses them).
 * Writes that must land together go through `batch`.
 */
export type PluginDb = Omit<NodeSQLiteDatabase, 'transaction'> & {
  /**
   * Runs built statements in order in one transaction: all of them land, or none. Answers each
   * statement's result in order (rows for selects and `.returning()`). The shape libSQL and D1
   * offer as `db.batch`. A batch is built before it runs, so a write that depends on a read
   * carries its own guard (a `WHERE` or an `ON CONFLICT`).
   */
  batch<T extends readonly BatchItem<'sqlite'>[]>(statements: T): Promise<BatchResponse<T>>
}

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

/**
 * Who started the call a context serves (ADR-0067 decision 7): `owner` for an action call over
 * the owner's HTTP door at the top of its chain (a press in a body), `silas` for a tool call in a
 * message to Silas (a write there has already passed `may` and Run), and `other` for everything
 * else: a job, a listener, a hook, a Telegram command, an automation, a nudge and another
 * portal's `ctx.call`.
 */
export type StartedBy = 'owner' | 'silas' | 'other'

/** What core hands a plugin's actions and jobs. */
export interface PluginContext {
  /** Already tagged with the plugin id. */
  readonly log: PluginLogger
  /**
   * Who started the call this context serves. A portal that writes to an outside account refuses
   * anything but `owner` and `silas`, and records which it was (ADR-0067).
   */
  readonly startedBy: StartedBy
  /** Aborted when the call times out or core stops; pass it on to fetch() and the like. */
  readonly signal: AbortSignal
  /** The current time. Use it instead of new Date() so tests can fake the clock. */
  now(): Date
  /** The owner's name, time zone and units, as they are now (they can change at any time). */
  owner(): OwnerInfo
  /** The owner's calendar day (YYYY-MM-DD) at `at`, now by default: the key for daily records. */
  dayOf(at?: Date): string
  /**
   * The portal's own wants (ADR-0025, #683): the owner's values over the shipped "no goal", read
   * afresh on each call, so a value changed in the hub shows on the next one. `{}` for a portal
   * without wants; never another portal's. Never log a want's value.
   */
  wants(): Promise<Record<string, unknown>>
  /** Publishes one of this plugin's own events. The payload is checked against its schema. */
  emit<P extends z.ZodType>(event: EventContract<P>, payload: z.input<P>): void
  /**
   * Drops one of this plugin's own retained events from core's bus, so no widget, listener or
   * automation that asks later gets it (ADR-0036 decision 4: a sense's "Delete everything").
   * Throws for an event that isn't the plugin's own, as `emit` does.
   */
  dropRetained(event: EventContract): void
  /**
   * Calls another portal's action, one the manifest lists in `uses` (ADR-0026, #157), and
   * answers its output, already checked against the target's contract. Pass `opts.output`, the
   * caller's own zod schema, to parse and type it: never import the other plugin's contract.
   *
   * Throws for a name not in `uses` (a bug, as with `emit`), and `ActionError` with the target's
   * code and status when it refuses or fails: `portal_off` (409) when it is switched off, `loop`
   * past the depth limit, `needs_ok` for a write the owner hasn't asked for, `timeout` when time
   * runs out. The call ends with this context's `signal`.
   */
  call(name: string, input: object): Promise<unknown>
  call<O extends z.ZodType>(name: string, input: object, opts: { output: O }): Promise<z.output<O>>
  /**
   * Hands core work that runs after this code has answered (ADR-0079): a cart fill that
   * outlasts a Telegram turn. Only from an action's context, a Telegram command's or an alert
   * button's, and only once that code answers without throwing (work handed over by a call
   * that then fails never starts). `run` gets a
   * context of its own: the same portal and the same chain one call deeper, so it may act in the
   * owner's browser exactly when the call could, and may never place (it is no press); a fresh
   * `signal` that ends after `timeoutMs` (the action's own `timeoutMs` when not given, at most
   * MAX_AFTER_MS) or when core stops, never with the caller's turn. Core logs how it ended and
   * keeps it out of every turn; what it tells the owner is the portal's own alert. Throws when
   * called from a job or a listener, and from work that was itself handed over.
   */
  after(run: (ctx: PluginContext) => Promise<void>, opts?: { timeoutMs?: number }): void
  /** Claude, priced and capped. Calls are aborted along with `signal`. */
  readonly ai: PluginAi
  /** The database, for this plugin's own tables. */
  readonly db: PluginDb
  /**
   * Readable copies in the owner's export folders, if the owner set any (ADR-0013); otherwise
   * writes go nowhere.
   */
  readonly exports: PluginExports
  /**
   * The plugin's own secrets ("tokens" is stored as "<id>.tokens"), encrypted in core's store
   * (ADR-0016).
   */
  readonly secrets: PluginSecrets
  /** The plugin's own image files in the data home, named by their SHA-256 (ADR-0016). */
  readonly blobs: PluginBlobs
  /** A one-time OAuth callback on a port the manifest declares in `callbackPorts` (ADR-0016). */
  readonly loopback: PluginLoopback
  /**
   * Signed-in pages on the hosts the manifest declares in `browserHosts`, fetched by the owner's
   * own browser once they linked it (ADR-0051). The HTML is the caller's alone: never store it.
   */
  readonly browser: PluginBrowser
  /** The plugin's own alerts, sent to the owner over Telegram (ADR-0015). */
  readonly alerts: PluginAlerts
  /** Suggestions for the owner's inbox (#148): nothing applies until the owner approves. */
  readonly proposals: PluginProposals
  /**
   * The portal's own memory facts (#151), read-only; empty unless its master learns memory. A
   * fact is suggested through `proposals` (kind `memory`), never written here.
   */
  readonly memory: PluginMemory
  /** Starts the portal's own nudges when something happens (#525, ADR-0033). */
  readonly nudges: PluginNudges
  /**
   * The portal's own rows on the shared timeline (#105, ADR-0086): numbers per owner day and
   * moments, each declared in the master's `knows.data`. Rewrite a day whole from your own tables
   * in the action or job that changed them (`rewriteDay`); reads see only the portal's own rows.
   */
  readonly timeline: PluginTimeline
  /**
   * Core's data home, for files a plugin writes outside its tables, like the Amazon portal's
   * skeleton files under logs\; null only in tests that don't give one. Keep the plugin's own
   * data in its tables, ctx.blobs and ctx.secrets.
   */
  readonly dataHome: string | null
  /**
   * The id of the automation whose run made this call (ADR-0068 decision 2), or null for every
   * other call: a door, Silas, a job, a listener, a nudge and another portal's `ctx.call`, also
   * inside an automation's chain. Core sets it; a portal reads it to tell a rule's change from
   * the owner's own.
   */
  readonly automation: string | null
}

/** The longest `ctx.after` work may run. */
export const MAX_AFTER_MS = 15 * 60_000

export type ActionContext = PluginContext

export interface JobContext extends PluginContext {
  /** The scheduled time this run is for; earlier than now() when it is catching up. */
  readonly scheduledFor: Date
}
