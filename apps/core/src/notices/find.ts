// What Silas notices by himself (ADR-0095), as pure rules: daily series, goals, rhythms and
// reminders in, the few things that pass the bar out. No AI, no I/O, no clock. The bar is the point:
// dozens of questions are asked a night, so each kind's answers go through Holm's correction
// together, a link must survive `link`'s checks (stats/link.ts), and every kind has a minimum
// history and a minimum size. Most nights the right answer is nothing.
//
// A notice holds ids, kinds, days and numbers. Its words are made when it is read (words.ts), from
// the portals' own labels, so a habit's name is never stored here.
import { z } from 'zod'
import { carryOver, link, LINK_MIN, type LinkResult, type LinkSide } from '../stats/link.ts'
import {
  D_STEPS,
  dayNumber,
  H_STEPS,
  mean,
  median,
  RHO_STEPS,
  round,
  variance,
  weekday,
  type DayValue,
} from '../stats/basics.ts'
import { holm, pOfT, pOfZ } from '../stats/chance.ts'
import { wilson } from '../stats/rate.ts'
import { addDays } from '../time.ts'

/** The kinds, the most useful first: what a kind is worth when the report has to choose. */
export const NOTICE_KINDS = [
  'reminder-ignored',
  'reminder-late',
  'link',
  'rhythm',
  'goal',
  'weekday',
  'change',
] as const
export type NoticeKind = (typeof NOTICE_KINDS)[number]

/** The days a daily series is read over: half a year, so an old habit of life ages out. */
export const HISTORY_DAYS = 182
/** A series whose last value is older than this is no longer recorded, and is not looked at. */
export const STALE_DAYS = 7

// The chance of even one false answer among all a kind's questions in a run. Links and odd weeks are
// asked again as days come in and have the most ways to look real, so their bar is higher: many
// looks at one in a hundred.
const STRICT_ALPHA = 0.01
const OTHER_ALPHA = 0.05

/** Reminders: how far back, and the fewest times one must have gone out. */
export const REMINDER_DAYS = 56
export const REMINDER_MIN = 14
/** Ignored: even the top of the interval of the share acted on is under this. */
const IGNORED_UNDER = 1 / 3
/** Late: the usual time from the reminder to acting, in minutes. */
export const LATE_MIN = 90
/** A run counts for the time its goal has now only when it went out within this of it. */
const SAME_TIME_MIN = 20

/** Change: this week's days with a value, and the four weeks' before. */
const WEEK = 7
const WEEK_MIN = 5
const BEFORE = 28
const BEFORE_MIN = 14
/** ...and how much bigger its swing is than the biggest of any earlier week. */
const SWING_OVER = 1.25
/** Weekday: how far back, and the weeks with both a weekend day and three weekdays. */
const WEEKDAY_DAYS = 84
const WEEKDAY_MIN = 6
/** Goal: the last two weeks against the six before, and the answers each needs. */
export const GOAL_NOW = 14
export const GOAL_BEFORE = 42
const GOAL_MIN = 10
/** Rhythm: the times it happened, and how long past it is still worth a word. */
const RHYTHM_MIN = 6
export const RHYTHM_DAYS = 365
const RHYTHM_OVER = 60

/** A daily series: a catalog entry, and its subject ('' for the portal's own). */
const Ref = z.object({ entry: z.string(), subject: z.string() })
export type Ref = z.output<typeof Ref>
const Side = z.object({ n: z.int(), mean: z.number() })

