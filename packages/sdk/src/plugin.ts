import type { ActionImpl } from './action.ts'
import type { AlertDef } from './alert.ts'
import type { AutomationDef } from './automation.ts'
import type { CommandDef, IncomingFile, IncomingPhoto } from './command.ts'
import type { PluginContext } from './context.ts'
import type { EventContract } from './event.ts'
import type { GlanceHook } from './glance.ts'
import type { JobDef } from './job.ts'
import type { ListenerDef } from './listener.ts'
import type { PluginManifest } from './manifest.ts'
import type { PortalService } from './service.ts'
import type { PortalStatusHook } from './status.ts'
import type { PortalTimeline } from './timeline.ts'

/**
 * Everything a plugin brings to core. Plugins are compiled in: scripts/gen-plugins.ts lists
 * each plugins/<id>/server/index.ts, whose default export is one of these.
 */
export interface PluginDef {
  readonly manifest: PluginManifest
  readonly actions: readonly ActionImpl[]
  readonly events: readonly EventContract[]
  readonly jobs: readonly JobDef[]
  /** Telegram commands (ADR-0014), answered without the assistant. */
  readonly commands: readonly CommandDef[]
  /** Alerts (ADR-0015), which core sends over Telegram and whose buttons come back here. */
  readonly alerts: readonly AlertDef[]
  /**
   * Code core runs after one of the plugin's own events or one in its manifest's `listens` is
   * published (ADR-0026, #156), one event at a time per listener.
   */
  readonly listeners: readonly ListenerDef[]
  /**
   * Default automations (#109), ids "<id>.<name>": off until the owner switches them on. Each
   * spec names only the plugin's own events, alerts and actions, or its manifest's `listens`
   * and `uses`.
   */
  readonly automations: readonly AutomationDef[]
  /** Folder of the plugin's drizzle-kit migrations (tables named "<id>_..."), if it has tables. */
  readonly migrations: URL | null
  /** Words from the owner's data that mean this portal (see `PortalTerms`), if it has any. */
  readonly terms: PortalTerms | null
  /** The portal master's hooks (ADR-0025), if it has a master. */
  readonly knows: PortalKnows | null
  /**
   * Whether the portal is ready, needs setup (with the step) or is failing (with the cause), from
   * what it stored (#206). Core reads none as ready; `pnpm check` asks every plugin for one.
   */
  readonly status: PortalStatusHook | null
  /**
   * The payload of each glance view its manifest's `scene` declares (#388), in that view's shape,
   * within GLANCE_TIMEOUT_MS; core cuts its text and serves it as a bounded projection.
   */
  readonly glance: GlanceHook | null
  /**
   * What the portal runs for as long as it is on and core runs (ADR-0034), if anything. Only a
   * portal on SERVICE_PORTALS may have one (`pnpm check`).
   */
  readonly service: PortalService | null
  /**
   * Keeps a photo a door got (ADR-0041): core hands it every photo it fetched, before any claim,
   * and its failure changes nothing else. Only a portal whose purpose is keeping photos has one.
   */
  readonly keepPhoto: PhotoKeeper | null
  /**
   * Keeps a video or another file a door got (ADR-0078): core hands it every one it fetched. Only
   * a portal on FILE_KEEPERS has one; without one, core doesn't fetch such files at all.
   */
  readonly keepFile: FileKeeper | null
  /**
   * The timeline's backfill (#105, ADR-0086): rewrites the portal's timeline rows from its own
   * tables. `pnpm check` asks for one exactly when the master declares a metric or an event kind.
   */
  readonly timeline: PortalTimeline | null
}

/**
 * Keeps one video or file from a door (ADR-0078), within KEEP_FILE_TIMEOUT_MS: store it with
 * ctx.blobs and the portal's own tables, never open it. No AI. The string it returns is the one
 * line the door answers with ("Saved to Files."); the first keeper's line wins.
 */
export type FileKeeper = (file: IncomingFile, ctx: PluginContext) => Promise<string>

/** How long a portal's keepFile may take with one file: up to 25 MB written twice. */
export const KEEP_FILE_TIMEOUT_MS = 30_000

/**
 * The portals that may keep every video and file the owner sends (ADR-0078): such a portal holds
 * whatever the owner sends, so another one needs its own ADR first (`pnpm check`).
 */
export const FILE_KEEPERS: readonly string[] = Object.freeze(['photos'])

/**
 * Keeps one photo from a door (ADR-0041), within KEEP_PHOTO_TIMEOUT_MS: store it with ctx.blobs
 * and the portal's own tables. No AI, and nothing it returns reaches the owner.
 */
export type PhotoKeeper = (photo: IncomingPhoto, ctx: PluginContext) => Promise<void>

/** How long a portal's keepPhoto may take with one photo. */
export const KEEP_PHOTO_TIMEOUT_MS = 10_000

/**
 * The portals that may keep every door photo (ADR-0041): such a portal sees the owner's progress
 * photos and every photo meant for Silas, so another one needs its own ADR first (`pnpm check`).
 */
export const PHOTO_KEEPERS: readonly string[] = Object.freeze(['photos'])

