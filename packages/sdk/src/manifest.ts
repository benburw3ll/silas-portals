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
  /**
   * The v0.1 widget this plugin takes over (ADR-0012). Such a plugin starts in "shadow" mode
   * until `cli plugins mode <id> write` cuts it over. In write mode core stops bridging
   * `actions` (v0.1's hub action names, like "weight_log"), and the assistant answers the
   * `widget`'s area from this plugin.
   */
  replaces?: LegacyWidget
  /**
   * Fixed loopback ports for OAuth callbacks (`ctx.loopback`, ADR-0016), such as 8767 for
   * WHOOP's registered redirect URI. Each port belongs to one plugin; 8765 and 8766 are v0.1's.
   */
  callbackPorts?: readonly number[]
  /**
   * Set when the plugin depends on something unofficial that can break without notice (Ring's
   * private API): one sentence on why, shown wherever plugins are listed.
   */
  experimental?: string
}

export interface LegacyWidget {
  /** v0.1's widget key ("weight"): its folder, its hub routes and the assistant's area. */
  widget: string
  /** v0.1's hub actions for that widget, which this plugin's native actions replace. */
  actions: readonly string[]
}

export function defineManifest(manifest: PluginManifest): PluginManifest {
  if (!PLUGIN_ID.test(manifest.id)) {
    throw new Error(
      `Plugin id "${manifest.id}" must be lowercase words joined by "-", like "weight" or "hue-lights".`,
    )
  }
  return manifest
}
