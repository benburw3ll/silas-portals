import {
  dayTurnMinutes,
  hasLockStep,
  ownerOf,
  windowOf,
  type MasterNudge,
  type May,
  type PluginDef,
} from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { ADMIN, hasScope, pluginScope } from '../../auth/scopes.ts'
import type { Db } from '../../db/client.ts'
import { nudges } from '../../db/schema/core.ts'
import { NUDGE_STARTED } from '../../events/core-events.ts'
import {
  hasVoiceStep,
  nudgeOff,
  wantsOf,
  type MasterStore,
  type NudgeValues,
} from '../../masters/masters.ts'
import { declaredNudges } from '../../nudges/engine.ts'
import {
  lockReadiness,
  NudgeSettingError,
  releaseActionFits,
  type LockReadiness,
  sayActionFits,
  stepActionFits,
  type NudgeSettings,
  type NudgeSettingsStore,
} from '../../nudges/settings.ts'
import { NudgeStatsReader, STATS_MAX_DAYS, StatsRangeError } from '../../nudges/stats.ts'
import type { PluginHost } from '../../plugins/host.ts'
import { addDays, dayKey, isDayKey, turnedDayKey } from '../../time.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/** One nudge as the hub and `cli nudges list` see it (#145). Ids and switches, never its text. */
export interface NudgeView {
  name: string
  title: string
  /** The nudge's own line for the hub (its MasterNudge `description`): what it is for. */
  description: string
  portal: string
  on: boolean
  share: number | null
  lock: {
    on: boolean
    room: string | null
    lights: string[]
    backAfter: Record<string, number | null>
  }
  /** Whether its ladder has a lock step. */
  lockStep: boolean
  /** Whether its ladder has a voice step (#495), and the saying's id the owner chose, or null. */
  voiceStep: boolean
  saying: string | null
  /**
   * Whether it starts at a goal's time (its `startAt` want), the only nudge core starts by the
   * clock (engine.ts); any other one its portal starts, on a cue or an event (#1275).
   */
  startsAtGoal: boolean
  /** When it next starts by its want's time, in the owner's day and time; null with no time set. */
  next: { day: string; time: string } | null
  /** The same, as an instant; null when it has no want time or is off. */
  nextStart: string | null
  /**
   * ADR-0094: whether the nudge holds the owner's goals, and the one goal this view is (its key),
   * null for the nudge's own view. A goal's view has its title, its lights and its own next start.
   */
  key: string | null
  ownerGoals: boolean
}

/**
 * One nudge as a portal that listens to the nudge events sees it (the Red Light widget, #491):
 * its portal by glyph and display name, the nudge's own title (its goal, #588), whether a lock is
 * on, its next start. Nothing else.
 */
export interface NudgeGlance {
  name: string
  portal: string
  glyph: string
  title: string
  /** The nudge's own title from its portal's manifest, such as "Weigh in": shipped words only. */
  goal: string
  lock: boolean
  nextStart: string | null
  /**
   * For its rules list (ADR-0037): whether its ladder has a lock step, the goal time it starts at
   * ("HH:MM", or null with none set) and its lock's room id (or null).
   */
  lockStep: boolean
  time: string | null
  room: string | null
  /** The bridge light ids that have this nudge as their rule (ADR-0037); [] without a lock step. */
  lights: string[]
  /** Each of `lights`' come-back minutes (ADR-0037 decision 9); {} without a lock step. */
  backAfter: Record<string, number | null>
  /** ADR-0094: the owner goal this entry is (null for a nudge's own), and whether it is one. */
  key: string | null
  ownerGoals: boolean
}

/**
 * Whether a lock may run now, beside the glance's list: the settings' lock action, its portal's
 * name and its `may`. A lock runs only at `auto` (ADR-0033 decision 4), so a portal that lists
 * rules can say why none will turn red instead of showing them armed. `never` for an action that
 * isn't a running portal's.
 */
export interface LockGlance {
  action: string
  portal: string
  may: May
}

export interface NudgesDeps {
  db: Db
  plugins: () => readonly PluginDef[]
  masters: Pick<MasterStore, 'refresh' | 'values'>
  timeZone: () => string
  now?: () => Date
}

const clocks = new Map<string, Intl.DateTimeFormat>()
/** "HH:MM" of `at` in `timeZone`. */
function clockOf(at: Date, timeZone: string): string {
  let f = clocks.get(timeZone)
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    clocks.set(timeZone, f)
  }
  return f.format(at)
}

/** The instant whose day and time in `timeZone` are `day` and `time`. */
function zoned(day: string, time: string, timeZone: string): Date {
  const want = Date.parse(`${day}T${time}:00.000Z`)
  let t = want
  for (let i = 0; i < 2; i++) {
    const at = new Date(t)
    t += want - Date.parse(`${dayKey(at, timeZone)}T${clockOf(at, timeZone)}:00.000Z`)
  }
  return new Date(t)
}

