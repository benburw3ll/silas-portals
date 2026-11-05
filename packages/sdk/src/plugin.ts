import type { ActionImpl } from './action.ts'
import type { AlertDef } from './alert.ts'
import type { CommandDef } from './command.ts'
import type { EventContract } from './event.ts'
import type { JobDef } from './job.ts'
import type { PluginManifest } from './manifest.ts'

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
  /** Folder of the plugin's drizzle-kit migrations (tables named "<id>_..."), if it has tables. */
  readonly migrations: URL | null
}

export function definePlugin(def: {
  manifest: PluginManifest
  actions?: readonly ActionImpl[]
  events?: readonly EventContract[]
  jobs?: readonly JobDef[]
  commands?: readonly CommandDef[]
  alerts?: readonly AlertDef[]
  migrations?: URL
}): PluginDef {
  return {
    manifest: def.manifest,
    actions: def.actions ?? [],
    events: def.events ?? [],
    jobs: def.jobs ?? [],
    commands: def.commands ?? [],
    alerts: def.alerts ?? [],
    migrations: def.migrations ?? null,
  }
}
