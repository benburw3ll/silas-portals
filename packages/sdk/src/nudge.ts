// Nudges (#145, ADR-0033): a timed cue a portal master declares and core runs, with no AI. A
// nudge starts at one of the portal's wants' times (or from the portal's code), climbs a short
// ladder of typed steps, and ends when its event resolves it, a button is pressed, its window
// closes or a switch turns it off; a lock nudge ends with its owner day at the latest. Nudges go
// at any hour (ADR-0066). Every nudge ships off; the owner switches each one on, and a
// light step also needs its action at `may: auto`. This file is data and checks only.
import { isNamedEvent } from './event.ts'
import { MAX_NAME_LENGTH, QUALIFIED_NAME } from './names.ts'

/**
 * One rung of a nudge's ladder, `afterMinutes` after the nudge started. A `message` goes to
 * Telegram with Done, Snooze and Not today buttons; a `cue` is a breath of light that changes no
 * light's state; a `lock` holds a room's lights in one colour until the nudge ends, and every way
 * a nudge ends releases it; a `voice` makes a speaker say the saying the owner chose for the
 * nudge (#495), through the nudge settings' say action, and is skipped until the owner chose one.
 */
export type NudgeStep =
  | { kind: 'message'; afterMinutes: number; silent?: boolean }
  | { kind: 'cue'; afterMinutes: number; strength: 'short' | 'long' }
  | { kind: 'lock'; afterMinutes: number }
  | { kind: 'voice'; afterMinutes: number }

/** A nudge as a portal master declares it, beside its check-ins. */
export interface MasterNudge {
  /** "<plugin id>.<name>". */
  name: string
  title: string
  /** One line for the hub: what the nudge is for. */
  description: string
  /** The message's text, light Markdown, written by the plugin: never AI. */
  text: string
  /** Start at the time of day in this want (a "HH:MM" want), unless the want is already met. */
  startAt?: { want: string }
  /**
   * The portal's own event that can resolve the nudge. With `want`, core then asks the master's
   * `met(want, day)` for the nudge's own day, so a coarse event resolves it only once it is met.
   * With `key` (#514), the name of a field of the event's payload: the event then resolves only
   * the runs that field names, those whose key is its value or starts with its value and a "/"
   * (one subject's runs, such as "<habit id>/09"). Without it, the event resolves every open run.
   */
  resolveOn?: { topic: string; want?: string; key?: string }
  /**
   * How long after the start acting still counts, in minutes, or `untilDayEnd`: to the end of
   * the run's owner day. The default is DEFAULT_WINDOW_MINUTES, and `untilDayEnd` for a ladder
   * with a lock step. `untilQuiet` is a deprecated alias of `untilDayEnd` (ADR-0066).
   */
  window?: 'untilDayEnd' | 'untilQuiet' | number
  /** At most MAX_LADDER_STEPS steps and one lock; DEFAULT_LADDER when not given. */
  ladder?: readonly NudgeStep[]
  /** The most of the daily budget this nudge may use, from 0 to 1; the owner's value wins. */
  share?: number
  /**
   * @deprecated There are no quiet hours (ADR-0066): accepted so an older portal still loads,
   * and ignored.
   */
  quietHours?: { from: string; to: string }
  /**
   * ADR-0094: a lock nudge whose runs come from the owner's goals, one run per goal key and day,
   * each at its goal's time and holding its goal's lights; no `startAt`. A goal exists only after
   * the owner's click (`nudges.setLight` with a key), never by a default. The master's
   * `knows.goalMet` says whether a goal is done on a day.
   */
  ownerGoals?: true
  /**
   * "HH:MM" from "00:00" to "06:00" (default "00:00"): the local time this nudge's runs' day turns
   * (ADR-0094). It sets a run's day, `untilDayEnd` and a lock's latest end: with "04:00", a run
   * started at 23:00 lasts until 04:00 the next morning, and a time before "04:00" belongs to the
   * night that ends the day.
   */
  dayTurnsAt?: string
}

