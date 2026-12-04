// `cli automations list|on|off|set` (#109): each automation's switch and params, the same ones
// the API changes. Switching one on runs the same checks as the API, against the portals on in
// this home. A running core reads the rows again every minute, so a change applies within one.
import type { PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { AlertService } from '../alerts/service.ts'
import { AutomationError } from '../automations/checks.ts'
import {
  AUTOMATION_ALERT,
  AUTOMATION_STOPPED,
  AutomationEngine,
  NotAllowed,
  NotFound,
  type AutomationView,
  type DryRun,
} from '../automations/engine.ts'
import { problemReason } from '../automations/summary.ts'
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
    defs: [...registry.alerts, AUTOMATION_ALERT, AUTOMATION_STOPPED],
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

/**
 * The dry run (#158) over the data home: what would happen if its trigger came now. It calls,
 * sends and stores nothing. With no running core here, an event trigger has no latest value, so
 * give a sample payload, and a check (ADR-0088) has no portal to ask, so it reads false.
 */
export function dryRunAutomation(
  config: Config,
  id: string,
  payload: unknown,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<DryRun> {
  return withDatabase(config, async (db) => {
    try {
      return await (
        await engine(db, config, plugins)
      ).dryRun({ ask: true, id, ...(payload === undefined ? {} : { payload }) })
    } catch (err) {
      return told(err)
    }
  })
}

/** A dry run as lines for the terminal, values included: the admin's own screen. */
export function formatDryRun(d: DryRun): string[] {
  const show = (v: unknown) => (v === undefined ? 'none' : JSON.stringify(v))
  const t = d.trigger
  const sun =
    t.sun === 'no location set'
      ? 'no location set'
      : `sunrise ${t.sun.sunrise ?? 'none'}, sunset ${t.sun.sunset ?? 'none'}`
  return [
    `${d.id ?? '(unsaved)'}  ${d.on ? 'on' : 'off'}  ${d.verdict.fires ? 'would fire' : `wouldn't fire: ${d.verdict.reason ?? ''}`}`,
    ...d.problems.map((p) => `  ! ${p}`),
    ...d.verdict.warnings.map((w) => `  warning: ${w}`),
    `  trigger: ${t.kind}${t.topic === undefined ? '' : ` ${t.topic}`}` +
      (t.payload === undefined
        ? ''
        : `, payload (${t.payload.from}) ${t.payload.matches ? 'matches' : "doesn't match"}`) +
      (t.next === undefined ? '' : `, next ${t.next ?? 'never'}`),
    `  today: ${sun}`,
    // Numbered from 1, as the verdict above names them ("condition 1 is false").
    ...d.conditions.map(
      (c, i) =>
        `  condition ${String(i + 1)}: ${c.holds ? 'true' : 'false'}, read ${show(c.value)}` +
        (c.ageSeconds === undefined ? '' : `, ${String(c.ageSeconds)} s old`) +
        (c.why === undefined ? '' : ` (${c.why})`),
    ),
    `  limits: cooldown ${String(d.limits.cooldownLeftSeconds)} s left of ${String(d.limits.cooldownSeconds)}, ` +
      `${String(d.limits.runsThisHour)} of ${String(d.limits.maxRunsPerHour)} runs this hour`,
    ...d.actions.map((a, i) =>
      'alert' in a
        ? `  action ${String(i + 1)}: alert`
        : 'nudge' in a
          ? `  action ${String(i + 1)}: nudge ${a.nudge}, ${!a.known ? 'not declared here' : a.on ? 'on' : 'off'}`
          : 'wait' in a
            ? `  action ${String(i + 1)}: wait ${String(a.wait.minutes)} min` +
              (a.wait.until === undefined
                ? ''
                : `, or until ${a.wait.until} (then ${a.wait.onEvent === 'stop' ? 'stop' : 'carry on'})`)
            : `  action ${String(i + 1)}: ${a.call} ${show(a.input)}; ${a.fits ? 'fits' : `doesn't fit (${a.issues.join('; ')})`}, ` +
              `${a.loaded ? 'loaded' : 'not loaded'}, ${a.automatable ? 'may be automated' : 'may not be automated'}`,
    ),
  ]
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
    // Why it can't run, as the hub and /automations say it (#159), such as no location for the sun;
    // left out when it only points at the first problem, which the "!" lines below spell out.
    ...(a.reason === null ||
    (a.problems[0] !== undefined && a.reason === problemReason(a.problems[0]))
      ? []
      : [`  can't run: ${a.reason}`]),
    ...(a.lastSkipAt === null
      ? []
      : [
          `  skipped: ${Object.entries(a.skips)
            .filter(([, n]) => n > 0)
            .map(([why, n]) => `${why} ${String(n)}`)
            .join(', ')}; last ${a.lastSkipAt} (${a.lastSkipReason ?? ''})`,
        ]),
    ...a.problems.map((p) => `  ! ${p}`),
    ...a.warnings.map((w) => `  warning: ${w}`),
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
  if (sub === 'dry-run' && id !== undefined && args.length <= 1) {
    let payload: unknown
    if (args[0] !== undefined) {
      try {
        payload = JSON.parse(args[0]) as unknown
      } catch {
        throw new CliError('The sample payload must be JSON, like {"level":3}.')
      }
    }
    console.log(formatDryRun(await dryRunAutomation(config, id, payload)).join('\n'))
    return 0
  }
  throw new CliError(
    'Use: automations list | on <id> | off <id> | set <id> <param>=<value>... | dry-run <id> [<payload json>]',
  )
}
