// `cli plugins list` and `cli plugins mode <id> shadow|write` (ADR-0012). A plugin that replaces
// a v0.1 widget is cut over by switching it to write mode: core then allows its writes, exports
// and AI calls, stops bridging the v0.1 actions it replaces, and the assistant answers its area
// from core. Core reads modes when it starts, so restart the shell after a change.
import type { PluginDef, PluginMode } from '@widgetbutler/sdk'
import { pino } from 'pino'
import { AssistantStore } from '../assistant/store.ts'
import type { Config } from '../config.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginModes, saveMode } from '../plugins/modes.ts'
import { ProfileStore } from '../profile/store.ts'
import { dayKey } from '../time.ts'
import { CliError, withDatabase } from './database.ts'

export interface PluginRow {
  id: string
  name: string
  /** The v0.1 widget it replaces, if any. */
  replaces: string | null
  mode: PluginMode
}

const loaded = (config: Config, plugins: readonly PluginDef[]) =>
  plugins.filter((p) => config.devPlugins || p.manifest.devOnly !== true)

export function listPlugins(config: Config, plugins: readonly PluginDef[] = PLUGINS) {
  const list = loaded(config, plugins)
  return withDatabase(config, async (db) => {
    const modes = await PluginModes.open(db, list)
    return list.map((p): PluginRow => ({
      id: p.manifest.id,
      name: p.manifest.name,
      replaces: p.manifest.replaces?.widget ?? null,
      mode: modes.get(p.manifest.id),
    }))
  })
}

export async function setPluginMode(
  config: Config,
  id: string,
  mode: PluginMode,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<PluginRow> {
  const plugin = loaded(config, plugins).find((p) => p.manifest.id === id)
  if (plugin === undefined) throw new CliError(`No plugin "${id}". "cli plugins list" lists them.`)
  const { replaces } = plugin.manifest
  if (replaces === undefined) {
    throw new CliError(`"${id}" replaces no v0.1 widget, so it is always in write mode.`)
  }
  const log = pino({ level: 'silent' })
  await withDatabase(config, async (db) => {
    await saveMode(db, id, mode)
    // The assistant answers the widget's area from whichever side owns its data.
    const profile = await ProfileStore.open(db, log)
    const store = await AssistantStore.open(db, log, () => dayKey(new Date(), profile.timeZone()))
    const side = mode === 'write' ? 'core' : 'legacy'
    await store.update({ areas: { ...store.get().areas, [replaces.widget]: side } })
  })
  return { id, name: plugin.manifest.name, replaces: replaces.widget, mode }
}
