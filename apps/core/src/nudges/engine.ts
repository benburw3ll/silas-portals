// The nudge engine (#145, ADR-0033): starts each switched-on nudge at its want's time unless the
// want is met (then core.nudgeDodged), within the budget, at any hour (ADR-0066); climbs its
// ladder each minute (`core.nudges`); and ends it by its event (with `met` for its own day), a
// button, its window or a switch. A lock never outlives its owner day. No AI anywhere.
//
// A portal's code or an owner's automation starts a run too (#525, `startRun`), through the same
// insert as a timed start (#begin). A timed start held by the budget is tried again
// on the next tick; a run started by an event has no next tick, so it is inserted open and its
// first step waits for the same checks, and one still waiting when its day ends ends unsent.
//
// The order of writes is the safety of the lock. A step is advanced in one conditional write
// before it is dispatched, so a restart never repeats it; a lock step sets `lockOpen` in that
// same write, so a crash before the lock action leaves a row every end path unlocks. Ending is
// one write (`state`, `unlockOwed` from `lockOpen`, and a tracked nudge's outcome row, #146,
// tracking.ts), then the unlock call, then `unlockOwed`
// cleared only when it answered; each tick retries every owed unlock, whatever the switches say.
// A clean shutdown ends nothing: the rows stay, and the next core's job picks them up.
import {
  dayTurnMinutes,
  defineAlert,
  GOAL_KEY,
  hasLockStep,
  isCheckIn,
  ladderOf,
  windowOf,
  type AlertAnswer,
  type AlertDef,
  MAX_NAME_LENGTH,
  QUALIFIED_NAME,
  resolvesKey,
  type MasterNudge,
  type NudgeStartAnswer,
  type PluginDef,
} from '@silas/sdk'
import { and, eq, isNull, lt, lte, or, sql } from 'drizzle-orm'
import type { AlertService } from '../alerts/service.ts'
import type { Db } from '../db/client.ts'
import { nudges } from '../db/schema/core.ts'
import type { EventBus } from '../events/bus.ts'
import { freshCause, type Cause } from '../events/cause.ts'
import { NUDGE_DODGED, NUDGE_ENDED, NUDGE_STARTED } from '../events/core-events.ts'
import type { Logger } from '../log.ts'
import {
  goalOf,
  hook,
  nudgeOff,
  wantsOf,
  type MasterStore,
  type NudgeValues,
} from '../masters/masters.ts'
import type { PluginHost } from '../plugins/host.ts'
import { dayKey, inTimeRange, minuteOfDay, turnedDayKey } from '../time.ts'
import type { NudgeSettings, NudgeSettingsStore } from './settings.ts'
import { backAfterFor, NudgeSteps, recordedLights } from './steps.ts'
import { NudgeTracking, type Tx } from './tracking.ts'

type Row = typeof nudges.$inferSelect
type Outcome = 'acted' | 'dismissed' | 'expired'
// `quiet` stays in the columns' lists for rows from before ADR-0066; nothing writes it now.
type EndedBy = 'event' | 'button' | 'window' | 'off' | 'portal'
type Hold = 'budget'

/** Ended rows are kept this long, then pruned (tracking, #146, keeps its own). */
export const NUDGE_KEEP_DAYS = 30

/**
 * The longest key a run may have. A portal's key and a spec's are MAX_NUDGE_KEY_CHARS at most
 * (the host and the spec check it); an automation's default key (its id and the day) is longer.
 */
const MAX_RUN_KEY_CHARS = 128

/** Who starts a run outside the job (#525): a portal's own code, or an owner's automation. */
export type NudgeStarter = { readonly portal: string } | { readonly automation: string }

/** A run that holds a place in the day's budget. */
interface Spent {
  readonly name: string
  readonly portal: string
}

/** Which budget a run would go over with `used` spent: the owner's day, its portal's, its own. */
function overBy(
  used: readonly Spent[],
  run: Spent,
  share: number | null,
  s: NudgeSettings,
): 'daily' | 'portal' | 'share' | null {
  if (used.length >= s.daily) return 'daily'
  if (used.filter((u) => u.portal === run.portal).length >= s.perPortal) return 'portal'
  const own = used.filter((u) => u.name === run.name).length
  return share !== null && own >= Math.ceil(share * s.daily) ? 'share' : null
}

const RUNNING = { started: false, reason: 'running' } as const
/** A timed run's key: its owner day. */
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

/** A nudge a running portal declares, with its portal. */
export interface Declared {
  nudge: MasterNudge
  plugin: PluginDef
}

/** Every nudge (not check-in) the portals declare, by name. */
export function declaredNudges(plugins: readonly PluginDef[]): Map<string, Declared> {
  const out = new Map<string, Declared>()
  for (const plugin of plugins) {
    for (const n of plugin.manifest.master?.nudges ?? []) {
      if (!isCheckIn(n)) out.set(n.name, { nudge: n, plugin })
    }
  }
  return out
}

/**
 * Each nudge's message as a hidden alert (ADR-0015), its presses answered by the engine. A nudge
 * named like one of its portal's alerts is left out and logged: it never runs.
 */
export function nudgeAlerts(
  plugins: readonly PluginDef[],
  alertNames: ReadonlySet<string>,
  log: Logger,
  engine: () => NudgeEngine | undefined,
): AlertDef[] {
  return [...declaredNudges(plugins).values()].flatMap(({ nudge }) => {
    if (alertNames.has(nudge.name)) {
      log.error({ nudge: nudge.name }, "a nudge has the name of one of its portal's alerts")
      return []
    }
    return [
      defineAlert({
        name: nudge.name,
        title: nudge.title,
        description: nudge.description,
        // Its switch is the nudge's: only the engine raises it, and only for a nudge that is on.
        defaultOn: true,
        onButton: async ({ key, button }) =>
          (await engine()?.press(nudge.name, key, button)) ?? {
            text: 'Nudges are not running.',
          },
      }),
    ]
  })
}

/** "HH:MM" as minutes since midnight. */
const minutesOf = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number)
  return h * 60 + m
}
const hhmm = (m: number): string =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

