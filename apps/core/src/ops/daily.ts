// `cli daily backfill [--days N]` (#108): builds the daily summary's past rows from the portals'
// own tables, as the nightly job does for yesterday. Each day built replaces its row. Safe while
// core runs: the hooks only read, and SQLite takes turns. No AI and no secrets: a daily line
// needs neither.
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import type { AiService } from '../ai/service.ts'
import type { Config } from '../config.ts'
import { DailySummary, MAX_DAYS } from '../daily/summary.ts'
import { EventBus } from '../events/bus.ts'
import { PluginHost, unavailable } from '../plugins/host.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { ProfileStore } from '../profile/store.ts'
import { CliError, withDatabase } from './database.ts'

/** The days `cli daily backfill` takes when none are given. */
export const BACKFILL_DAYS = 30

/** `--days N` from the arguments; BACKFILL_DAYS without it. */
export function parseBackfillArgs(args: readonly string[]): number {
  if (args.length === 0) return BACKFILL_DAYS
  const [flag, value] = args
  const days = Number(value)
  if (args.length !== 2 || flag !== '--days' || !Number.isInteger(days) || days < 1) {
    throw new CliError('Usage: cli daily backfill [--days N], N a whole number of days.')
  }
  if (days > MAX_DAYS) throw new CliError(`At most ${String(MAX_DAYS)} days at once.`)
  return days
}

/** Builds the `days` days before today, in the owner's time zone; answers the days built. */
export function backfillDaily(
  config: Config,
  days: number,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<string[]> {
  return withDatabase(config, async (db) => {
    const log = pino({ level: 'silent' })
    const on = await new PortalSwitches(db, plugins, config.devPlugins).on()
    const profile = await ProfileStore.open(db, log)
    const noAi = { forPlugin: () => unavailable('AI') } as unknown as AiService
    const host = new PluginHost(new PluginRegistry(on), {
      bus: new EventBus(log),
      log,
      ai: noAi,
      profile: () => profile.get(),
      home: config.home,
      db: db.plugins,
    })
    const daily = new DailySummary({ db, host, log, timeZone: () => profile.timeZone() })
    return await daily.backfill(days)
  })
}