/** The most goals one `ownerGoals` nudge holds (ADR-0094). */
export const MAX_OWNER_GOALS = 20
/** The longest title an owner goal may have (ADR-0094). */
export const MAX_GOAL_TITLE_CHARS = 80
/** A goal's key: EventId-compatible, so it can ride on core.nudge* events (ADR-0094). */
export const GOAL_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
/** The latest a nudge's day may turn (ADR-0094). */
export const MAX_DAY_TURN = '06:00'

/**
 * A nudge's `dayTurnsAt` as minutes after midnight: 0 when it gives none, or one the manifest
 * checks would refuse.
 */
export function dayTurnMinutes(n: Pick<MasterNudge, 'dayTurnsAt'>): number {
  const at = n.dayTurnsAt
  if (typeof at !== 'string' || !/^0\d:[0-5]\d$/.test(at) || at > MAX_DAY_TURN) return 0
  return Number(at.slice(0, 2)) * 60 + Number(at.slice(3, 5))
}

/** The longest key a start may give (`ctx.nudges.start`, #525). */
export const MAX_NUDGE_KEY_CHARS = 64

/** A `resolveOn.key`: the name of a field of the event's payload. */
const PAYLOAD_FIELD = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

/**
 * Whether the value of an event's `resolveOn.key` field names a run (#514): the run's key itself,
 * or its subject, the part before the key's first "/". A value that isn't a non-empty string
 * names no run.
 */
export function resolvesKey(runKey: string, value: unknown): boolean {
  if (typeof value !== 'string' || value === '') return false
  return runKey === value || runKey.startsWith(`${value}/`)
}

/**
 * What a start answers (#525). `held`: the budget holds its first step back, as it holds a
 * timed start; a run still held when its day ends ends with nothing sent. `off`: the
 * owner has the nudge off, so nothing starts. `running`: a run with this key is open. `ended`: a
 * run with this key already ended today. `dodged`: its want is already met, so the run was
 * recorded dodged and nothing is sent. `unknown`: no running portal declares the nudge.
 */
export type NudgeStartAnswer =
  | { started: true; held?: 'budget' }
  | { started: false; reason: 'off' | 'running' | 'ended' | 'dodged' | 'unknown' }

/** A portal's nudges, as core hands them to its code (`ctx.nudges`). */
export interface PluginNudges {
  /**
   * Starts one of this portal's own nudges now (`<id>.<name>`), with a key of 1 to
   * MAX_NUDGE_KEY_CHARS characters that tells its runs apart (one run per nudge, key and owner
   * day; a bare day, "YYYY-MM-DD", is a timed run's key and is refused). It runs as a timed start
   * does: the owner's switch, the master's values, its want's `met` and the budget.
   * Throws for another portal's nudge or a key out of range (a bug). Log the key's length, never
   * the key.
   */
  start(nudge: string, key: string): Promise<NudgeStartAnswer>
  /**
   * Ends the open run of one of this portal's own nudges (`<id>.<name>`) whose key is `key` (a
   * timed run's key is its owner day, "YYYY-MM-DD") as `dismissed` (#1216): the owner closed what
   * it was about another way, such as ending the day, so it is neither acted nor ignored. Its
   * message loses its buttons and nothing more is sent. Answers whether a run ended: false when
   * none was open, and where nudges don't run. Throws for another portal's nudge or a key out of
   * range (a bug). Log the key's length, never the key.
   */
  end(nudge: string, key: string): Promise<boolean>
  /**
   * Whether the owner has one of this portal's own nudges (`<id>.<name>`) switched on: false
   * for one that is off or not declared, and where nudges don't run. A portal reads it before
   * work done only for that nudge, such as an AI call ahead of its text (#1127). Throws for
   * another portal's nudge (a bug).
   */
  on(nudge: string): Promise<boolean>
}

/** The most steps a declared ladder may have. */
export const MAX_LADDER_STEPS = 3
/** A nudge's window when it declares none and its ladder has no lock step. */
export const DEFAULT_WINDOW_MINUTES = 120
/** The longest a declared window may be: a day. */
export const MAX_WINDOW_MINUTES = 1_440
/** The longest message text. */
export const MAX_NUDGE_TEXT_CHARS = 600