/** A notice's numbers, by kind: what words.ts turns into a sentence. */
export const Facts = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('link'),
    lever: Ref,
    outcome: Ref,
    /** 1: the outcome is the next morning's. */
    lag: z.literal([0, 1]),
    n: z.int(),
    rho: z.number(),
    /** The outcome's average on days with more of the lever than usual, and on the rest. */
    high: Side,
    low: Side,
  }),
  z.object({ kind: z.literal('change'), metric: Ref, week: Side, before: Side, good: z.boolean() }),
  z.object({
    kind: z.literal('weekday'),
    metric: Ref,
    weekdays: Side,
    weekends: Side,
    weeks: z.int(),
  }),
  z.object({
    kind: z.literal('goal'),
    portal: z.string(),
    want: z.string(),
    now: z.object({ met: z.int(), n: z.int() }),
    before: z.object({ met: z.int(), n: z.int() }),
    good: z.boolean(),
  }),
  z.object({
    kind: z.literal('rhythm'),
    of: Ref,
    last: z.string(),
    /** The usual days from one to the next. */
    every: z.number(),
    times: z.int(),
  }),
  z.object({
    kind: z.literal('reminder-ignored'),
    nudge: z.string(),
    sent: z.int(),
    acted: z.int(),
  }),
  z.object({
    kind: z.literal('reminder-late'),
    nudge: z.string(),
    sent: z.int(),
    acted: z.int(),
    /** The usual minutes from the reminder to acting. */
    minutes: z.int(),
    want: z.string(),
    was: z.string(),
    to: z.string(),
  }),
])
export type Facts = z.output<typeof Facts>

/** One thing that passed the bar. */
export interface Found {
  /** Names the same thing from one night to the next: kind, what it is about, which way. */
  key: string
  kind: NoticeKind
  /** The portals it is about, the first the one it is filed under. */
  portals: string[]
  strength: 'clear' | 'strong'
  /** What it is worth beside the others of a night; higher first. */
  score: number
  facts: Facts
}

/** A daily series worth looking at, from an entry with a `notice`. */
export interface Signal extends Ref {
  portal: string
  role: 'lever' | 'outcome' | 'both' | null
  part: 'morning' | 'day'
  better: 'higher' | 'lower' | null
  points: readonly DayValue[]
}

/** A goal's answers, oldest first; a day the portal can't answer about is left out. */
export interface GoalDays {
  portal: string
  want: string
  days: readonly { day: string; met: boolean }[]
}

/** The owner days a rhythm's thing happened on, oldest first, each once. */
export interface RhythmDays extends Ref {
  portal: string
  days: readonly string[]
}

/** One reminder that is on, its time now, and its tracked runs. */
export interface Reminder {
  portal: string
  nudge: string
  /** The want its time comes from, and that time, "HH:MM"; null when it has none. */
  at: { want: string; time: string } | null
  runs: readonly {
    sent: boolean
    outcome: string | null
    /** The owner's minute of the day it went out. */
    minute: number | null
    /** From going out to acting. */
    seconds: number | null
  }[]
}

export interface FindInput {
  /** The last whole owner day: yesterday. */
  to: string
  signals: readonly Signal[]
  goals: readonly GoalDays[]
  rhythms: readonly RhythmDays[]
  reminders: readonly Reminder[]
}

const refOf = (s: Ref): Ref => ({ entry: s.entry, subject: s.subject })
const keyOf = (s: Ref): string => (s.subject === '' ? s.entry : `${s.entry}/${s.subject}`)
const side = (s: LinkSide): LinkSide => ({ n: s.n, mean: round(s.mean) })
const worth = (kind: NoticeKind, strong: boolean, less = 0): number =>
  (NOTICE_KINDS.length - NOTICE_KINDS.indexOf(kind)) * 2 + (strong ? 3 : 0) - less

/** The lag one lever takes to one outcome, or null when the outcome comes before the lever. */
const lagOf = (lever: Signal, outcome: Signal): 0 | 1 =>
  lever.part === 'day' && outcome.part === 'morning' ? 1 : 0