export class NudgeEngine {
  readonly #db: Db
  readonly #plugins: () => readonly PluginDef[]
  readonly #host: Pick<PluginHost, 'call' | 'mayFor' | 'action' | 'context'>
  readonly #alerts: Pick<AlertService, 'forOwner' | 'again'>
  readonly #defs: ReadonlyMap<string, AlertDef>
  readonly #bus: Pick<EventBus, 'publish' | 'subscribe'>
  readonly #masters: Pick<MasterStore, 'refresh' | 'values'>
  readonly #settings: NudgeSettingsStore
  readonly #timeZone: () => string
  readonly #log: Logger
  readonly #now: () => Date
  readonly #steps: NudgeSteps
  readonly #tracking: NudgeTracking
  /**
   * The owner-goals nudges (ADR-0094) seen since core started, kept when their portal goes off:
   * only their runs' keys (a goal's id) go out on the nudge events.
   */
  readonly #goalNudges = new Set<string>()
  #unsubscribe: (() => void) | null = null
  #ticking = false

  constructor(deps: {
    db: Db
    /** The running portals: a nudge of one switched off ends (`off`). */
    plugins: () => readonly PluginDef[]
    host: Pick<PluginHost, 'call' | 'mayFor' | 'action' | 'context'>
    alerts: Pick<AlertService, 'forOwner' | 'again'>
    /** The nudges' hidden alerts (nudgeAlerts). */
    defs: readonly AlertDef[]
    bus: Pick<EventBus, 'publish' | 'subscribe'>
    masters: Pick<MasterStore, 'refresh' | 'values'>
    settings: NudgeSettingsStore
    timeZone: () => string
    log: Logger
    now?: () => Date
  }) {
    this.#db = deps.db
    this.#plugins = deps.plugins
    this.#host = deps.host
    this.#alerts = deps.alerts
    this.#defs = new Map(deps.defs.map((d) => [d.name, d]))
    this.#bus = deps.bus
    this.#masters = deps.masters
    this.#settings = deps.settings
    this.#timeZone = deps.timeZone
    this.#log = deps.log.child({ component: 'nudges' })
    this.#now = deps.now ?? (() => new Date())
    this.#steps = new NudgeSteps({ host: deps.host, alerts: deps.alerts, log: this.#log })
    this.#tracking = new NudgeTracking({ timeZone: deps.timeZone })
    this.#declared()
  }

