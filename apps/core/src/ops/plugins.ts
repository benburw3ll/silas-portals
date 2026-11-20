// `cli plugins list|enable|disable|folder` (#201, ADR-0041): the compiled-in portals and their switches in this
// data home, the same ones the hub's Portals page shows. The command line only writes the
// setting, safe while core runs (it never takes core's home lock); a running core sees it and
// restarts by itself a few seconds later, and a stopped one applies it when it next starts.
import type { PluginDef } from '@silas/sdk'
import { randomUUID } from 'node:crypto'
import { rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { Config } from '../config.ts'
import { resolvePaths } from '../paths.ts'
import { readPortalFolders, writePortalFolder } from '../plugins/folders.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import {
  portalStates,
  PortalSwitchError,
  PortalSwitches,
  type PortalState,
} from '../plugins/switches.ts'
import { CliError, withDatabase } from './database.ts'

/** Every compiled-in portal with its switch; before core's first start, each one's default. */
export async function listPlugins(
  config: Config,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<PortalState[]> {
  const created = await stat(resolvePaths(config.home).db).then(
    () => true,
    () => false,
  )
  if (!created) return portalStates(plugins, new Map(), config.devPlugins)
  return withDatabase(config, (db) => new PortalSwitches(db, plugins, config.devPlugins).list())
}

/** Switches portals on or off for this home; each id is checked before any is switched. */
export function switchPlugins(
  config: Config,
  ids: readonly string[],
  on: boolean,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<PortalState[]> {
  return withDatabase(config, async (db) => {
    const switches = new PortalSwitches(db, plugins, config.devPlugins)
    try {
      for (const id of ids) switches.portal(id)
      const states: PortalState[] = []
      for (const id of new Set(ids)) states.push(await switches.set(id, on))
      return states
    } catch (err) {
      if (!(err instanceof PortalSwitchError)) throw err
      throw new CliError(
        err.code === 'unknown' ? `${err.message} "cli plugins list" lists them.` : err.message,
      )
    }
  })
}

/** One portal as a line for the terminal, and its experimental note under it. */
export function formatPlugin(p: PortalState): string[] {
  return [
    `${p.id.padEnd(12)} ${(p.on ? 'on' : 'off').padEnd(4)}${p.name}${p.devOnly ? '  (dev only)' : ''}`,
    ...(p.experimental === null ? [] : [`${''.padEnd(17)}experimental: ${p.experimental}`]),
  ]
}

/**
 * `cli plugins folder <id> [<folder> | --clear]` (ADR-0041): shows a portal's own folder, or sets
 * or clears it. Only the owner runs this. The folder must exist, be writable and lie outside the
 * data home; it is never created here. A running core uses it from the portal's next write.
 */
export function pluginFolder(
  config: Config,
  id: string,
  arg: string | undefined,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<string | null> {
  if (!plugins.some((p) => p.manifest.id === id)) {
    return Promise.reject(new CliError(`No portal "${id}". "cli plugins list" lists them.`))
  }
  return withDatabase(config, async (db) => {
    if (arg === undefined) return (await readPortalFolders(db))[id] ?? null
    if (arg === '--clear') {
      await writePortalFolder(db, id, null)
      return null
    }
    if (!isAbsolute(arg)) throw new CliError(`Give the folder's full path, like D:\\Pictures.`)
    const folder = resolve(arg)
    // Outside only when the path climbs out (its first part is ".."), never a folder whose name
    // merely starts with two dots, such as "..copies" inside the home.
    const inside = (parent: string, child: string) => {
      const rel = relative(resolve(parent), child)
      return rel === '' || (rel.split(/[\\/]/)[0] !== '..' && !isAbsolute(rel))
    }
    if (inside(config.home, folder) || inside(folder, config.home)) {
      throw new CliError('Pick a folder outside the data home, and not one that holds it.')
    }
    const s = await stat(folder).catch(() => null)
    if (!s?.isDirectory()) {
      throw new CliError(`${folder} isn't a folder: create it first (or plug the disk in).`)
    }
    const probe = join(folder, `.silas-portals-probe-${randomUUID().slice(0, 8)}.tmp`)
    try {
      await writeFile(probe, '', { flag: 'wx' })
    } catch (err) {
      throw new CliError(
        `Can't write to ${folder}: ${err instanceof Error ? err.message : String(err)}`,
      )
    } finally {
      await rm(probe, { force: true })
    }
    await writePortalFolder(db, id, folder)
    return folder
  })
}