/** Every lever against every outcome of another portal, each question asked once. */
export function linkPairs(signals: readonly Signal[]): [lever: Signal, outcome: Signal][] {
  const asked = new Set<string>()
  const out: [Signal, Signal][] = []
  // A plain lever first, so a pair of `both`s never takes the question from it the wrong way.
  const levers = signals.filter((s) => s.role === 'lever' || s.role === 'both')
  for (const lever of levers.sort(
    (a, b) => Number(a.role === 'both') - Number(b.role === 'both'),
  )) {
    for (const outcome of signals) {
      if (outcome.role !== 'outcome' && outcome.role !== 'both') continue
      if (outcome.portal === lever.portal) continue
      const lag = lagOf(lever, outcome)
      const pair = [keyOf(lever), keyOf(outcome)]
      // The same day, either way round, is one question.
      const question = lag === 0 ? pair.sort().join(' ') : pair.join(' > ')
      if (asked.has(question)) continue
      asked.add(question)
      out.push([lever, outcome])
    }
  }
  return out
}

function links(signals: readonly Signal[]): Found[] {
  const asked = linkPairs(signals).flatMap(([lever, outcome]) => {
    const lag = lagOf(lever, outcome)
    const r = link(lever.points, outcome.points, lag)
    return r === null ? [] : [{ lever, outcome, lag, r }]
  })
  const holds = holm(
    asked.map((a) => a.r.p),
    STRICT_ALPHA,
  )
  // What the owner is told is the plain averages: they must say the same as the rho.
  const plain = (r: LinkResult) =>
    Math.sign(r.high.mean - r.low.mean) === Math.sign(r.rho) && Math.min(r.high.n, r.low.n) >= 5
  // More of what the owner is cutting down, beside a better day: never told, however sure.
  const tempts = (lever: Signal, outcome: Signal, rho: number) =>
    lever.better === 'lower' && outcome.better !== null && rho > 0 === (outcome.better === 'higher')
  return asked.flatMap(({ lever, outcome, lag, r }, i): Found[] => {
    if (holds[i] !== true || !r.halves || Math.abs(r.rho) < RHO_STEPS[1] || !plain(r)) return []
    if (tempts(lever, outcome, r.rho)) return []
    // Of two things done the same day, which one is the lever is only the portals' order.
    if (lag === 0 && outcome.role === 'both' && tempts(outcome, lever, r.rho)) return []
    const strong = Math.abs(r.rho) >= RHO_STEPS[2]
    return [
      {
        key: `link:${keyOf(lever)}>${keyOf(outcome)}`,
        kind: 'link',
        portals: [lever.portal, outcome.portal],
        strength: strong ? 'strong' : 'clear',
        score: worth('link', strong),
        facts: {
          kind: 'link',
          lever: refOf(lever),
          outcome: refOf(outcome),
          lag,
          n: r.n,
          rho: round(r.rho),
          high: side(r.high),
          low: side(r.low),
        },
      },
    ]
  })
}

/** A's mean against b's, with the sample shrunk for the days' carry-over: its p and size. */
function welch(
  a: readonly number[],
  b: readonly number[],
  carried: number,
): { p: number; d: number } {
  const diff = mean(a) - mean(b)
  const spread = (1 + carried) / (1 - carried)
  const [va, vb] = [(variance(a) / a.length) * spread, (variance(b) / b.length) * spread]
  const pooled = Math.sqrt(
    ((a.length - 1) * variance(a) + (b.length - 1) * variance(b)) / (a.length + b.length - 2),
  )
  if (va + vb === 0) return { p: diff === 0 ? 1 : 0, d: diff === 0 ? 0 : Infinity }
  const df = (va + vb) ** 2 / (va ** 2 / (a.length - 1) + vb ** 2 / (b.length - 1))
  return { p: pOfT(diff / Math.sqrt(va + vb), df), d: diff / pooled }
}

/** The week ending on `end` and the four before it, or null with too few days of either. */
function weekOf(points: readonly DayValue[], end: string) {
  const from = addDays(end, 1 - WEEK)
  const start = addDays(from, -BEFORE)
  const rows = points.filter((p) => p.day >= start && p.day <= end)
  const week = rows.filter((p) => p.day >= from).map((p) => p.value)
  const before = rows.filter((p) => p.day < from).map((p) => p.value)
  if (week.length < WEEK_MIN || before.length < BEFORE_MIN) return null
  // How much a day carries over, from all of the history before this week: a few weeks alone make
  // a wandering series look fresher than it is.
  const past = points.filter((p) => p.day < from)
  const carried = carryOver(
    past.map((p) => dayNumber(p.day)),
    past.map((p) => p.value),
  )
  return { week, before, swing: mean(week) - mean(before), carried }
}