/** Minutes into the day of "HH:MM". */
const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/**
 * Each owner goal of a nudge that holds them (ADR-0094), as one view: its title, its lights and
 * their minutes, its time, and its next start as the engine starts it. The nudge's own day turns at
 * its `dayTurnsAt`, so a goal time before the turn falls on the next calendar day; a goal that has
 * run in this nudge day, or whose window has closed, starts next in the following one.
 */
async function goalViews(
  deps: NudgesDeps,
  base: Omit<NudgeView, 'title' | 'lock' | 'next' | 'nextStart' | 'key'>,
  nudge: MasterNudge,
  v: NudgeValues,
  now: Date,
): Promise<NudgeView[]> {
  const tz = deps.timeZone()
  const turn = dayTurnMinutes(nudge)
  const day = turnedDayKey(now, tz, turn)
  const into = (m: number): number => (m - turn + 24 * 60) % (24 * 60)
  const at = into(minutesOf(clockOf(now, tz)))
  const window = windowOf(nudge)
  const ran = new Set(
    (
      await deps.db.orm
        .select({ key: nudges.key })
        .from(nudges)
        .where(and(eq(nudges.name, nudge.name), eq(nudges.day, day)))
    ).map((r) => r.key),
  )
  const keys = Object.keys(v.goals).sort((a, b) => {
    const [x, y] = [v.goals[a]?.time ?? '', v.goals[b]?.time ?? '']
    return into(minutesOf(x)) - into(minutesOf(y)) || a.localeCompare(b)
  })
  return keys.flatMap((key): NudgeView[] => {
    const goal = v.goals[key]
    if (goal === undefined) return []
    const start = into(minutesOf(goal.time))
    const end = window === 'untilDayEnd' ? 24 * 60 : Math.min(start + window, 24 * 60)
    const nudgeDay = !ran.has(key) && at < end ? day : addDays(day, 1)
    const next = {
      day: minutesOf(goal.time) < turn ? addDays(nudgeDay, 1) : nudgeDay,
      time: goal.time,
    }
    return [
      {
        ...base,
        title: goal.title,
        lock: { on: v.lock.on, room: null, lights: goal.lights, backAfter: goal.backAfter },
        next,
        nextStart: v.on ? zoned(next.day, next.time, tz).toISOString() : null,
        key,
      },
    ]
  })
}

/**
 * Every running portal's nudges with the owner's values and their next start. With `goals`
 * (ADR-0094), a nudge that holds the owner's goals gives no view of its own but one per goal, as a
 * portal's view and `nudges.list` show them; without, one view per nudge, as the hub lists them.
 */
export async function nudgeViews(
  deps: NudgesDeps,
  opts: { goals?: boolean } = {},
): Promise<NudgeView[]> {
  await deps.masters.refresh()
  const now = deps.now?.() ?? new Date()
  const tz = deps.timeZone()
  const today = dayKey(now, tz)
  const views: NudgeView[] = []
  for (const { nudge, plugin } of declaredNudges(deps.plugins()).values()) {
    const portal = plugin.manifest.id
    const values = deps.masters.values(portal)
    const v = values.nudges[nudge.name] ?? nudgeOff()
    const ownerGoals = nudge.ownerGoals === true
    const base = {
      name: nudge.name,
      description: nudge.description,
      portal,
      on: v.on,
      share: v.share,
      lockStep: hasLockStep(nudge),
      voiceStep: hasVoiceStep(nudge),
      saying: v.saying,
      startsAtGoal: nudge.startAt !== undefined || (ownerGoals && opts.goals === true),
      ownerGoals,
    }
    if (ownerGoals && opts.goals === true) {
      views.push(...(await goalViews(deps, base, nudge, v, now)))
      continue
    }
    const want =
      nudge.startAt === undefined
        ? undefined
        : wantsOf(plugin.manifest.master, values)[nudge.startAt.want]
    let next: NudgeView['next'] = null
    if (typeof want === 'string') {
      // Today's timed run only (its key is its day), as the engine's #startDue asks: a run a
      // portal or an automation started (#525) never keeps the timed one from starting.
      const [seen] = await deps.db.orm
        .select({ id: nudges.id })
        .from(nudges)
        .where(and(eq(nudges.name, nudge.name), eq(nudges.key, today), eq(nudges.day, today)))
      // Today until its start window closes, as the engine starts it (engine.ts #inStartWindow);
      // once it has run today, or its window has closed, tomorrow.
      const window = windowOf(nudge)
      const start = minutesOf(want)
      const end = window === 'untilDayEnd' ? 24 * 60 : Math.min(start + window, 24 * 60)
      const open = minutesOf(clockOf(now, tz)) < end
      next = { day: seen === undefined && open ? today : addDays(today, 1), time: want }
    }
    views.push({
      ...base,
      title: nudge.title,
      lock: v.lock,
      next,
      nextStart: next === null || !v.on ? null : zoned(next.day, next.time, tz).toISOString(),
      key: null,
    })
  }
  return views
}

