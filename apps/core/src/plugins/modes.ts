// Each plugin's mode (ADR-0012): "shadow" until a plugin that replaces a v0.1 widget is cut over,
// then "write". Saved as a `settings` row (owner = the plugin's id, key "mode") by
// `cli plugins mode`, and read once when core starts, so a change needs a restart.
import { defaultMode, PLUGIN_MODES, type PluginDef, type PluginMode } from '@widgetbutler/sdk'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

const KEY = 'mode'
const Saved = z.enum(PLUGIN_MODES)

export class PluginModes {
  readonly #modes: ReadonlyMap<string, PluginMode>
  readonly #plugins: readonly PluginDef[]

  private constructor(plugins: readonly PluginDef[], modes: ReadonlyMap<string, PluginMode>) {
    this.#plugins = plugins
    this.#modes = modes
  }

  /** Every plugin's default mode, with nothing saved: for tests and cores without a database. */
  static defaults(plugins: readonly PluginDef[]): PluginModes {
    return new PluginModes(plugins, new Map())
  }

  static async open(db: Db, plugins: readonly PluginDef[]): Promise<PluginModes> {
    const saved = new Map<string, PluginMode>()
    for (const p of plugins) {
      if (p.manifest.replaces === undefined) continue
      const mode = await readMode(db, p.manifest.id)
      if (mode !== null) saved.set(p.manifest.id, mode)
    }
    return new PluginModes(plugins, saved)
  }

  /** The plugin's mode; "write" for ids that aren't plugins (core, legacy, the assistant). */
  get(id: string): PluginMode {
    const plugin = this.#plugins.find((p) => p.manifest.id === id)
    if (plugin === undefined) return 'write'
    return this.#modes.get(id) ?? defaultMode(plugin.manifest)
  }

  /** The plugins that replace a v0.1 widget, with their modes. */
  replacing(): { plugin: PluginDef; mode: PluginMode }[] {
    return this.#plugins
      .filter((p) => p.manifest.replaces !== undefined)
      .map((plugin) => ({ plugin, mode: this.get(plugin.manifest.id) }))
  }

  /** v0.1 actions core must stop bridging: those of every plugin in write mode. */
  hiddenLegacyActions(): ReadonlySet<string> {
    return new Set(
      this.replacing()
        .filter((r) => r.mode === 'write')
        .flatMap((r) => r.plugin.manifest.replaces?.actions ?? []),
    )
  }
}

/** The saved mode, or null when none is saved (or what's saved isn't a mode). */
export async function readMode(db: Db, id: string): Promise<PluginMode | null> {
  const [row] = await db.orm
    .select()
    .from(settings)
    .where(and(eq(settings.owner, id), eq(settings.key, KEY)))
  const parsed = Saved.safeParse(row?.value)
  return parsed.success ? parsed.data : null
}

export async function saveMode(db: Db, id: string, mode: PluginMode, at = new Date()) {
  const updatedAt = at.toISOString()
  await db.orm
    .insert(settings)
    .values({ owner: id, key: KEY, value: mode, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value: mode, updatedAt } })
}