/**
 * This week against the four before. A series that wanders is always a little different from last
 * month, so the swing must also be bigger than any earlier week of its own history had.
 */
function changes(signals: readonly Signal[], to: string): Found[] {
  const asked = signals.flatMap((s) => {
    if (s.better === null) return []
    const now = weekOf(s.points, to)
    if (now === null) return []
    const first = s.points[0]?.day ?? to
    const earlier: number[] = []
    for (let end = addDays(to, -WEEK); end > first; end = addDays(end, -WEEK)) {
      const then = weekOf(s.points, end)
      if (then !== null) earlier.push(Math.abs(then.swing))
    }
    if (Math.abs(now.swing) <= SWING_OVER * Math.max(0, ...earlier)) return []
    const { week: a, before: b, carried } = now
    return [{ s, a, b, ...welch(a, b, carried) }]
  })
  const holds = holm(
    asked.map((q) => q.p),
    STRICT_ALPHA,
  )
  return asked.flatMap(({ s, a, b, d }, i): Found[] => {
    if (holds[i] !== true || Math.abs(d) < D_STEPS[2]) return []
    const good = d > 0 === (s.better === 'higher')
    const strong = Math.abs(d) >= 2 * D_STEPS[2]
    return [
      {
        key: `change:${keyOf(s)}:${d > 0 ? 'up' : 'down'}`,
        kind: 'change',
        portals: [s.portal],
        strength: strong ? 'strong' : 'clear',
        // Going well needs no one's attention: it gives way to what does.
        score: worth('change', strong, good ? 2 : 0),
        facts: {
          kind: 'change',
          metric: refOf(s),
          week: { n: a.length, mean: round(mean(a)) },
          before: { n: b.length, mean: round(mean(b)) },
          good,
        },
      },
    ]
  })
}

/**
 * Weekends against weekdays, each week against itself, so a season that drifts is no difference
 * between the two.
 */
function weekdays(signals: readonly Signal[], to: string): Found[] {
  const asked = signals.flatMap((s) => {
    if (s.better === null) return []
    const rows = s.points.filter((p) => p.day > addDays(to, -WEEKDAY_DAYS) && p.day <= to)
    const weeks = new Map<number, { on: number[]; off: number[] }>()
    for (const p of rows) {
      // Weeks start on Monday: day 4 of 1970 was one.
      const week = Math.floor((dayNumber(p.day) + 3) / 7)
      const w = weeks.get(week) ?? { on: [], off: [] }
      if ([0, 6].includes(weekday(p.day))) w.on.push(p.value)
      else w.off.push(p.value)
      weeks.set(week, w)
    }
    const whole = [...weeks.values()].filter((w) => w.on.length > 0 && w.off.length >= 3)
    if (whole.length < WEEKDAY_MIN) return []
    const diffs = whole.map((w) => mean(w.on) - mean(w.off))
    const se = Math.sqrt(variance(diffs) / diffs.length)
    const diff = mean(diffs)
    const p = se === 0 ? (diff === 0 ? 1 : 0) : pOfT(diff / se, diffs.length - 1)
    const [on, off] = [whole.flatMap((w) => w.on), whole.flatMap((w) => w.off)]
    const sd = Math.sqrt(
      ((on.length - 1) * variance(on) + (off.length - 1) * variance(off)) /
        (on.length + off.length - 2),
    )
    const d = sd === 0 ? (diff === 0 ? 0 : Infinity) : (mean(on) - mean(off)) / sd
    return [{ s, p, d, on, off, weeks: whole.length }]
  })
  const holds = holm(
    asked.map((q) => q.p),
    OTHER_ALPHA,
  )
  return asked.flatMap(({ s, d, on, off, weeks }, i): Found[] => {
    if (holds[i] !== true || Math.abs(d) < D_STEPS[2]) return []
    const strong = Math.abs(d) >= 2 * D_STEPS[2]
    return [
      {
        key: `weekday:${keyOf(s)}:${d > 0 ? 'up' : 'down'}`,
        kind: 'weekday',
        portals: [s.portal],
        strength: strong ? 'strong' : 'clear',
        score: worth('weekday', strong),
        facts: {
          kind: 'weekday',
          metric: refOf(s),
          weekdays: { n: off.length, mean: round(mean(off)) },
          weekends: { n: on.length, mean: round(mean(on)) },
          weeks,
        },
      },
    ]
  })
}