/**
 * A portal master's hooks (ADR-0025). Each has MASTER_HOOK_TIMEOUT_MS: one that is late or fails
 * is left out, and core logs the plugin's id only, never what it returned. Deterministic: no AI
 * (core refuses it) and only the plugin's own tables.
 */
export interface PortalKnows {
  /**
   * One line on the owner's `day` (YYYY-MM-DD, their time zone), at most MAX_DAILY_LINE_CHARS,
   * or null when there is nothing to say. Silas reads it in the user turn of a message that
   * touches the portal.
   */
  dailyLine: (day: string, ctx: PluginContext) => Promise<string | null> | string | null
  /**
   * The exact daily lines that mean "nothing that day", such as "No camera events." (#1452):
   * `/day` counts a portal that gave one as having had nothing, and never lists the line. A
   * portal whose `dailyLine` answers null on an empty day needs none.
   */
  emptyLines?: readonly string[]
  /**
   * Whether the owner's goal for one of the master's `wants` is met on `day`: `want` names the
   * field and carries the owner's value for it (never "no goal": core asks only about set goals).
   * Null for a want that is a setting and not a goal, so Silas hears neither "met" nor "not yet".
   */
  met?: (
    want: { name: string; value: unknown },
    day: string,
    ctx: PluginContext,
  ) => Promise<boolean | null> | boolean | null
  /**
   * Whether one of the owner's goals of an `ownerGoals` nudge (ADR-0094) is done on `day`, the
   * nudge's own day (YYYY-MM-DD, turned at its `dayTurnsAt`): true when done (a dodge at the goal's
   * time, or the run resolves), false when not yet (its run starts), null when the portal has no
   * such item (no run starts). `goal.key` is the goal's key, the portal's own item id. Core asks
   * it at each goal's time; without it a goal reads as not yet done.
   */
  goalMet?: (
    goal: { nudge: string; key: string },
    day: string,
    ctx: PluginContext,
  ) => Promise<boolean | null> | boolean | null
  /**
   * Whether the owner used the portal on `day` (#513): any entry, check or log the portal keeps
   * for that day, from its own tables. Core asks it only for a master with `learns.quiet`, to
   * notice a portal used most days that has gone quiet.
   */
  active?: (day: string, ctx: PluginContext) => Promise<boolean> | boolean
  /**
   * The owner's name for a timeline subject of the portal's (ADR-0095), such as a habit's name
   * for its id: `entry` is the catalog entry ("<id>.<name>"). Null for one it no longer knows,
   * and then Silas says nothing about it. Core asks it only to word a notice, keeps no answer and
   * logs none.
   */
  subjectLabel?: (
    entry: string,
    subject: string,
    ctx: PluginContext,
  ) => Promise<string | null> | string | null
  /**
   * The text of one of the master's nudges at the moment its message step is sent (#780): a
   * string to send it (light Markdown; core cuts a longer one than MAX_NUDGE_TEXT_CHARS at a line
   * end), `''` when there is nothing to say now (the step is skipped and the ladder goes on), or
   * null for the nudge's declared `text`. `run` names the nudge, its key and its day. A hook that
   * is late or fails sends the declared text. Deterministic, from the portal's own tables, never
   * AI (core refuses it), and never a value that names the owner.
   */
  nudgeText?: (
    run: { nudge: string; key: string; day: string },
    ctx: PluginContext,
  ) => Promise<string | null> | string | null
}

/**
 * Words from the owner's data that mean this portal, such as room names or habit names and their
 * aliases: a message with one of them gets this portal's tools (#140). Core asks once, keeps them
 * in memory, and asks again after the plugin emits its "<id>.updated" event. Read the plugin's
 * own data only: no AI and no network. Core never logs them.
 */
export type PortalTerms = (ctx: PluginContext) => Promise<readonly string[]> | readonly string[]

export function definePlugin(def: {
  manifest: PluginManifest
  actions?: readonly ActionImpl[]
  events?: readonly EventContract[]
  jobs?: readonly JobDef[]
  commands?: readonly CommandDef[]
  alerts?: readonly AlertDef[]
  listeners?: readonly ListenerDef[]
  automations?: readonly AutomationDef[]
  migrations?: URL
  terms?: PortalTerms
  knows?: PortalKnows
  status?: PortalStatusHook
  glance?: GlanceHook
  service?: PortalService
  keepPhoto?: PhotoKeeper
  keepFile?: FileKeeper
  timeline?: PortalTimeline
}): PluginDef {
  return {
    manifest: def.manifest,
    actions: def.actions ?? [],
    events: def.events ?? [],
    jobs: def.jobs ?? [],
    commands: def.commands ?? [],
    alerts: def.alerts ?? [],
    listeners: def.listeners ?? [],
    automations: def.automations ?? [],
    migrations: def.migrations ?? null,
    terms: def.terms ?? null,
    knows: def.knows ?? null,
    status: def.status ?? null,
    glance: def.glance ?? null,
    service: def.service ?? null,
    keepPhoto: def.keepPhoto ?? null,
    keepFile: def.keepFile ?? null,
    timeline: def.timeline ?? null,
  }
}
