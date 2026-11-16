// `cli nudges list|on|off|release|stats` (#145, #490, #146, ADR-0033): each nudge with its
// switch, lock and next start; a nudge's switch, the same value PATCH /v1/masters/<id> changes;
// the kill switch that ends every lock; and the tracked runs' counts and medians. Only the owner
// runs these; the running core's `core.nudges` job reads a change at its next minute.
import { ownerOf, QUALIFIED_NAME, type PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import type { AiService } from '../ai/service.ts'
import type { Config } from '../config.ts'
import { freshCause } from '../events/cause.ts'
import { EventBus } from '../events/bus.ts'
import { nudgeViews, type NudgeView } from '../http/routes/nudges.ts'
import { MasterStore } from '../masters/masters.ts'
import { NudgeSettingsStore, releaseActionFits } from '../nudges/settings.ts'
import {
  NudgeStatsReader,
  StatsRangeError,
  type NudgeStat,
  type NudgeStats,
} from '../nudges/stats.ts'
import { resolvePaths } from '../paths.ts'
import { PluginHost, unavailable } from '../plugins/host.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { ProfileStore } from '../profile/store.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore } from '../secrets/store.ts'
import { addDays, isDayKey } from '../time.ts'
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

/**
 * Ends every lock (`cli nudges release`, #490), so the owner can always put the rooms back without
 * the hub: the `unlockAllAction` the nudge settings name (`hue.unlockAll` by default), never
 * another, through the plugin host in a command chain, the owner's own, as the hub's Release
 * every lock button runs it. The lights portal reaches its bridge with the home's secrets when
 * the master key opens them; a key is never created here, and without one the release still
 * runs: the locks end, and the running core's poll puts the rooms back. Answers the action and
 * the count.
 */
export function releaseLocks(
  config: Config,
  plugins: readonly PluginDef[] = PLUGINS,
): Promise<{ action: string; released: number }> {
  return withDatabase(config, async (db) => {
    const log = pino({ level: 'silent' })
    const { unlockAllAction: action } = await new NudgeSettingsStore(db).get()
    const on = await new PortalSwitches(db, plugins, config.devPlugins).on()
    const profile = await ProfileStore.open(db, log)
    const keys =
      config.keyProvider === 'file'
        ? fileProvider(resolvePaths(config.home).devMasterKey)
        : keyringProvider(config.home)
    // The kill switch must not depend on the key: a key that can't be read or can't open the
    // secrets leaves the lights portal without its bridge, never the locks without an end.
    const secrets = await keys
      .loadKey()
      .then((key) => (key === null ? null : SecretStore.open(db, key, new Scrubber())))
      .catch(() => null)
    const noAi = { forPlugin: () => unavailable('AI') } as unknown as AiService
    const host = new PluginHost(new PluginRegistry(on), {
      bus: new EventBus(log),
      log,
      ai: noAi,
      profile: () => profile.get(),
      home: config.home,
      db: db.plugins,
      ...(secrets === null ? {} : { secrets }),
    })
    if (!releaseActionFits(host)(action)) {
      throw new CliError(
        `"${action}" isn't a running portal's action that ends every lock: is its portal on?`,
      )
    }
    const outcome = await host.call(action, {}, { via: 'command', cause: freshCause('command') })
    if (!outcome.ok) {
      // The portal may have ended its locks before the step that failed (hue marks them ending
      // first, then reaches the bridge): say so, rather than "didn't run".
      throw new CliError(
        `${action} answered ${outcome.message ?? outcome.error}. Any lock it ended stays ended, and the running core puts its room back; run it again to see what is left.`,
      )
    }
    const { released } = outcome.output as { released: number }
    return { action, released }
  })
}

/**
 * One nudge as a line for the terminal: its switch, its lock and room, its voice step (#495:
 * whether a saying is chosen, never which), its next start.
 */
export function formatNudge(v: NudgeView): string {
  const lock = v.lockStep ? `  lock ${v.lock.on ? 'on' : 'off'}, room ${v.lock.room ?? 'none'}` : ''
  const voice = v.voiceStep ? `  voice (${v.saying === null ? 'off' : 'saying chosen'})` : ''
  const next = v.next === null ? '' : `  next ${v.next.day} ${v.next.time}`
  return `${v.name}=${v.on ? 'on' : 'off'}${lock}${voice}${next}  (${v.title})`
}

/**
 * `cli nudges stats [--from YYYY-MM-DD] [--to YYYY-MM-DD]` (#146): the tracked runs' counts and
 * medians per nudge, as GET /v1/nudges/stats gives them; by default the last 30 days.
 */
export async function nudgeStatsCommand(
  config: Config,
  args: readonly string[],
  now = new Date(),
): Promise<NudgeStats> {
  const flags = new Map<string, string>()
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]]
    if ((flag !== '--from' && flag !== '--to') || value === undefined || flags.has(flag)) {
      throw new CliError('Usage: cli nudges stats [--from YYYY-MM-DD] [--to YYYY-MM-DD]')
    }
    flags.set(flag, value)
  }
  return await withDatabase(config, async (db) => {
    const profile = await ProfileStore.open(db, pino({ level: 'silent' }))
    const stats = new NudgeStatsReader({ db, timeZone: () => profile.timeZone(), now: () => now })
    const to = flags.get('--to') ?? stats.today()
    const from = flags.get('--from') ?? (isDayKey(to) ? addDays(to, -29) : to)
    try {
      return await stats.range(from, to)
    } catch (err) {
      if (err instanceof StatsRangeError) throw new CliError(`${err.message}.`)
      throw err
    }
  })
}

/** One nudge's stats as lines for the terminal: counts, then times. */
export function formatNudgeStat(s: NudgeStat): string[] {
  const n = (k: string, v: number) => (v > 0 ? [`${String(v)} ${k}`] : [])
  const outcomes = Object.entries(s.outcomes).flatMap(([k, v]) => n(k, v))
  const held = Object.entries(s.held).flatMap(([k, v]) => n(k, v))
  const mins = (sec: number | null) =>
    sec === null ? 'none' : `${String(Math.round(sec / 60))} min`
  return [
    `${s.name}  ${String(s.runs)} runs, ${String(s.sent)} sent: ${outcomes.join(', ') || 'no outcome yet'}` +
      (held.length > 0 ? `; held ${held.join(', ')}` : ''),
    `  time to act: median ${mins(s.medianSecondsToAct)}` +
      (s.locked.runs > 0
        ? `; locked ${String(s.locked.runs)} times, ${mins(s.locked.seconds)} in all, median ${mins(s.locked.medianSeconds)}`
        : ''),
  ]
}
