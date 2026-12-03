// `cli timeline backfill <id> [--from YYYY-MM-DD] [--to YYYY-MM-DD]` (#105, ADR-0086): runs a
// running portal's timeline backfill again, rewriting its rows from its own tables for the days
// in the range (every day it has without one), as core's start does once. Safe while core runs:
// SQLite takes turns, and each day is rewritten whole in one transaction. No AI and no secrets.
import type { PluginDef, TimelineCount, TimelineRange } from '@silas/sdk'
import { pino } from 'pino'
import type { AiService } from '../ai/service.ts'
import type { Config } from '../config.ts'
import { EventBus } from '../events/bus.ts'
import { PluginHost, unavailable } from '../plugins/host.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { PortalSwitchError, PortalSwitches } from '../plugins/switches.ts'
import { ProfileStore } from '../profile/store.ts'
import { isDayKey } from '../time.ts'
import { TimelineBackfill } from '../timeline/backfill.ts'
import { Timeline } from '../timeline/timeline.ts'
import { CliError, withDatabase } from './database.ts'

const USAGE = 'Usage: cli timeline backfill <id> [--from YYYY-MM-DD] [--to YYYY-MM-DD]'

/** The portal's id and the range from the arguments after `timeline backfill`. */
export function parseTimelineBackfillArgs(args: readonly string[]): {
  id: string
  range: TimelineRange
} {
  const [id, ...flags] = args
  if (id === undefined || id.startsWith('--')) throw new CliError(USAGE)
  const range: TimelineRange = {}
  for (let i = 0; i < flags.length; i += 2) {
    const [flag, value] = [flags[i], flags[i + 1]]
    if ((flag !== '--from' && flag !== '--to') || value === undefined || !isDayKey(value)) {
      throw new CliError(USAGE)
    }
    if (flag === '--from') range.from = value
    else range.to = value
  }
  if (range.from !== undefined && range.to !== undefined && range.from > range.to) {
    throw new CliError('The --from day comes after the --to day.')
  }
  return { id, range }
}

/** Runs portal `id`'s timeline backfill over `range`; answers the rows it then holds there. */
export function backfillTimeline(
  config: Config,
  id: string,
  range: TimelineRange,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<TimelineCount> {
  return withDatabase(config, async (db) => {
    const log = pino({ level: 'silent' })
    const switches = new PortalSwitches(db, plugins, config.devPlugins)
    const def = portalOf(switches, id)
    const on = await switches.on()
    if (!on.includes(def)) {
      throw new CliError(`The ${def.manifest.name} portal is switched off: switch it on first.`)
    }
    if (def.timeline === null) {
      throw new CliError(`The ${def.manifest.name} portal writes nothing to the timeline.`)
    }
    const registry = new PluginRegistry(on)
    const profile = await ProfileStore.open(db, log)
    const timeline = new Timeline({ db, log, plugins: () => registry.plugins })
    const noAi = { forPlugin: () => unavailable('AI') } as unknown as AiService
    const host = new PluginHost(registry, {
      bus: new EventBus(log),
      log,
      ai: noAi,
      profile: () => profile.get(),
      home: config.home,
      db: db.plugins,
      timeline,
    })
    const backfill = new TimelineBackfill({ db, host, timeline, log })
    return await backfill.run(id, range, new AbortController().signal)
  })
}

function portalOf(switches: PortalSwitches, id: string): PluginDef {
  try {
    return switches.portal(id)
  } catch (err) {
    if (!(err instanceof PortalSwitchError)) throw err
    throw new CliError(
      err.code === 'unknown' ? `${err.message} "cli plugins list" lists them.` : err.message,
    )
  }
}