/**
 * Core's ladder for a nudge that declares none: a quiet message at once, a short cue at 20
 * minutes, then at 45 the message again with sound and a long cue. It is core's, so it may hold
 * the two steps at 45 that a declared ladder couldn't.
 */
export const DEFAULT_LADDER: readonly NudgeStep[] = [
  { kind: 'message', afterMinutes: 0, silent: true },
  { kind: 'cue', afterMinutes: 20, strength: 'short' },
  { kind: 'message', afterMinutes: 45 },
  { kind: 'cue', afterMinutes: 45, strength: 'long' },
]

/** A nudge's ladder as core runs it. */
export const ladderOf = (n: Pick<MasterNudge, 'ladder'>): readonly NudgeStep[] =>
  n.ladder ?? DEFAULT_LADDER

/** Whether a nudge's ladder has a lock step. */
export const hasLockStep = (n: Pick<MasterNudge, 'ladder'>): boolean =>
  ladderOf(n).some((s) => s.kind === 'lock')

/** A nudge's window as core runs it: `untilDayEnd` for the deprecated `untilQuiet` too. */
export const windowOf = (n: Pick<MasterNudge, 'ladder' | 'window'>): 'untilDayEnd' | number =>
  n.window === 'untilQuiet' || n.window === 'untilDayEnd'
    ? 'untilDayEnd'
    : (n.window ?? (hasLockStep(n) ? 'untilDayEnd' : DEFAULT_WINDOW_MINUTES))

const minutes = (v: unknown, max: number): boolean =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max
const line = (s: unknown, max: number): boolean =>
  typeof s === 'string' && s.trim() !== '' && s.length <= max && !/[\r\n]/.test(s)

/** A step's problem, or null. */
function stepProblem(s: NudgeStep): string | null {
  const step = s as { kind?: unknown; afterMinutes?: unknown; strength?: unknown }
  if (!minutes(step.afterMinutes, MAX_WINDOW_MINUTES)) {
    return `afterMinutes is a whole number from 0 to ${String(MAX_WINDOW_MINUTES)}`
  }
  if (step.kind === 'message' || step.kind === 'lock' || step.kind === 'voice') return null
  if (step.kind === 'cue') {
    return step.strength === 'short' || step.strength === 'long' ? null : 'a cue is short or long'
  }
  return 'a step is a message, a cue, a lock or a voice'
}

/**
 * Problems with one declared nudge (masterProblems checks its prefix and that it is listed once):
 * its name (a qualified name like an action's, so it fits an event's id and has one dot), its
 * text, its wants (a start time must be a time-of-day want), its event (one of the portal's own
 * named events, and one it declares when `events` is given), its window and its ladder, whose
 * every step comes before the window ends.
 */
