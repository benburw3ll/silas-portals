// `cli plugins list|enable|disable` (#201): the compiled-in portals and their switches in this
// data home, the same ones the hub's Portals page shows. The command line only writes the
// setting, safe while core runs (it never takes core's home lock); a running core sees it and
// restarts by itself a few seconds later, and a stopped one applies it when it next starts.
import type { PluginDef } from '@silas/sdk'
import { stat } from 'node:fs/promises'
import type { Config } from '../config.ts'
import { resolvePaths } from '../paths.ts'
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
