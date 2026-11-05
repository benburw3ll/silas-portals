// `cli plugins list`: the compiled-in plugins core loads with this configuration.
import type { PluginDef } from '@widgetbutler/sdk'
import type { Config } from '../config.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'

export interface PluginRow {
  id: string
  name: string
  /** Why it may break without notice (an unofficial API), if it might. */
  experimental: string | null
}

export function listPlugins(config: Config, plugins: readonly PluginDef[] = PLUGINS): PluginRow[] {
  return plugins
    .filter((p) => config.devPlugins || p.manifest.devOnly !== true)
    .map((p) => ({
      id: p.manifest.id,
      name: p.manifest.name,
      experimental: p.manifest.experimental ?? null,
    }))
}