export function nudgeProblems(
  id: string,
  n: MasterNudge,
  own: {
    /** The master's wants by field, with their kinds. */
    wants: ReadonlyMap<string, string | null>
    /** The portal's own event topics; without them only the prefix is checked. */
    events?: readonly string[]
  },
  maxLine: number,
): string[] {
  const problems: string[] = []
  const say = (p: string) => problems.push(`nudge "${n.name}": ${p}`)
  if (!QUALIFIED_NAME.test(n.name) || n.name.length > MAX_NAME_LENGTH) {
    say(`the name is "<plugin>.<name>", ${String(MAX_NAME_LENGTH)} characters at most`)
  }
  if (!line(n.description, maxLine)) {
    say(`the description is one line, ${String(maxLine)} characters at most`)
  }
  if (typeof n.text !== 'string' || n.text.trim() === '' || n.text.length > MAX_NUDGE_TEXT_CHARS) {
    say(`the text is ${String(MAX_NUDGE_TEXT_CHARS)} characters at most, and not empty`)
  }
  if (n.startAt !== undefined) {
    const kind = own.wants.get(n.startAt.want)
    if (kind === undefined) say(`startAt names "${n.startAt.want}", not one of its wants`)
    else if (kind !== 'time') say(`startAt names "${n.startAt.want}", not a time-of-day want`)
  }
  if (n.resolveOn !== undefined) {
    const { topic, want, key } = n.resolveOn
    const mine = topic.startsWith(`${id}.`) && isNamedEvent(topic)
    if (!mine || (own.events !== undefined && !own.events.includes(topic))) {
      say(`resolveOn names "${topic}", not one of its own named events`)
    }
    if (want !== undefined && !own.wants.has(want)) {
      say(`resolveOn names "${want}", not one of its wants`)
    }
    if (key !== undefined && (typeof key !== 'string' || !PAYLOAD_FIELD.test(key))) {
      say('resolveOn.key is the name of one field of the event')
    }
    // A timed run's key is its day, which no event's field names: it could never be resolved.
    if (key !== undefined && n.startAt !== undefined) {
      say('resolveOn.key is for started runs; a nudge with startAt has none')
    }
  }
  if (
    n.window !== undefined &&
    n.window !== 'untilDayEnd' &&
    n.window !== 'untilQuiet' &&
    !minutes(n.window, MAX_WINDOW_MINUTES)
  ) {
    say(
      `the window is "untilDayEnd" or a whole number of minutes up to ${String(MAX_WINDOW_MINUTES)}`,
    )
  }
  if (n.window === 0) say('the window is at least a minute')
  if (n.ladder !== undefined) {
    if (!Array.isArray(n.ladder) || n.ladder.length === 0) say('the ladder has at least one step')
    else if (n.ladder.length > MAX_LADDER_STEPS) {
      say(`the ladder has at most ${String(MAX_LADDER_STEPS)} steps`)
    }
    const steps: readonly NudgeStep[] = Array.isArray(n.ladder) ? n.ladder : []
    if (steps.filter((s) => s.kind === 'lock').length > 1) say('the ladder has at most one lock')
    steps.forEach((s, i) => {
      const p = stepProblem(s)
      if (p !== null) say(`step ${String(i + 1)}: ${p}`)
      const before = steps[i - 1]
      if (before !== undefined && s.afterMinutes < before.afterMinutes) {
        say(`step ${String(i + 1)} comes before the step above it`)
      }
    })
  }
  // Core ends a run when its window does, before any step due then: such a step never goes.
  const end = windowOf(n)
  const rungs = ladderOf(n)
  const timed = typeof end === 'number' && end > 0 && minutes(end, MAX_WINDOW_MINUTES)
  if (timed && Array.isArray(rungs)) {
    const whose = n.ladder === undefined ? " of core's ladder (it declares none)" : ''
    rungs.forEach((s, i) => {
      const at = (s as { afterMinutes?: unknown }).afterMinutes
      if (typeof at === 'number' && at >= end) {
        say(
          `step ${String(i + 1)}${whose} comes at ${String(at)} minutes, at or after the window (${String(end)} minutes), so it never goes`,
        )
      }
    })
  }
  if (n.share !== undefined && !(typeof n.share === 'number' && n.share >= 0 && n.share <= 1)) {
    say('the share is from 0 to 1')
  }
  // ADR-0094: the owner's goals start each run, at each goal's own time, and hold its lights.
  if (n.ownerGoals !== undefined) {
    // A plain-JS manifest may say false: only true is a value.
    if ((n.ownerGoals as unknown) !== true) say('ownerGoals is true or left out')
    if (n.startAt !== undefined) say("ownerGoals starts at each goal's time: it takes no startAt")
    const rungs: unknown = ladderOf(n)
    const locks = Array.isArray(rungs) && rungs.some((s) => (s as NudgeStep).kind === 'lock')
    if (!locks) say("ownerGoals holds each goal's lights: its ladder needs a lock step")
  }
  if (n.dayTurnsAt !== undefined) {
    const at = n.dayTurnsAt
    const fits = typeof at === 'string' && /^0\d:[0-5]\d$/.test(at) && at <= MAX_DAY_TURN
    if (!fits) say(`dayTurnsAt is "HH:MM" from "00:00" to "${MAX_DAY_TURN}"`)
  }
  return problems
}
