// `cli alerts list|on|off|set` (ADR-0015): each alert's switch and options, the same ones the
// hub's Assistant page edits. Settings are read on every use, so a change applies to a running
// core at once.
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { AlertService, type AlertView, type AlertsView } from '../alerts/service.ts'
import { AlertSettingError, type AlertPatch } from '../alerts/settings.ts'
import type { Config } from '../config.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { FakeTelegramClient } from '../telegram/fake-client.ts'
import { TelegramStore } from '../telegram/store.ts'
import { CliError, withDatabase } from './database.ts'
import type { Db } from '../db/client.ts'

/** The portals switched on in this home (#201): only theirs are core's alerts. */
const loaded = (db: Db, config: Config, plugins: readonly PluginDef[]) =>
  new PortalSwitches(db, plugins, config.devPlugins).on()

/** The alert service over the data home, for reading and changing settings; it sends nothing. */
function service(db: Db, plugins: readonly PluginDef[]): AlertService {
  return new AlertService({
    defs: plugins.flatMap((p) => p.alerts),
    db,
    telegram: new TelegramStore(db),
    client: new FakeTelegramClient(),
    host: () => ({
      context: () => {
        throw new Error('the command line runs no alert buttons')
      },
    }),
    log: pino({ level: 'silent' }),
  })
}

export function listAlerts(
  config: Config,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<AlertsView> {
  return withDatabase(config, async (db) => service(db, await loaded(db, config, plugins)).view())
}

export function setAlert(
  config: Config,
  name: string,
  patch: AlertPatch,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<AlertView> {
  return withDatabase(config, async (db) => {
    let view: AlertView | null
    try {
      view = await service(db, await loaded(db, config, plugins)).update(name, patch)
    } catch (err) {
      if (err instanceof AlertSettingError) throw new CliError(err.message)
      throw err
    }
    if (view === null) {
      // Not among the running portals' alerts: either its portal is off, or there's none.
      const off = plugins.find((p) => p.alerts.some((a) => a.name === name))
      throw new CliError(
        off === undefined
          ? `No alert "${name}". "cli alerts list" lists them.`
          : `"${name}" is the ${off.manifest.name} portal's, which is off in this home. ` +
              `"cli plugins enable ${off.manifest.id}" switches it on.`,
      )
    }
    return view
  })
}

/** "hours=3" or "loud=false" as an option change. */
export function parseOption(arg: string): [string, number | boolean] {
  const m = /^([A-Za-z][A-Za-z0-9_]*)=(.+)$/.exec(arg)
  if (m === null) throw new CliError(`"${arg}" isn't <option>=<value>.`)
  const [, field = '', raw = ''] = m
  if (raw === 'true' || raw === 'false') return [field, raw === 'true']
  const n = Number(raw)
  if (!Number.isFinite(n)) throw new CliError(`"${raw}" isn't a number, true or false.`)
  return [field, n]
}

/** One alert as lines for the terminal. */
export function formatAlert(a: AlertView): string[] {
  const options = Object.entries(a.options)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ')
  return [
    `${a.name}  ${a.on ? 'on' : 'off'}${a.active > 0 ? `  ${String(a.active)} active` : ''}`,
    `  ${a.title}: ${a.description}`,
    ...(options === '' ? [] : [`  ${options}`]),
  ]
}
