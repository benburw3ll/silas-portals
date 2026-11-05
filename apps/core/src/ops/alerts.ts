// `cli alerts list|on|off|set` (ADR-0015): each alert's switch and options, the same ones the
// hub's Assistant page edits. Settings are read on every use, so a change applies to a running
// core at once.
import type { PluginDef } from '@widgetbutler/sdk'
import { pino } from 'pino'
import { AlertService, type AlertView, type AlertsView } from '../alerts/service.ts'
import { AlertSettingError, type AlertPatch } from '../alerts/settings.ts'
import type { Config } from '../config.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginModes } from '../plugins/modes.ts'
import { FakeTelegramClient } from '../telegram/fake-client.ts'
import { TelegramStore } from '../telegram/store.ts'
import { CliError, withDatabase } from './database.ts'
import type { Db } from '../db/client.ts'

const loaded = (config: Config, plugins: readonly PluginDef[]) =>
  plugins.filter((p) => config.devPlugins || p.manifest.devOnly !== true)

/** The alert service over the data home, for reading and changing settings; it sends nothing. */
async function service(db: Db, plugins: readonly PluginDef[]): Promise<AlertService> {
  const modes = await PluginModes.open(db, plugins)
  return new AlertService({
    defs: plugins.flatMap((p) => p.alerts),
    db,
    telegram: new TelegramStore(db),
    client: new FakeTelegramClient(),
    host: () => ({
      mode: (id) => modes.get(id),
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
  const list = loaded(config, plugins)
  return withDatabase(config, async (db) => (await service(db, list)).view())
}

export function setAlert(
  config: Config,
  name: string,
  patch: AlertPatch,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<AlertView> {
  const list = loaded(config, plugins)
  return withDatabase(config, async (db) => {
    let view: AlertView | null
    try {
      view = await (await service(db, list)).update(name, patch)
    } catch (err) {
      if (err instanceof AlertSettingError) throw new CliError(err.message)
      throw err
    }
    if (view === null) throw new CliError(`No alert "${name}". "cli alerts list" lists them.`)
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
    `${a.name}  ${a.on ? 'on' : 'off'}${a.mode === 'shadow' ? ' (v0.1 sends it until the cutover)' : ''}${a.active > 0 ? `  ${String(a.active)} active` : ''}`,
    `  ${a.title}: ${a.description}`,
    ...(options === '' ? [] : [`  ${options}`]),
  ]
}
