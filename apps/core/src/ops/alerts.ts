// `cli alerts list|on|off|remove|restore|set|delivery` (ADR-0015, #209, #937): each alert's
// switch, options and quiet-hours mode, the same ones the hub edits, and the quiet hours, ceiling
// and expiry for all of them. `remove` takes a portal's alert off the hub's Alerts page, so it
// never sends, and `restore` brings it back as it was. Settings are read on every use, so a
// change applies to a running core at once.
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import {
  AlertDelivery,
  DeliveryError,
  parseQuietHours,
  QUIET_MODES,
  type Delivery,
  type QuietMode,
} from '../alerts/delivery.ts'
import { AlertService, type AlertView, type AlertsView } from '../alerts/service.ts'
import { AlertSettingError, type AlertPatch } from '../alerts/settings.ts'
import { AUTOMATION_ALERT, AUTOMATION_STOPPED } from '../automations/engine.ts'
import type { Config } from '../config.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { BACK_ALERT } from '../telegram/back.ts'
import { FakeTelegramClient } from '../telegram/fake-client.ts'
import { TelegramStore } from '../telegram/store.ts'
import { CliError, withDatabase } from './database.ts'
import type { Db } from '../db/client.ts'

/** The portals switched on in this home (#201): only theirs are core's alerts. */
const loaded = (db: Db, config: Config, plugins: readonly PluginDef[]) =>
  new PortalSwitches(db, plugins, config.devPlugins).on()

/**
 * The alert service over the data home, for reading and changing settings; it sends nothing. Its
 * alerts are the ones the hub lists: the running portals', then core's own (core.ts), so
 * `downtimeMinutes` of core.back is set here too, and a remove of one of core's is refused in
 * words rather than as an unknown alert.
 */
function service(db: Db, plugins: readonly PluginDef[]): AlertService {
  return new AlertService({
    defs: [...plugins.flatMap((p) => p.alerts), BACK_ALERT, AUTOMATION_ALERT, AUTOMATION_STOPPED],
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

/** `alerts set` arguments: "quiet=hold" as the quiet-hours mode, the rest as options. */
export function parseAlertSettings(args: readonly string[]): AlertPatch {
  const options: Record<string, number | boolean> = {}
  let quiet: QuietMode | undefined
  for (const arg of args) {
    if (arg.startsWith('quiet=')) {
      const mode = arg.slice('quiet='.length)
      if (!(QUIET_MODES as readonly string[]).includes(mode)) {
        throw new CliError(`"quiet" is one of ${QUIET_MODES.join(', ')}.`)
      }
      quiet = mode as QuietMode
      continue
    }
    const [field, value] = parseOption(arg)
    options[field] = value
  }
  return {
    ...(Object.keys(options).length > 0 ? { options } : {}),
    ...(quiet === undefined ? {} : { quiet }),
  }
}

/** One alert as lines for the terminal. */
export function formatAlert(a: AlertView): string[] {
  const options = Object.entries(a.options)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ')
  const active = a.active > 0 ? `  ${String(a.active)} active` : ''
  const removed = a.removed ? '  removed' : ''
  return [
    `${a.name}  ${a.on ? 'on' : 'off'}${removed}${active}  quiet=${a.quiet}`,
    `  ${a.title}: ${a.description}`,
    ...(options === '' ? [] : [`  ${options}`]),
  ]
}

/** The home's alert delivery: quiet hours, the ceiling per hour and the retry's expiry. */
export function showDelivery(config: Config): Promise<Delivery> {
  return withDatabase(config, (db) => new AlertDelivery(db).get())
}

/** `alerts delivery quiet=22:00-07:00 perHour=6 expiry=30` (quiet=none and perHour=none unset). */
export function setDelivery(config: Config, args: readonly string[]): Promise<Delivery> {
  const patch: Record<string, unknown> = {}
  for (const arg of args) {
    const m = /^(quiet|perHour|expiry)=(.+)$/.exec(arg)
    if (m === null) throw new CliError(`"${arg}" isn't quiet=, perHour= or expiry=.`)
    const [, field = '', raw = ''] = m
    if (field === 'quiet') {
      const quiet = parseQuietHours(raw)
      if (quiet === undefined) throw new CliError(`"${raw}" isn't HH:MM-HH:MM or none.`)
      patch.quietHours = quiet
    } else if (field === 'perHour') {
      patch.perHour = raw === 'none' ? null : Number(raw)
    } else {
      patch.expiryMinutes = Number(raw)
    }
  }
  return withDatabase(config, async (db) => {
    try {
      return await new AlertDelivery(db).update(patch)
    } catch (err) {
      if (err instanceof DeliveryError) throw new CliError(err.message)
      throw err
    }
  })
}

/** The delivery settings as lines for the terminal. */
export function formatDelivery(d: Delivery): string[] {
  const q = d.quietHours
  return [
    `quiet hours  ${q === null ? 'none' : `${q.start}-${q.end}`}`,
    `per hour     ${d.perHour === null ? 'no limit' : `${String(d.perHour)}, the rest in one summary`}`,
    `expiry       ${String(d.expiryMinutes)} min for a failed alert's one retry`,
  ]
}
