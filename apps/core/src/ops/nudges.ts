// `cli nudges list|on|off` (#145, ADR-0033): each nudge with its switch, lock and next start, and
// a nudge's switch, the same value PATCH /v1/masters/<id> changes. Only the owner runs these; the
// running core's `core.nudges` job reads a change at its next minute.
import { ownerOf, QUALIFIED_NAME, type PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import type { Config } from '../config.ts'
import { nudgeViews, type NudgeView } from '../http/routes/nudges.ts'
import { MasterStore } from '../masters/masters.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { ProfileStore } from '../profile/store.ts'
import { CliError, withDatabase } from './database.ts'
import { setMaster } from './masters.ts'

export function listNudges(
  config: Config,
  plugins: readonly PluginDef[] = PLUGINS,
  now = new Date(),
): Promise<NudgeView[]> {
  return withDatabase(config, async (db) => {
    const on = await new PortalSwitches(db, plugins, config.devPlugins).on()
    const profile = await ProfileStore.open(db, pino({ level: 'silent' }))
    const masters = await MasterStore.open(db)
    return nudgeViews({
      db,
      plugins: () => on,
      masters,
      timeZone: () => profile.timeZone(),
      now: () => now,
    })
  })
}

/** Switches one nudge on or off in its portal master's values. */
export async function switchNudge(
  config: Config,
  name: string,
  on: boolean,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<void> {
  // A nudge's name only ("<plugin>.<name>"), so this can't reach its lock or room.
  if (!QUALIFIED_NAME.test(name)) throw new CliError(`"${name}" isn't a nudge's name.`)
  await setMaster(config, ownerOf(name), [`nudge.${name}=${on ? 'on' : 'off'}`], plugins)
}

/** One nudge as a line for the terminal: its switch, its lock and room, its next start. */
export function formatNudge(v: NudgeView): string {
  const lock = v.lockStep ? `  lock ${v.lock.on ? 'on' : 'off'}, room ${v.lock.room ?? 'none'}` : ''
  const next = v.next === null ? '' : `  next ${v.next.day} ${v.next.time}`
  return `${v.name}=${v.on ? 'on' : 'off'}${lock}${next}  (${v.title})`
}
