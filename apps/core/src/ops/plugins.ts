// `cli plugins list` and `cli plugins mode <id> shadow|write` (ADR-0012). A plugin that replaces
// a v0.1 widget is cut over by switching it to write mode: core then allows its writes, exports
// and AI calls, stops bridging the v0.1 actions it replaces, and the assistant answers its area
// from core. Core reads modes when it starts, so restart the shell after a change.
// `cli plugins export <id> <folder>` runs a cut-over plugin's export job once into <folder>: its
// data rebuilt from the database in v0.1's formats, for a rollback (ADR-0013).
import {
  ActionError,
  type JobContext,
  type PluginAi,
  type PluginDef,
  type PluginMode,
} from '@widgetbutler/sdk'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { pino } from 'pino'
import { AssistantStore } from '../assistant/store.ts'
import { NO_ALERTS } from '../alerts/service.ts'
import type { Config } from '../config.ts'
import { resolvePaths } from '../paths.ts'
import { BlobService } from '../plugins/blobs.ts'
import { ExportService } from '../plugins/exports.ts'
import { unavailable } from '../plugins/host.ts'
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
  /** Why it may break without notice (an unofficial API), if it might. */
  experimental: string | null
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
      experimental: p.manifest.experimental ?? null,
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
    const { areas, tools } = store.get()
    await store.update({
      areas: { ...areas, [replaces.widget]: side },
      tools: carryToolSwitches(plugin, tools, mode),
    })
  })
  return {
    id,
    name: plugin.manifest.name,
    replaces: replaces.widget,
    mode,
    experimental: plugin.manifest.experimental ?? null,
  }
}

/**
 * The assistant's switched-off tools, carried across a cutover: a v0.1 tool the owner switched
 * off ("legacy.hue_mood") switches its native action off too ("hue.mood"), and back on rollback.
 * A v0.1 action "<id>_<name>" maps to "<id>.<name>" when the plugin has that action.
 */
export function carryToolSwitches(
  plugin: PluginDef,
  tools: Readonly<Record<string, false>>,
  mode: PluginMode,
): Record<string, false> {
  const out = { ...tools }
  const { id, replaces } = plugin.manifest
  const native = new Set(plugin.actions.map((a) => a.contract.name))
  for (const legacy of replaces?.actions ?? []) {
    if (!legacy.startsWith(`${id}_`)) continue
    const own = `${id}.${legacy.slice(id.length + 1)}`
    if (!native.has(own)) continue
    const [from, to] = mode === 'write' ? [`legacy.${legacy}`, own] : [own, `legacy.${legacy}`]
    if (tools[from] === false) out[to] = false
  }
  return out
}

/** What an export job reports: one result per folder for each file it wrote. */
export interface ExportReport {
  file: string
  results: string[]
}

const noAi: PluginAi = {
  ask: () => Promise.reject(new ActionError('no_ai', 'An export makes no AI calls.', 409)),
  askJson: () => Promise.reject(new ActionError('no_ai', 'An export makes no AI calls.', 409)),
  usage: () => Promise.reject(new ActionError('no_ai', 'An export makes no AI calls.', 409)),
}

export async function exportPlugin(
  config: Config,
  id: string,
  folder: string,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<ExportReport[]> {
  const plugin = loaded(config, plugins).find((p) => p.manifest.id === id)
  if (plugin === undefined) throw new CliError(`No plugin "${id}". "cli plugins list" lists them.`)
  const job = plugin.jobs.find((j) => j.name === `${id}.export`)
  if (job === undefined) throw new CliError(`"${id}" has no export job (${id}.export).`)
  if (!isAbsolute(folder)) throw new CliError('The folder must be an absolute path.')
  const isDir = await stat(folder).then(
    (s) => s.isDirectory(),
    () => false,
  )
  if (!isDir) throw new CliError(`${folder} is not a folder.`)

  const reports: ExportReport[] = []
  // The job logs one line per file it exported; those are the report. Nothing else is kept.
  const collect = (obj: object) => {
    const o = obj as { file?: unknown; results?: unknown }
    if (Array.isArray(o.results)) {
      reports.push({
        file: typeof o.file === 'string' ? o.file : id,
        results: o.results.map(String),
      })
    }
  }
  const silent = pino({ level: 'silent' })
  await withDatabase(config, async (db) => {
    const profile = await ProfileStore.open(db, silent)
    const now = new Date()
    const ctx: JobContext = {
      log: { debug: collect, info: collect, warn: collect, error: collect },
      signal: AbortSignal.timeout(job.timeoutMs),
      now: () => now,
      owner: () => {
        const { name, timeZone, units } = profile.get()
        return { name, timeZone, units }
      },
      dayOf: (at = now) => dayKey(at, profile.timeZone()),
      emit: () => undefined,
      ai: noAi,
      db: db.orm,
      exports: new ExportService({ folders: () => [folder], log: silent }).forPlugin(
        id,
        plugin.manifest.name,
        'write',
      ),
      // An export reads the plugin's data, photos included; it never needs a secret or sign-in.
      secrets: unavailable('secrets to an export'),
      blobs: new BlobService({ dir: resolvePaths(config.home).blobs, log: silent }).forPlugin(id),
      loopback: unavailable('loopback callbacks to an export'),
      alerts: NO_ALERTS,
      mode: () => 'write',
      dataHome: config.home,
      legacyRoot: config.legacyRoot,
      legacyDocuments: null,
      scheduledFor: now,
    }
    await job.run(ctx)
  })
  return reports
}