  /** `core.auditTrim`: the tracked runs (#146) past their 400 days go. */
  // Async, so a failed delete is a rejection core.auditTrim settles beside the other prunes.
  async trimOutcomes(): Promise<number> {
    const today = dayKey(this.#now(), this.#timeZone())
    return await Promise.resolve(this.#db.orm.transaction((tx) => this.#tracking.trim(tx, today)))
  }

  // A tracking write (#146) in a savepoint of `tx`, or its own transaction: one that fails is
  // logged and undone alone, and never stops a run, its end or its release.
  #track<T>(what: string, write: (tx: Tx) => T, tx?: Tx): T | null {
    const sync = write as (tx: Tx) => never
    try {
      return tx === undefined ? this.#db.orm.transaction(sync) : tx.transaction(sync)
    } catch (err) {
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ tracking: what, error }, 'a nudge outcome could not be recorded')
      return null
    }
  }

  /** The nudges that can run: declared by a running portal, with their hidden alert. */
  #declared(): Map<string, Declared> {
    const all = declaredNudges(this.#plugins())
    for (const name of all.keys()) if (!this.#defs.has(name)) all.delete(name)
    for (const [name, d] of all) if (d.nudge.ownerGoals === true) this.#goalNudges.add(name)
    return all
  }

  #values(d: Declared): NudgeValues {
    return this.#masters.values(d.plugin.manifest.id).nudges[d.nudge.name] ?? nudgeOff()
  }

  /** The nudge's own day at `at`, turned at its `dayTurnsAt` (ADR-0094): the owner day by default. */
  #dayOf(nudge: MasterNudge, at: Date): string {
    return turnedDayKey(at, this.#timeZone(), dayTurnMinutes(nudge))
  }

  /**
   * The values a run's lock reads (ADR-0094): an owner goal's run holds its goal's lights and their
   * minutes, and no room; any other run its nudge's own lock. A goal that is gone holds nothing.
   */
  #lockValues(d: Declared | undefined, values: NudgeValues, key: string): NudgeValues {
    if (d?.nudge.ownerGoals !== true) return values
    const goal = goalOf(values, key)
    const lights = goal?.lights ?? []
    return {
      ...values,
      lock: { ...values.lock, room: null, lights, backAfter: goal?.backAfter ?? {} },
    }
  }

  /** The key a nudge event carries: an owner goal's run's key (its goal's id), else none. */
  #eventKey(row: Pick<Row, 'name' | 'key'>): { key?: string } {
    return this.#goalNudges.has(row.name) && GOAL_KEY.test(row.key) ? { key: row.key } : {}
  }

  /** Whether a running portal declares this nudge and the owner has it on (#525: a dry run). */
  switchedOn(name: string): boolean {
    const d = this.#declared().get(name)
    return d !== undefined && this.#values(d).on
  }

  /** Follows every nudge's `resolveOn` event. A clean stop ends no nudge. */
  start(): void {
    const topics = [...this.#declared().values()].flatMap((d) => d.nudge.resolveOn?.topic ?? [])
    if (topics.length === 0) return
    this.#unsubscribe = this.#bus.subscribe([...new Set(topics)], (event) => {
      this.resolveBy(event.topic, event.payload).catch((err: unknown) => {
        const error = err instanceof Error ? err.name : typeof err
        this.#log.error({ topic: event.topic, error }, 'a nudge event could not be handled')
      })
    })
  }

  stop(): void {
    this.#unsubscribe?.()
    this.#unsubscribe = null
  }

  /**
   * The `core.nudges` job, every minute: owed unlocks first, then ends, starts and due steps. One
   * tick at a time; one nudge's failure is logged and never stops another's release.
   */
  async tick(): Promise<void> {
    if (this.#ticking) return
    this.#ticking = true
    try {
      const now = this.#now()
      // An ended nudge whose lock call never answered (core stopped mid-call): it owes a release.
      await this.#db.orm
        .update(nudges)
        .set({ lockPending: false, unlockOwed: true })
        .where(and(eq(nudges.state, 'ended'), eq(nudges.lockPending, true)))
      for (const row of await this.#rows(eq(nudges.unlockOwed, true))) {
        await this.#guarded(row.name, () => this.#unlock(row))
      }
      await this.#masters.refresh()
      const s = await this.#settings.get()
      const declared = this.#declared()
      await this.#guarded('start', () => this.#startDue(declared, s, now))
      for (const row of await this.#rows(eq(nudges.state, 'open'))) {
        await this.#guarded(row.name, () => this.#check(row, declared.get(row.name), s, now))
      }
      const before = new Date(now.getTime() - NUDGE_KEEP_DAYS * 86_400_000).toISOString()
      await this.#db.orm
        .delete(nudges)
        .where(
          and(
            eq(nudges.state, 'ended'),
            eq(nudges.unlockOwed, false),
            lt(nudges.updatedAt, before),
          ),
        )
    } finally {
      this.#ticking = false
    }
  }

  async #guarded(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run()
    } catch (err) {
      const error = err instanceof Error ? err.name : typeof err
      this.#log.error({ nudge: what, error }, 'a nudge could not be moved on')
    }
  }

  #rows(where: ReturnType<typeof eq>): Promise<Row[]> {
    return this.#db.orm.select().from(nudges).where(where).orderBy(nudges.id)
  }

  /** Whether `now` is past the want's time today and still inside the window from it. */
  #inStartWindow(want: string, nudge: MasterNudge, now: Date): boolean {
    const window = windowOf(nudge)
    const start = minutesOf(want)
    const end = window === 'untilDayEnd' ? 24 * 60 : Math.min(start + window, 24 * 60)
    if (start === 0 && end === 24 * 60) return true
    return inTimeRange({ start: want, end: hhmm(end % (24 * 60)) }, now, this.#timeZone())
  }

  /** The master's `met` for a want on a day: true, false, or null when it didn't answer. */
  async #met(d: Declared, want: string, value: unknown, day: string): Promise<boolean | null> {
    const met = d.plugin.knows?.met
    if (met === undefined) return false
    const answer = await hook(this.#host, this.#log, d.plugin.manifest.id, 'met', (ctx) =>
      met({ name: want, value }, day, ctx),
    )
    return answer
  }

  /**
   * Whether the portal says an open goal's item is gone (its `goalMet` answered null itself). A
   * hook that fails or is late also comes back null from `hook()`, so the portal's own null is
   * turned into true inside it: only the portal's answer ends a run, never a slow one.
   */
  async #itemGone(d: Declared, key: string, day: string): Promise<boolean> {
    const goalMet = d.plugin.knows?.goalMet
    if (goalMet === undefined) return false
    const gone = await hook(this.#host, this.#log, d.plugin.manifest.id, 'goalMet', async (ctx) => {
      const answer = await goalMet({ nudge: d.nudge.name, key }, day, ctx)
      return answer === null
    })
    return gone === true
  }

  /**
   * Whether an owner goal is done on the nudge's day (ADR-0094): the portal's `goalMet`, or not yet
   * when it has none. A late or failed hook answers null, so the goal waits for the next tick.
   */
  async #goalMet(d: Declared, key: string, day: string): Promise<boolean | null> {
    const goalMet = d.plugin.knows?.goalMet
    if (goalMet === undefined) return false
    return await hook(this.#host, this.#log, d.plugin.manifest.id, 'goalMet', (ctx) =>
      goalMet({ nudge: d.nudge.name, key }, day, ctx),
    )
  }

  async #startDue(declared: Map<string, Declared>, s: NudgeSettings, now: Date): Promise<void> {
    for (const d of declared.values()) {
      const { nudge } = d
      const values = this.#values(d)
      if (!values.on) continue
      if (nudge.ownerGoals === true) {
        await this.#startGoals(d, values, s, now)
        continue
      }
      if (nudge.startAt === undefined) continue
      const day = this.#dayOf(nudge, now)
      const portal = d.plugin.manifest.id
      const wants = wantsOf(d.plugin.manifest.master, this.#masters.values(portal))
      const want = wants[nudge.startAt.want]
      if (typeof want !== 'string' || !this.#inStartWindow(want, nudge, now)) continue
      if ((await this.#seen(nudge.name, day, day)) !== null) continue
      await this.#begin(d, values, day, day, s, now, 'time')
    }
  }

  /**
   * An owner-goals nudge's starts (ADR-0094): each goal whose time has come within the nudge's own
   * day (a time before its `dayTurnsAt` is the night that ends that day) and that has no run that
   * day begins, keyed by the goal's key, through the one insert path: dodged when `goalMet` says
   * done, nothing when it says the portal has no such item.
   */
  async #startGoals(d: Declared, values: NudgeValues, s: NudgeSettings, now: Date): Promise<void> {
    const tz = this.#timeZone()
    const turn = dayTurnMinutes(d.nudge)
    const day = turnedDayKey(now, tz, turn)
    // Minutes into the nudge's own day, which starts at its turn.
    const into = (m: number): number => (m - turn + 24 * 60) % (24 * 60)
    const at = into(minuteOfDay(now, tz))
    const window = windowOf(d.nudge)
    const keys = Object.keys(values.goals).sort()
    for (const key of keys) {
      const goal = goalOf(values, key)
      if (goal === undefined) continue
      const start = into(minutesOf(goal.time))
      if (at < start || (window !== 'untilDayEnd' && at >= start + window)) continue
      if ((await this.#seen(d.nudge.name, key, day)) !== null) continue
      await this.#begin(d, values, key, day, s, now, 'time')
    }
  }

  /**
   * Starts a run now (#525) with the key given: from a portal's code only one of its own nudges
   * (another portal's throws, a bug in the caller); from an automation any declared nudge. Either
   * way only a nudge the owner switched on. One run per nudge, key and owner day; a key whose run
   * is open, on any day, answers `running`. A bare day is refused: it is a timed run's key. A
   * dodge's event goes out in the caller's chain (`cause`), so a listener that starts a nudge on
   * it stops at the chain's depth limit. Logs hold the key's length, never the key.
   */
  async startRun(
    name: string,
    key: string,
    by: NudgeStarter,
    cause?: Cause,
  ): Promise<NudgeStartAnswer> {
    if (key.length < 1 || key.length > MAX_RUN_KEY_CHARS || DAY_KEY.test(key)) {
      const most = String(MAX_RUN_KEY_CHARS)
      throw new RangeError(`A nudge's key is 1 to ${most} characters, and not a bare day.`)
    }
    const who = 'portal' in by ? { portal: by.portal } : { automation: by.automation }
    const d = this.#declared().get(name)
    if (d === undefined) {
      // The caller's string: logged only when it is name-shaped.
      const named = QUALIFIED_NAME.test(name) && name.length <= MAX_NAME_LENGTH
      const asked = named ? { nudge: name } : { nameLength: name.length }
      this.#log.info({ ...asked, ...who }, 'nudge start: no portal here declares it')
      return { started: false, reason: 'unknown' }
    }
    const owner = d.plugin.manifest.id
    if ('portal' in by && by.portal !== owner) {
      this.#log.warn({ portal: by.portal, owner }, "a portal tried to start another portal's nudge")
      throw new Error(`"${by.portal}" can't start "${name}": it is the "${owner}" portal's nudge.`)
    }
    if (d.nudge.ownerGoals === true) {
      // Its runs come from the owner's goals, each at its own time (ADR-0094), never a start.
      this.#log.info({ nudge: name, ...who }, "nudge start: its runs come from the owner's goals")
      return { started: false, reason: 'unknown' }
    }
    await this.#masters.refresh()
    const values = this.#values(d)
    let answer: NudgeStartAnswer
    if (!values.on) answer = { started: false, reason: 'off' }
    else {
      const now = this.#now()
      const day = this.#dayOf(d.nudge, now)
      const s = await this.#settings.get()
      answer =
        (await this.#seen(name, key, day)) ??
        (await this.#begin(d, values, key, day, s, now, cause ?? freshCause('job'))) ??
        RUNNING
    }
    const result = answer.started ? (answer.held ?? 'started') : answer.reason
    this.#log.info({ nudge: name, ...who, keyLength: key.length, result }, 'nudge start asked')
    return answer
  }

  /**
   * A portal ends the open run of one of its own nudges with this key (#1216): `dismissed`, by
   * `portal`, so a day the owner closed is neither acted nor ignored. False when no run with the
   * key is open. Another portal's nudge throws, as a start's does.
   */
  async endRun(name: string, key: string, portal: string): Promise<boolean> {
    const d = this.#declared().get(name)
    if (d === undefined) return false
    const owner = d.plugin.manifest.id
    if (portal !== owner) {
      this.#log.warn({ portal, owner }, "a portal tried to end another portal's nudge")
      throw new Error(`"${portal}" can't end "${name}": it is the "${owner}" portal's nudge.`)
    }
    const open = await this.#db.orm
      .select()
      .from(nudges)
      .where(and(eq(nudges.name, name), eq(nudges.key, key), eq(nudges.state, 'open')))
    let ended = false
    for (const row of open)
      ended = (await this.#end(row, 'dismissed', 'portal', this.#now())) || ended
    this.#log.info({ nudge: name, portal, keyLength: key.length, ended }, 'nudge end asked')
    return ended
  }

  /** What a start answers for a key that has a run: one open on any day, or one ended today. */
  async #seen(name: string, key: string, day: string): Promise<NudgeStartAnswer | null> {
    const runs = await this.#db.orm
      .select({ state: nudges.state, outcome: nudges.outcome })
      .from(nudges)
      .where(
        and(
          eq(nudges.name, name),
          eq(nudges.key, key),
          or(eq(nudges.state, 'open'), eq(nudges.day, day)),
        ),
      )
    if (runs.some((r) => r.state === 'open')) return RUNNING
    const [ended] = runs
    if (ended === undefined) return null
    return { started: false, reason: ended.outcome === 'dodged' ? 'dodged' : 'ended' }
  }

  /**
   * The one insert path of a switched-on nudge (#525: a timed start and a started run can't
   * drift): its want's `met` for the day (dodged when met), the budget, then the run
   * and its tracking in one write. A timed start (`time`) that can't go yet answers null and is
   * tried again on the next tick. A started run (its caller's chain) whose `met` doesn't answer
   * starts (its buttons end it), and one held back is inserted open and uncounted, its first step
   * waiting.
   */
  async #begin(
    d: Declared,
    values: NudgeValues,
    key: string,
    day: string,
    s: NudgeSettings,
    now: Date,
    from: 'time' | Cause,
  ): Promise<NudgeStartAnswer | null> {
    const { nudge } = d
    const portal = d.plugin.manifest.id
    // An owner goal's run (ADR-0094) asks its goal, and stays out of the budget: it sends no
    // message, the owner's click made it, and a nudge holds at most MAX_OWNER_GOALS.
    const goal = nudge.ownerGoals === true
    const want = goal ? undefined : (nudge.startAt?.want ?? nudge.resolveOn?.want)
    let met: boolean | null = false
    if (goal) met = await this.#goalMet(d, key, day)
    else if (want !== undefined) {
      const wants = wantsOf(d.plugin.manifest.master, this.#masters.values(portal))
      met = await this.#met(d, want, wants[want], day)
    }
    if (met === null && from === 'time') return null
    // While the lock rules are paused (ADR-0097) a run starts as one whose lock is off does: its
    // messages go, no light turns red, and its events say `lock: false`, so no score counts it.
    // It keeps that for its day: a deadline that passed in a pause never locks after it.
    const locks = hasLockStep(nudge) && values.lock.on && !s.lockPaused
    const tracked = this.#tracking.tracks(d.plugin, nudge.name)
    const base = {
      name: nudge.name,
      portal,
      key,
      day,
      startedAt: now.toISOString(),
      locks,
      tracked,
    }
    // A run with this key that landed in between (two starts at once) answers for it.
    const taken = async () => (from === 'time' ? null : await this.#seen(nudge.name, key, day))
    if (met === true) {
      const run = this.#insert({ ...base, state: 'ended', outcome: 'dodged', at: now, held: null })
      if (run === undefined) return await taken()
      this.#log.info({ nudge: nudge.name }, 'nudge dodged: its want was already met')
      const keyed = this.#eventKey({ name: nudge.name, key })
      const payload = { nudge: nudge.name, portal, day, lock: locks, ...keyed, at: now }
      this.#publish(NUDGE_DODGED.topic, payload, from === 'time' ? undefined : from)
      return { started: false, reason: 'dodged' }
    }
    let held: Hold | null = null
    const over = goal ? null : await this.#overBudget(d, values, s, day)
    if (over !== null) {
      this.#log.debug({ nudge: nudge.name, budget: over }, 'nudge held back by the budget')
      held = 'budget'
    }
    if (held !== null && from === 'time') {
      this.#held(d, day, held)
      return null
    }
    const run = this.#insert({ ...base, state: 'open', outcome: null, at: now, held })
    if (run === undefined) return await taken()
    this.#log.info(
      { nudge: nudge.name, lock: locks, ...(held === null ? {} : { held }) },
      'nudge started',
    )
    return held === null ? { started: true } : { started: true, held }
  }

  /**
   * A tracked nudge held back: at its time, one row for the day (#146); a started run's first
   * step (`run`), the reason on its own row until a step goes. Logged when it changes.
   */
  #held(d: Declared, day: string, reason: Hold, run?: number): void {
    const name = d.nudge.name
    const write = (tx: Tx) =>
      run === undefined
        ? this.#tracking.held(tx, d.plugin, name, day, reason)
        : this.#tracking.heldRun(tx, run, reason)
    if (this.#track('held', write) === true) {
      this.#log.info({ nudge: d.nudge.name, held: reason }, 'nudge held')
    }
  }

  /**
   * A run's row, and its tracking row in the same write when its master tracks it (#146), with
   * the reason a started run's first step waits (`held`). Answers the row, or undefined when one
   * with the same name, key and day was already there.
   */
  #insert(r: {
    name: string
    portal: string
    key: string
    day: string
    startedAt: string
    state: 'open' | 'ended'
    outcome: 'dodged' | null
    locks: boolean
    at: Date
    tracked: boolean
    held: Hold | null
  }): Row | undefined {
    const at = r.at.toISOString()
    const first = r.state === 'open' ? ladderOf(this.#declared().get(r.name)?.nudge ?? {})[0] : null
    const values = {
      name: r.name,
      portal: r.portal,
      key: r.key,
      day: r.day,
      state: r.state,
      step: 0,
      dueAt:
        first === null || first === undefined
          ? null
          : new Date(r.at.getTime() + first.afterMinutes * 60_000).toISOString(),
      startedAt: r.startedAt,
      counted: false,
      locks: r.locks,
      lockOpen: false,
      lockPending: false,
      unlockOwed: false,
      outcome: r.outcome,
      endedAt: r.state === 'ended' ? at : null,
      updatedAt: at,
    }
    return this.#db.orm.transaction(
      (tx) => {
        const [run] = tx.insert(nudges).values(values).onConflictDoNothing().returning().all()
        if (run !== undefined && r.tracked) {
          this.#track('start', (sp) => this.#tracking.started(sp, run, r.held), tx)
        }
        return run
      },
      { behavior: 'immediate' },
    )
  }

  /**
   * Which budget holds a nudge back, or null: the owner's daily total, its portal's share, or its
   * own share of the day. A nudge counts from its first step; one open and not yet counted holds
   * its place, so two can't start into the last slot. Before the first step of the run `before`
   * (#525), only the open runs inserted ahead of it count: the first in, the first to go.
   */
  async #overBudget(
    d: Declared,
    values: NudgeValues,
    s: NudgeSettings,
    day: string,
    before?: number,
  ): Promise<'daily' | 'portal' | 'share' | null> {
    const runs = await this.#db.orm
      .select({ id: nudges.id, name: nudges.name, portal: nudges.portal, counted: nudges.counted })
      .from(nudges)
      .where(and(eq(nudges.day, day), or(eq(nudges.counted, true), eq(nudges.state, 'open'))))
      .orderBy(nudges.id)
    // An owner goal's run (ADR-0094) takes no place in the budget, so it holds no nudge back.
    const spending = runs.filter((r) => !this.#goalNudges.has(r.name))
    const used: Spent[] = spending.filter((r) => r.counted)
    // An open run not yet counted holds a place only when it fits itself, in the order they came
    // in (#525): a run the budget holds back never holds another back, however many there are.
    const declared = this.#declared()
    for (const r of spending) {
      if (r.counted || (before !== undefined && r.id >= before)) continue
      const other = declared.get(r.name)
      const share = other === undefined ? null : this.#shareOf(other, this.#values(other))
      if (other === undefined || overBy(used, r, share, s) === null) used.push(r)
    }
    const self = { name: d.nudge.name, portal: d.plugin.manifest.id }
    return overBy(used, self, this.#shareOf(d, values), s)
  }

  #shareOf(d: Declared, values: NudgeValues): number | null {
    return values.share ?? d.nudge.share ?? null
  }

  /** One open nudge on a tick: its end paths first, then a lock to send again, then its steps. */
  async #check(row: Row, d: Declared | undefined, s: NudgeSettings, now: Date): Promise<void> {
    // An owner goal's run reads its goal's lights (ADR-0094); any other its nudge's own lock.
    const values = this.#lockValues(d, d === undefined ? nudgeOff() : this.#values(d), row.key)
    // A light whose rule was deleted while the run held it ends the run (ADR-0037 decision 7), as
    // does a room rule deleted while the nudge still drives lights (`nudges.switchOff` keeps it
    // on then): a light added since, or the list reordered, ends nothing.
    const lightGone =
      row.lockOpen &&
      ((row.lockRoom !== null && values.lock.room !== row.lockRoom) ||
        recordedLights(row.lockLights).some((l) => !values.lock.lights.includes(l)))
    // An owner goal removed while its run is open ends it as a switch does (ADR-0094), and so does
    // a goal whose item its portal no longer has (removed by Silas, or from a row that never read
    // its rule): the bulb lets go then, never at the day's turn with nothing left to tick.
    const goalGone =
      d?.nudge.ownerGoals === true &&
      (goalOf(values, row.key) === undefined ||
        (row.lockOpen && (await this.#itemGone(d, row.key, row.day))))
    // A pause of the lock rules (ADR-0097) ends a run that locks as its lock switched off does:
    // `pauseLocks` ends them at once, and this catches one that slipped past it.
    const lockOff = row.locks && (!values.lock.on || s.lockPaused)
    if (d === undefined || !values.on || lockOff || lightGone || goalGone) {
      await this.#end(row, 'dismissed', 'off', now)
      return
    }
    // `untilDayEnd` runs to the end of the nudge's own day (ADR-0066; turned at its `dayTurnsAt`,
    // ADR-0094), and an open lock never outlives that day, whatever the window. A run a portal or
    // an automation started (#525: its key isn't its day) and not yet counted waits for the
    // budget; one whose first step fell due on its day and never went ends with that day. A timed
    // run goes on as before.
    const dayOver = this.#dayOf(d.nudge, now) !== row.day
    const waiting = row.key !== row.day && !row.counted && d.nudge.ownerGoals !== true
    const firstDue = waiting && row.dueAt !== null && Date.parse(row.dueAt) <= now.getTime()
    const heldAllDay =
      dayOver &&
      firstDue &&
      row.dueAt !== null &&
      this.#dayOf(d.nudge, new Date(row.dueAt)) === row.day
    const window = windowOf(d.nudge)
    const over =
      window === 'untilDayEnd'
        ? dayOver
        : now.getTime() >= Date.parse(row.startedAt) + window * 60_000 ||
          heldAllDay ||
          (row.locks && dayOver)
    if (over) {
      await this.#end(row, 'expired', 'window', now)
      return
    }
    if (row.lockPending) {
      // A lock asked for before a restart, sent again to the action, room and lights it was asked
      // of (idempotent per key), never to today's values, while it is still allowed.
      const refused = await this.#steps.lockRefusal(values, row.locks, s)
      const lights = recordedLights(row.lockLights)
      let locked = false
      if (
        refused === null &&
        row.lockAction !== null &&
        (row.lockRoom !== null || lights.length > 0)
      ) {
        // Each light's come-back minutes as the values are now (decision 9: no column of its own);
        // a recorded light no longer listed reads 5 (its run ends as its rule is gone, decision 7).
        const backAfter = backAfterFor(values, lights)
        const to = { action: row.lockAction, room: row.lockRoom, lights, backAfter }
        locked = await this.#steps.lock(row, to, s)
      }
      this.#lockAnswered(row, locked)
    }
    // A started run whose first step is due and not yet gone waits for the budget, as a timed
    // start does before its insert, the reason on its tracking row.
    if (row.snoozedUntil !== null && Date.parse(row.snoozedUntil) > now.getTime()) return
    if (firstDue && (await this.#overBudget(d, values, s, row.day, row.id)) !== null) {
      this.#held(d, row.day, 'budget', row.id)
      return
    }
    let current: Row | null = row
    while (current?.dueAt != null && Date.parse(current.dueAt) <= now.getTime()) {
      current = await this.#step(current, d, values, s, now)
    }
  }

  /**
   * Runs the row's next step: one conditional write advances it (counting the nudge and, for a
   * lock, opening it), then the dispatch. Answers the row as written, or null when another path
   * got there first (a press, an event, an end).
   */
  async #step(
    row: Row,
    d: Declared,
    values: NudgeValues,
    s: NudgeSettings,
    now: Date,
  ): Promise<Row | null> {
    const ladder = ladderOf(d.nudge)
    const i = row.step
    const step = ladder[i]
    const next = ladder[i + 1]
    const dueAt =
      step === undefined || next === undefined
        ? null
        : new Date(now.getTime() + (next.afterMinutes - step.afterMinutes) * 60_000).toISOString()
    // A lock step reads the settings again (ADR-0097): this tick's were read before its portals'
    // hooks ran, and a pause set meanwhile must stop the lock. The switch is written before the
    // pause ends the open runs, so a run it missed sees it here.
    const live = step?.kind === 'lock' ? await this.#settings.get() : s
    let refused =
      step?.kind === 'lock' ? await this.#steps.lockRefusal(values, row.locks, live) : ''
    const target =
      step?.kind === 'lock' && refused === null ? this.#steps.lockTargets(row, values, live) : null
    if (step?.kind === 'lock' && refused === null && target === null) refused = 'no target'
    // The lock is on record, with its room and lights, before its action is called: every end
    // path releases it, and a resend goes to these targets.
    const lockOn =
      target === null
        ? {}
        : {
            lockOpen: true,
            lockPending: true,
            lockAction: s.lockAction,
            lockRoom: target.room,
            lockLights: target.lights.length === 0 ? null : JSON.stringify(target.lights),
            unlockAction: s.unlockAction,
          }
    // A Snooze pressed since the tick read the row wins: the step waits it out.
    const [written] = await this.#db.orm
      .update(nudges)
      .set({ step: i + 1, dueAt, counted: true, ...lockOn, updatedAt: now.toISOString() })
      .where(
        and(
          eq(nudges.id, row.id),
          eq(nudges.state, 'open'),
          eq(nudges.step, i),
          or(isNull(nudges.snoozedUntil), lte(nudges.snoozedUntil, now.toISOString())),
        ),
      )
      .returning()
    if (written === undefined) return null
    if (!row.counted) {
      const { name: nudge, portal, day } = row
      const keyed = this.#eventKey(row)
      this.#publish(NUDGE_STARTED.topic, { nudge, portal, day, lock: row.locks, ...keyed, at: now })
    }
    if (step === undefined) return written
    // Whether the step went, for tracking (#146): a message sent, a cue or a lock answered.
    let went = false
    if (step.kind === 'message') {
      const first = ladder.findIndex((x) => x.kind === 'message') === i
      const text = await this.#nudgeText(d, row)
      const pressed = text === '' ? null : await this.#pressedSince(row, now)
      if (text === '') {
        // Nothing to say now (#780): the step didn't go, and the ladder goes on.
        this.#steps.skip(row, 'message', 'nothing to say')
      } else if (pressed === 'ended') {
        // A press while the hook ran (up to a second) ended the run: nothing goes out after it.
        this.#steps.skip(row, 'message', 'ended')
      } else if (pressed === 'snoozed') {
        // A Snooze pressed while the hook ran: this step goes once the snooze is over, as it would
        // have had the press come a moment earlier.
        await this.#db.orm
          .update(nudges)
          .set({ step: i })
          .where(and(eq(nudges.id, row.id), eq(nudges.state, 'open'), eq(nudges.step, i + 1)))
        this.#steps.skip(row, 'message', 'snoozed')
        return null
      } else {
        const def = this.#defs.get(row.name)
        const status = await this.#steps.message(row, def, text ?? d.nudge.text, step, first)
        went = status === 'sent'
        if (status === 'no-telegram')
          this.#track('message', (tx) => this.#tracking.noTelegram(tx, row.id))
      }
    } else if (step.kind === 'cue') {
      went = await this.#steps.cue(row, step.strength, s)
    } else if (step.kind === 'voice') {
      // Skipped (no saying, not auto, not said) is not a failure: the ladder goes on.
      went = await this.#steps.voice(row, values.saying, s)
    } else if (target !== null) {
      went = await this.#steps.lock(row, { action: s.lockAction, ...target }, s)
      this.#lockAnswered(row, went)
    } else {
      this.#steps.skip(row, 'lock', refused ?? 'refused')
    }
    if (went) this.#track('step', (tx) => this.#tracking.sent(tx, row.id, now))
    return written
  }

  /**
   * The portal's text for a run's message step now (#780): a string to send, '' for nothing to
   * say, or null for the declared text (no hook, or one that answered null, was late or failed:
   * `hook()` logs the plugin's id and the error's name only). Logs the status, never the text.
   */
  async #nudgeText(d: Declared, row: Row): Promise<string | null> {
    const nudgeText = d.plugin.knows?.nudgeText
    if (nudgeText === undefined) return null
    const run = { nudge: row.name, key: row.key, day: row.day }
    const answer = await hook(this.#host, this.#log, d.plugin.manifest.id, 'nudgeText', (ctx) =>
      nudgeText(run, ctx),
    )
    if (typeof answer === 'string') return answer
    this.#log.info({ nudge: row.name, step: 'message', status: 'fallback' }, 'nudge text declared')
    return null
  }

  /**
   * What a press while the hook ran did to the run: 'ended' it, 'snoozed' it past `now`, or null
   * for nothing.
   */
  async #pressedSince(row: Row, now: Date): Promise<'ended' | 'snoozed' | null> {
    const [current] = await this.#db.orm
      .select({ state: nudges.state, snoozedUntil: nudges.snoozedUntil })
      .from(nudges)
      .where(eq(nudges.id, row.id))
      .limit(1)
    if (current?.state !== 'open') return 'ended'
    const until = current.snoozedUntil
    return until !== null && Date.parse(until) > now.getTime() ? 'snoozed' : null
  }

  /**
   * The lock action answered (or refused): no longer pending, and when it locked, the time (#146).
   * A nudge that ended while the call was out owes its unlock again, as the lock may have landed.
   */
  #lockAnswered(row: Row, locked: boolean): void {
    const at = this.#now()
    this.#db.orm.transaction(
      (tx) => {
        tx.update(nudges)
          .set({
            lockPending: false,
            unlockOwed: sql`CASE WHEN ${nudges.state} = 'ended' THEN 1 ELSE ${nudges.unlockOwed} END`,
            // The first time it held, while the run is open (#685): a lock landing after the end
            // held nothing the run counts.
            ...(locked
              ? {
                  lockedAt: sql`CASE WHEN ${nudges.state} = 'open' THEN COALESCE(${nudges.lockedAt}, ${at.toISOString()}) ELSE ${nudges.lockedAt} END`,
                }
              : {}),
          })
          .where(eq(nudges.id, row.id))
          .run()
        if (locked) this.#track('lock', (sp) => this.#tracking.locked(sp, row.id, at), tx)
      },
      { behavior: 'immediate' },
    )
  }

  /**
   * Ends an open nudge: one write (ended, the unlock owed when a lock was open), then the unlock,
   * then its alert closed (`✅ Done` for its event) unless a press answers it, then the event.
   * False when it had already ended.
   */
  async #end(
    row: Row,
    outcome: Outcome,
    by: EndedBy,
    now: Date,
    opts: { pressed?: boolean } = {},
  ): Promise<boolean> {
    // The end and its tracked outcome (#146) are one transaction; a failed outcome never stops it.
    const done = this.#db.orm.transaction(
      (tx) => {
        const [ended] = tx
          .update(nudges)
          .set({
            state: 'ended',
            outcome,
            endedBy: by,
            endedAt: now.toISOString(),
            dueAt: null,
            unlockOwed: sql`${nudges.lockOpen}`,
            updatedAt: now.toISOString(),
          })
          .where(and(eq(nudges.id, row.id), eq(nudges.state, 'open')))
          .returning()
          .all()
        if (ended === undefined) return undefined
        const write = (sp: Tx) => this.#tracking.ended(sp, ended.id, outcome, by, now)
        return { ended, recorded: this.#track('end', write, tx) }
      },
      { behavior: 'immediate' },
    )
    if (done === undefined) return false
    const { ended, recorded } = done
    this.#log.info({ nudge: row.name, outcome, by }, 'nudge ended')
    if (recorded !== null)
      this.#log.info({ nudge: row.name, ...recorded }, 'nudge outcome recorded')
    // A lock call still out is released once it answers (#lockAnswered, then the next tick). A
    // press doesn't wait for the release: it answers inside the alerts' queue, and the release
    // goes on beside it; a failed one stays owed for the job.
    if (ended.unlockOwed && !ended.lockPending) {
      const release = this.#unlock(ended).catch((err: unknown) => {
        const error = err instanceof Error ? err.name : typeof err
        this.#log.warn({ nudge: row.name, error }, 'a nudge release failed; the job tries again')
      })
      if (opts.pressed !== true) await release
    }
    const def = this.#defs.get(row.name)
    if (opts.pressed !== true && def !== undefined) {
      const text = by === 'event' ? { text: '✅ Done' } : undefined
      await this.#alerts
        .forOwner(row.portal)
        .resolve(def, row.key, text)
        .catch((err: unknown) => {
          const error = err instanceof Error ? err.name : typeof err
          this.#log.warn({ nudge: row.name, error }, "a nudge's message could not be closed")
        })
    }
    if (ended.counted) {
      const since = (iso: string) =>
        Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 1000))
      const seconds = since(row.startedAt)
      // How long a lock held the lights (#685): 0 when the lock step was skipped or refused.
      const lockedSeconds = ended.lockedAt === null ? 0 : since(ended.lockedAt)
      const { name: nudge, portal, day } = row
      const lock = row.locks
      this.#publish(NUDGE_ENDED.topic, {
        nudge,
        portal,
        day,
        lock,
        ...this.#eventKey(row),
        outcome,
        by,
        seconds,
        lockedSeconds,
        at: now,
      })
    }
    return true
  }

  /** Calls the unlock action recorded with the lock; clears the debt only when it answered. */
  async #unlock(row: Row): Promise<void> {
    const action = row.unlockAction ?? (await this.#settings.get()).unlockAction
    if (await this.#steps.unlock(row, action)) {
      const at = this.#now()
      this.#db.orm.transaction(
        (tx) => {
          // Not while a lock call is still out: its answer owes this release again.
          tx.update(nudges)
            .set({ unlockOwed: false })
            .where(and(eq(nudges.id, row.id), eq(nudges.lockPending, false)))
            .run()
          // How long the tracked room was locked (#146): to this answer, the outcome untouched.
          this.#track('unlock', (sp) => this.#tracking.unlocked(sp, row.id, at), tx)
        },
        { behavior: 'immediate' },
      )
    }
  }

  /**
   * The owner removed an owner goal (ADR-0094, `nudges.removeGoal`): its open run ends now,
   * `dismissed` by `off` as the next tick would end it, and its lock lets go. False with no open
   * run, or for a nudge that holds no goals.
   */
  async endGoal(name: string, key: string): Promise<boolean> {
    if (!this.#goalNudges.has(name)) return false
    const [row] = await this.#db.orm
      .select()
      .from(nudges)
      .where(and(eq(nudges.name, name), eq(nudges.key, key), eq(nudges.state, 'open')))
    if (row === undefined) return false
    return await this.#end(row, 'dismissed', 'off', this.#now())
  }

  /**
   * The lock rules were paused (ADR-0097): every open run that locks ends now, `dismissed` by
   * `off` as a lock switched off ends it, and each lock lets its lights go. A run with no lock
   * goes on. Answers how many of them held a light. One run's failure is logged and never stops
   * another's release; the next tick ends any run this missed, since the pause is on by then.
   */
  async pauseLocks(): Promise<number> {
    const now = this.#now()
    let held = 0
    for (const row of await this.#rows(eq(nudges.state, 'open'))) {
      if (!row.locks) continue
      await this.#guarded(row.name, async () => {
        if ((await this.#end(row, 'dismissed', 'off', now)) && row.lockOpen) held++
      })
    }
    return held
  }

  /** A press on a nudge's message: Done and Not today end it, Snooze pauses its ladder. */
  async press(name: string, key: string, button: string): Promise<AlertAnswer> {
    const now = this.#now()
    const [row] = await this.#db.orm
      .select()
      .from(nudges)
      .where(and(eq(nudges.name, name), eq(nudges.key, key), eq(nudges.state, 'open')))
    const title = this.#declared().get(name)?.nudge.title ?? 'This nudge'
    if (row === undefined) return { text: `⌛ ${title} is over.`, resolve: true }
    if (button === 'done' || button === 'not') {
      const done = button === 'done'
      await this.#end(row, done ? 'acted' : 'dismissed', 'button', now, { pressed: true })
      return { text: done ? `✅ Done: ${title}` : `🚫 Not today: ${title}`, resolve: true }
    }
    if (button !== 'snooze') return { text: `⚠️ ${title}: that button is unknown.` }
    const { snoozeMinutes } = await this.#settings.get()
    const until = new Date(now.getTime() + snoozeMinutes * 60_000).toISOString()
    // The ladder picks up from the same step once the snooze is over; a lock stays on. With no
    // message left on it, its last message goes again then, so Done and Not today come back.
    const ladder = ladderOf(this.#declared().get(name)?.nudge ?? {})
    const last = ladder.map((x) => x.kind).lastIndexOf('message')
    // The run is read again inside the write: a step may have moved it on, or a press ended it,
    // since the read above, and the snooze always lands on the run as it is now.
    const snoozed = this.#db.orm.transaction(
      (tx) => {
        const [current] = tx
          .select()
          .from(nudges)
          .where(and(eq(nudges.id, row.id), eq(nudges.state, 'open')))
          .all()
        if (current === undefined) return false
        const ahead = ladder.slice(current.step).some((x) => x.kind === 'message')
        const again = !ahead && last >= 0
        const due = again || current.dueAt === null || current.dueAt < until ? until : current.dueAt
        tx.update(nudges)
          .set({
            snoozedUntil: until,
            dueAt: current.dueAt === null && !again ? null : due,
            ...(again ? { step: last } : {}),
            updatedAt: now.toISOString(),
          })
          .where(eq(nudges.id, current.id))
          .run()
        // Counted with the snooze itself (#146): its run ends `snoozed`, not `ignored`.
        this.#track('snooze', (sp) => this.#tracking.snoozed(sp, current.id), tx)
        return true
      },
      { behavior: 'immediate' },
    )
    if (!snoozed) return { text: `⌛ ${title} is over.`, resolve: true }
    this.#log.info({ nudge: name, button }, 'nudge snoozed')
    return { text: `💤 Snoozed for ${String(snoozeMinutes)} minutes: ${title}` }
  }

  /**
   * An event a nudge resolves on: each open nudge of it ends (`acted`, by `event`) once the
   * master's `met` says its want is met for the nudge's own day. A nudge with `resolveOn.key`
   * (#514) ends only the runs the payload's field names (resolvesKey); a payload without it ends
   * none of them.
   */
  async resolveBy(topic: string, payload?: unknown): Promise<void> {
    const now = this.#now()
    for (const d of this.#declared().values()) {
      const on = d.nudge.resolveOn
      if (on?.topic !== topic) continue
      const field = on.key
      const value =
        field === undefined || typeof payload !== 'object' || payload === null
          ? undefined
          : (payload as Record<string, unknown>)[field]
      const open = await this.#db.orm
        .select()
        .from(nudges)
        .where(and(eq(nudges.name, d.nudge.name), eq(nudges.state, 'open')))
      for (const row of open) {
        if (field !== undefined && !resolvesKey(row.key, value)) continue
        if (on.want !== undefined) {
          await this.#masters.refresh()
          const wants = wantsOf(d.plugin.manifest.master, this.#masters.values(row.portal))
          if ((await this.#met(d, on.want, wants[on.want], row.day)) !== true) continue
        }
        await this.#end(row, 'acted', 'event', now)
      }
    }
  }

  /** A nudge event, in the chain of the start that caused it (#525) or a fresh one of the job. */
  #publish(topic: string, payload: Record<string, unknown> & { at: Date }, cause?: Cause): void {
    this.#bus.publish(
      topic,
      { ...payload, at: payload.at.toISOString() },
      { retain: false, cause: cause ?? freshCause('job') },
    )
  }
}