function goals(list: readonly GoalDays[], to: string): Found[] {
  const asked = list.flatMap((g) => {
    // The days before it was ever met say nothing: the portal may not have been in use.
    const first = g.days.findIndex((d) => d.met)
    if (first === -1) return []
    const from = addDays(to, 1 - GOAL_NOW)
    const rows = g.days.slice(first)
    const now = rows.filter((d) => d.day >= from && d.day <= to)
    const before = rows.filter((d) => d.day < from)
    if (now.length < GOAL_MIN || before.length < GOAL_MIN) return []
    const [a, b] = [now.filter((d) => d.met).length, before.filter((d) => d.met).length]
    const [pa, pb] = [a / now.length, b / before.length]
    const both = (a + b) / (now.length + before.length)
    const se = Math.sqrt(both * (1 - both) * (1 / now.length + 1 / before.length))
    const h = 2 * Math.asin(Math.sqrt(pa)) - 2 * Math.asin(Math.sqrt(pb))
    const p = se === 0 ? 1 : pOfZ((pa - pb) / se)
    return [{ g, h, p, now: { met: a, n: now.length }, before: { met: b, n: before.length } }]
  })
  const holds = holm(
    asked.map((q) => q.p),
    OTHER_ALPHA,
  )
  return asked.flatMap(({ g, h, now, before }, i): Found[] => {
    if (holds[i] !== true || Math.abs(h) < H_STEPS[2]) return []
    const strong = Math.abs(h) >= 2 * H_STEPS[2]
    return [
      {
        key: `goal:${g.portal}.${g.want}:${h > 0 ? 'up' : 'down'}`,
        kind: 'goal',
        portals: [g.portal],
        strength: strong ? 'strong' : 'clear',
        score: worth('goal', strong, h > 0 ? 4 : 0),
        facts: { kind: 'goal', portal: g.portal, want: g.want, now, before, good: h > 0 },
      },
    ]
  })
}

/** A steady habit that stopped, judged by its own gaps: an irregular one has no rhythm to break. */
function rhythms(list: readonly RhythmDays[], to: string): Found[] {
  return list.flatMap((r): Found[] => {
    const days = r.days.map(dayNumber)
    const last = r.days.at(-1)
    if (last === undefined || days.length < RHYTHM_MIN) return []
    const gaps = days.slice(1).map((d, i) => d - (days[i] ?? 0))
    const every = median(gaps)
    const longest = Math.max(...gaps)
    const steady = gaps.filter((g) => Math.abs(g - every) <= Math.max(1, every / 4)).length
    const since = dayNumber(to) - dayNumber(last)
    if (steady / gaps.length < 0.75 || since > RHYTHM_OVER + every) return []
    // Over twice its usual gap, and longer than it ever was: at least three days late.
    if (since < Math.max(2 * every, every + 3) || since <= longest) return []
    const strong = since >= 3 * every + 3
    return [
      {
        key: `rhythm:${keyOf(r)}`,
        kind: 'rhythm',
        portals: [r.portal],
        strength: strong ? 'strong' : 'clear',
        score: worth('rhythm', strong),
        facts: { kind: 'rhythm', of: refOf(r), last, every: round(every), times: days.length },
      },
    ]
  })
}

const minuteOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
const timeOf = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`

/** A reminder that is ignored, or whose goal is always met hours late (#154). */
function reminders(list: readonly Reminder[]): Found[] {
  return list.flatMap((r): Found[] => {
    // Only the runs at the time it has now: a goal the owner moved starts with a clean slate.
    const at = r.at === null ? null : minuteOf(r.at.time)
    const runs = r.runs.filter(
      (x) => at === null || x.minute === null || Math.abs(x.minute - at) <= SAME_TIME_MIN,
    )
    // A dodged day is one the thing was done on before the reminder: it says nothing of it.
    const sent = runs.filter((x) => x.sent && x.outcome !== null && x.outcome !== 'dodged')
    const acted = sent.filter((x) => x.outcome === 'acted')
    if (sent.length < REMINDER_MIN) return []
    const share = wilson(acted.length, sent.length)
    if (share.high < IGNORED_UNDER) {
      const strong = share.high < IGNORED_UNDER / 1.5
      return [
        {
          key: `reminder-ignored:${r.nudge}`,
          kind: 'reminder-ignored',
          portals: [r.portal],
          strength: strong ? 'strong' : 'clear',
          score: worth('reminder-ignored', strong),
          facts: {
            kind: 'reminder-ignored',
            nudge: r.nudge,
            sent: sent.length,
            acted: acted.length,
          },
        },
      ]
    }
    if (r.at === null || acted.length <= sent.length / 2) return []
    const late = acted.flatMap((x) =>
      x.seconds === null || x.minute === null
        ? []
        : [{ after: x.seconds / 60, clock: x.minute + x.seconds / 60 }],
    )
    if (late.length < REMINDER_MIN / 2) return []
    const minutes = Math.round(median(late.map((x) => x.after)))
    // Done by the time on most days: the reminder is for the others, and the time is right.
    const dodged = runs.filter((x) => x.outcome === 'dodged').length
    if (minutes < LATE_MIN || dodged > sent.length) return []
    const usual = Math.round(median(late.map((x) => x.clock)) / 30) * 30
    if (usual >= 24 * 60) return []
    const strong = minutes >= 2 * LATE_MIN
    return [
      {
        key: `reminder-late:${r.nudge}`,
        kind: 'reminder-late',
        portals: [r.portal],
        strength: strong ? 'strong' : 'clear',
        score: worth('reminder-late', strong),
        facts: {
          kind: 'reminder-late',
          nudge: r.nudge,
          sent: sent.length,
          acted: acted.length,
          minutes,
          want: r.at.want,
          was: r.at.time,
          to: timeOf(usual),
        },
      },
    ]
  })
}

/** Everything that passes the bar, the most useful first. */
export function find(input: FindInput): Found[] {
  const { to } = input
  const from = addDays(to, 1 - HISTORY_DAYS)
  const signals = input.signals
    .map((s) => ({ ...s, points: s.points.filter((p) => p.day >= from && p.day <= to) }))
    .filter((s) => (s.points.at(-1)?.day ?? '') > addDays(to, -STALE_DAYS))
  return [
    ...reminders(input.reminders),
    ...links(signals),
    ...rhythms(input.rhythms, to),
    ...goals(input.goals, to),
    ...weekdays(signals, to),
    ...changes(signals, to),
  ].sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1))
}

/**
 * What one more thing recorded would let Silas tell: the signal nearest to enough days for a link,
 * and how many more it needs. Null when every one has enough, or there are none.
 */
export function nearest(input: FindInput): (Ref & { days: number; more: number }) | null {
  const short = input.signals
    .filter((s) => s.role !== null && s.points.length < LINK_MIN)
    .filter((s) => (s.points.at(-1)?.day ?? '') > addDays(input.to, -STALE_DAYS))
    .sort((a, b) => b.points.length - a.points.length)[0]
  if (short === undefined) return null
  const days = short.points.length
  return { ...refOf(short), days, more: LINK_MIN - days }
}
