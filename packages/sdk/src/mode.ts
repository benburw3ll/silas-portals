// A plugin's mode (ADR-0012). A plugin that replaces a v0.1 widget starts in "shadow": it
// re-imports v0.1's files read-only, and core refuses its writes, exports and AI calls. "write"
// is after its cutover. Every other plugin is always in "write".
import type { PluginManifest } from './manifest.ts'

export const PLUGIN_MODES = ['shadow', 'write'] as const
export type PluginMode = (typeof PLUGIN_MODES)[number]

/** The mode a plugin has until one is saved for it. */
export const defaultMode = (manifest: PluginManifest): PluginMode =>
  manifest.replaces === undefined ? 'write' : 'shadow'
