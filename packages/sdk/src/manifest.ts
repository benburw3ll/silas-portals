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
  /** Examples and fixtures: only loaded when core runs with WIDGETBUTLER_DEV_PLUGINS=1. */
  devOnly?: boolean
}

export function defineManifest(manifest: PluginManifest): PluginManifest {
  if (!PLUGIN_ID.test(manifest.id)) {
    throw new Error(
      `Plugin id "${manifest.id}" must be lowercase words joined by "-", like "weight" or "hue-lights".`,
    )
  }
  return manifest
}