/**
 * /v1/nudges (#145, ADR-0033). An admin gets each nudge with its switch, share, lock, room and
 * next start, and the nudge settings; PATCH /settings (admins) changes the settings. A token whose
 * scopes cover a portal whose manifest listens to `core.nudgeStarted` (Red Light's window, or a
 * paired screen showing it, `plugin:*` included, #75) gets the glance only (NudgeGlance), so that
 * page can name which portals hold a lock, and whether a lock may run now (LockGlance); any
 * other token is refused. The glance gives a nudge that holds the owner's goals one entry per goal
 * (ADR-0094), and the admin's list one row per nudge, as the hub keys them. Each nudge's own
 * switch, share, lock and room are its portal master's values (PATCH /v1/masters/<id>).
 * GET /stats?from&to (admins only, #146) answers the tracked runs' counts and medians, by default
 * for the `days` (30) to today: a portal's token gets 403 there, never a reduced view.
 */
export function nudgeRoutes(
  deps: NudgesDeps & { settings: NudgeSettingsStore; host: Pick<PluginHost, 'action' | 'mayFor'> },
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  r.get('/', async (c) => {
    const { scopes } = c.get('auth')
    if (hasScope(scopes, ADMIN)) {
      const settings: NudgeSettings = await deps.settings.get()
      const lock = await lockReadiness(deps.host, settings)
      return c.json({ nudges: await nudgeViews(deps), settings, lock })
    }
    const plugins = deps.plugins()
    const listening = plugins.some(
      (p) =>
        (p.manifest.listens ?? []).includes(NUDGE_STARTED.topic) &&
        hasScope(scopes, pluginScope(p.manifest.id)),
    )
    if (!listening) return c.json({ error: 'forbidden', scope: ADMIN }, 403)
    const byId = new Map(plugins.map((p) => [p.manifest.id, p.manifest]))
    // One entry per owner goal (ADR-0094), each with its key.
    const views = await nudgeViews(deps, { goals: true })
    const glance: NudgeGlance[] = views.map((v): NudgeGlance => ({
      name: v.name,
      portal: v.portal,
      glyph: byId.get(v.portal)?.scene?.glyph ?? 'generic',
      title: byId.get(v.portal)?.name ?? v.portal,
      goal: v.title,
      lock: v.on && v.lock.on && v.lockStep,
      nextStart: v.nextStart,
      lockStep: v.lockStep,
      time: v.next?.time ?? null,
      room: v.lockStep ? v.lock.room : null,
      lights: v.lockStep ? v.lock.lights : [],
      backAfter: v.lockStep ? v.lock.backAfter : {},
      key: v.key,
      ownerGoals: v.ownerGoals,
    }))
    const settings = await deps.settings.get()
    const { lockAction } = settings
    const owner = ownerOf(lockAction)
    const glanceLock: LockGlance = {
      action: lockAction,
      portal: byId.get(owner)?.name ?? owner,
      may: await deps.host.mayFor(lockAction),
    }
    // Whether a lock could run now, and why not (#673): the one answer the lock step reads.
    const lock: LockReadiness = await lockReadiness(deps.host, settings)
    return c.json({ nudges: glance, lockAction: glanceLock, lock })
  })

  r.get('/stats', requireScope(ADMIN), async (c) => {
    const stats = new NudgeStatsReader(deps)
    const to = c.req.query('to') ?? stats.today()
    const days = Number(c.req.query('days') ?? 30)
    const fits = isDayKey(to) && Number.isInteger(days) && days >= 1 && days <= STATS_MAX_DAYS
    // Without `from`, `days` back from `to`; range() refuses anything else that doesn't fit.
    const from = c.req.query('from') ?? (fits ? addDays(to, 1 - days) : '')
    try {
      return c.json(await stats.range(from, to))
    } catch (err) {
      if (err instanceof StatsRangeError) {
        return c.json({ error: 'invalid_range', message: err.message }, 400)
      }
      throw err
    }
  })

  r.patch('/settings', requireScope(ADMIN), async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    try {
      const now = deps.now?.() ?? new Date()
      const { host } = deps
      return c.json(
        await deps.settings.update(
          body,
          stepActionFits(host),
          now,
          releaseActionFits(host),
          sayActionFits(host),
        ),
      )
    } catch (err) {
      if (err instanceof NudgeSettingError) {
        return c.json({ error: 'invalid_value', message: err.message }, 400)
      }
      throw err
    }
  })

  return r
}
