// Reading the data catalog (#106): pure functions over the plugins' definitions (their masters'
// `knows.data`) and core's own entries. No route, no prompt and no door reads it yet: consent by
// class (#112) is the first reader, and Silas's memory takes its class default from here
// (ADR-0076 decision 6).
import { DATA_CLASSES, type DataClass, type DataEntry, type PluginManifest } from '@silas/sdk'
import { CORE_DATA } from '../db/schema/data-catalog.ts'

/** What these functions read of a plugin: its id and master. A PluginDef is one. */
export interface CatalogPlugin {
  readonly manifest: Pick<PluginManifest, 'id' | 'master'>
}

/** The id that names core's own entries (a reserved plugin id). */
export const CORE_PORTAL = 'core'

/** A portal's entries: core's for `core`, else its master's `knows.data`; none when unknown. */
export function entriesOf(plugins: readonly CatalogPlugin[], portal: string): readonly DataEntry[] {
  if (portal === CORE_PORTAL) return CORE_DATA
  return plugins.find((p) => p.manifest.id === portal)?.manifest.master?.knows?.data ?? []
}

/** Each class once, least to most sensitive (DATA_CLASSES' order). */
const inOrder = (entries: readonly DataEntry[]): DataClass[] =>
  DATA_CLASSES.filter((c) => entries.some((e) => e.class === c))

/** The classes of a portal's data, each once, least to most sensitive; none when unknown. */
export const classesOf = (plugins: readonly CatalogPlugin[], portal: string): DataClass[] =>
  inOrder(entriesOf(plugins, portal))

/** The most sensitive class of a portal's data; null when it has no entries. */
export const mostSensitiveOf = (
  plugins: readonly CatalogPlugin[],
  portal: string,
): DataClass | null => classesOf(plugins, portal).at(-1) ?? null

/**
 * The classes an action's result carries: those of every entry whose `readBy` names it, each
 * once, least to most sensitive. It takes the action's current name: resolve an alias first.
 * Empty for an action no entry names.
 */
export function actionClasses(plugins: readonly CatalogPlugin[], action: string): DataClass[] {
  const all = [CORE_DATA, ...plugins.map((p) => p.manifest.master?.knows?.data ?? [])].flat()
  return inOrder(all.filter((e) => e.readBy.includes(action)))
}

/** The classes a memory fact takes by default: a fact is text, so never media, activity or secret. */
export const FACT_DEFAULT_CLASSES = ['general', 'health', 'finance'] as const
export type FactDefaultClass = (typeof FACT_DEFAULT_CLASSES)[number]

/**
 * The class a fact filed under `portal` defaults to (ADR-0076 decision 6): the most sensitive of
 * general, health and finance that the portal's data has; `general` for a portal with none of
 * them, an unknown one and general facts. The memory store's `classOf` (wire/assistant.ts).
 */
export function memoryClassDefault(
  plugins: readonly CatalogPlugin[],
  portal: string,
): FactDefaultClass {
  const classes = classesOf(plugins, portal)
  return FACT_DEFAULT_CLASSES.findLast((c) => classes.includes(c)) ?? 'general'
}
