import { PLUGIN_ID } from './names.ts'

/** The plugin API this SDK implements. Core refuses plugins built for another one. */
export const SDK_API_VERSION = 1

export interface PluginManifest {
  /** Stable id: the prefix of every action, event and job name, and of the plugin's tables. */
  id: string
  /** Display name. */
  name: string
  /** The plugin's own version (SemVer). */
  version: string
  /** One sentence on what it does. */
  description: string
  apiVersion: number
  /**
   * Examples and half-finished portals: off in a home until switched on there (the hub, or
   * `cli plugins enable <id>`), and on by default when core runs with SILAS_DEV_PLUGINS=1.
   */
  devOnly?: boolean
  /**
   * Fixed loopback ports for OAuth callbacks (`ctx.loopback`, ADR-0016), such as 8767 for
   * WHOOP's registered redirect URI. Each port belongs to one plugin.
   */
  callbackPorts?: readonly number[]
  /**
   * Set when the plugin depends on something unofficial that can break without notice (Ring's
   * private API): one sentence on why, shown wherever plugins are listed.
   */
  experimental?: string
}

export function defineManifest(manifest: PluginManifest): PluginManifest {
  if (!PLUGIN_ID.test(manifest.id)) {
    throw new Error(
      `Plugin id "${manifest.id}" must be lowercase words joined by "-", like "weight" or "hue-lights".`,
    )
  }
  return manifest
}
