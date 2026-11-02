import type { ActionImpl } from './action.ts'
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
  /** Folder of the plugin's drizzle-kit migrations (tables named "<id>_..."), if it has tables. */
  readonly migrations: URL | null
}

export function definePlugin(def: {
  manifest: PluginManifest
  actions?: readonly ActionImpl[]
  events?: readonly EventContract[]
  jobs?: readonly JobDef[]
  migrations?: URL
}): PluginDef {
  return {
    manifest: def.manifest,
    actions: def.actions ?? [],
    events: def.events ?? [],
    jobs: def.jobs ?? [],
    migrations: def.migrations ?? null,
  }
}
