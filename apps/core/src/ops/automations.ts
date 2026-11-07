// `cli automations list|on|off|set` (#109): each automation's switch and params, the same ones
// the API changes. Switching one on runs the same checks as the API, against the portals on in
// this home. A running core reads the rows again every minute, so a change applies within one.
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { AlertService } from '../alerts/service.ts'
import { AutomationError } from '../automations/checks.ts'
import {
  AUTOMATION_ALERT,
  AutomationEngine,
  NotAllowed,
  NotFound,
  type AutomationView,
} from '../automations/engine.ts'
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import { EventBus } from '../events/bus.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { ProfileStore } from '../profile/store.ts'
import { FakeTelegramClient } from '../telegram/fake-client.ts'
import { TelegramStore } from '../telegram/store.ts'
import { CliError, withDatabase } from './database.ts'

/** The engine over the data home, for reading and changing rows; it runs nothing. */
async function engine(db: Db, config: Config, plugins: readonly PluginDef[]) {
  const on = await new PortalSwitches(db, plugins, config.devPlugins).on()
  const registry = new PluginRegistry(on)
  const log = pino({ level: 'silent' })
  const alerts = new AlertService({
    defs: [...registry.alerts, AUTOMATION_ALERT],
    db,
    telegram: new TelegramStore(db),
    client: new FakeTelegramClient(),
    host: () => ({
      context: () => {
        throw new Error('the command line runs no alert buttons')
      },
    }),
    log,
  })
  const profile = await ProfileStore.open(db, log)
  return new AutomationEngine({
    db,
    registry,
    host: { call: () => Promise.resolve({ ok: false, status: 503, error: 'not_here' }) },
    alerts,
    bus: new EventBus(log),
    profile: () => profile.get(),
    log,
  })
}

const told = (err: unknown): never => {
  if (err instanceof AutomationError) throw new CliError(err.problems.join('\n'))
  if (err instanceof NotFound || err instanceof NotAllowed) {
    throw new CliError(`${err.message} "cli automations list" lists them.`)
  }
  throw err
}

export function listAutomations(
  config: Config,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<AutomationView[]> {
  return withDatabase(config, async (db) => (await engine(db, config, plugins)).list())
}

/** Switches one on or off, or sets some of its params; `null` clears a param. */
export function changeAutomation(
  config: Config,
  id: string,
  patch: { on?: boolean; params?: Record<string, unknown> },
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<AutomationView> {
  return withDatabase(config, async (db) => {
    try {
      return await (await engine(db, config, plugins)).edit(id, patch)
    } catch (err) {
      return told(err)
    }
  })
}

/** "bright=40", "when=22:00", "loud=false" or "when=" (clears it) as param changes. */
export function parseParams(args: readonly string[]): Record<string, unknown> {
  const params: Record<string, unknown> = {}
  for (const arg of args) {
    const m = /^([a-z][a-zA-Z0-9_]*)=(.*)$/.exec(arg)
    if (m === null) throw new CliError(`"${arg}" isn't <param>=<value>.`)
    const [, name = '', raw = ''] = m
    const n = Number(raw)
    params[name] =
      raw === ''
        ? null
        : raw === 'true' || raw === 'false'
          ? raw === 'true'
          : /^-?\d+(?:\.\d+)?$/.test(raw) && Number.isFinite(n)
            ? n
            : raw
  }
  if (Object.keys(params).length === 0) throw new CliError('Give at least one <param>=<value>.')
  return params
}

/** One automation as lines for the terminal. */
export function formatAutomation(a: AutomationView): string[] {
  const values = Object.entries(a.values)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ')
  const state = `${a.on ? 'on' : 'off'}${a.gone ? ' (gone from code)' : ''}`
  return [
    `${a.id}  ${state}  ${a.source}  last run ${a.lastFiredAt ?? 'never'}`,
    `  ${a.title}${a.description === '' ? '' : `: ${a.description}`}`,
    ...(values === '' ? [] : [`  ${values}`]),
    ...a.problems.map((p) => `  ! ${p}`),
  ]
}

/** `cli automations list|on|off|set ...`; answers the exit code, or throws a CliError. */
export async function automationsCommand(
  config: Config,
  sub: string | undefined,
  rest: readonly string[],
): Promise<number> {
  const [id, ...args] = rest
  if (sub === 'list' && rest.length === 0) {
    const all = await listAutomations(config)
    if (all.length === 0) console.log('No automations yet.')
    for (const a of all) console.log(formatAutomation(a).join('\n'))
    return 0
  }
  if ((sub === 'on' || sub === 'off') && id !== undefined && args.length === 0) {
    const view = await changeAutomation(config, id, { on: sub === 'on' })
    console.log(formatAutomation(view).join('\n'))
    return 0
  }
  if (sub === 'set' && id !== undefined && args.length > 0) {
    const view = await changeAutomation(config, id, { params: parseParams(args) })
    console.log(formatAutomation(view).join('\n'))
    return 0
  }
  throw new CliError('Use: automations list | on <id> | off <id> | set <id> <param>=<value>...')
}
