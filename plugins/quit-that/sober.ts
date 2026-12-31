// The sober counter's maths and words, shared by the server (its actions, the bot, the glance
// line) and the widget (the body, the graphs and the console card), so every door counts a streak
// the same way and says it in the same words. Pure: no Node, no React, no clock of its own (`now`
// and the owner's `today` are passed in).
//
// A counter is a list of streaks, oldest first, the last one open. A reset ends the open streak
// and starts the next at the same moment, not yet confirmed: the day after, the owner is asked
// whether they are still not sober. "Yes" moves that streak's start to the answer's moment (the
// lapse grew), "No" confirms it. So the time between two streaks is a lapse, and a streak's start
// is always the last moment the owner was known not sober.

const MIN_MS = 60_000
const DAY_MIN = 1440
const DAY_MS = 86_400_000

/** One streak as the maths reads it: its two moments (UTC ISO) and the owner's days they fell on. */
export interface SoberSpan {
  startedAt: string
  endedAt: string | null
  startDay: string
  endDay: string | null
}

const at = (t: string | Date): number => (typeof t === 'string' ? Date.parse(t) : t.getTime())
const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`)
const dayAfter = (day: string, n = 1): string =>
  new Date(dayMs(day) + n * DAY_MS).toISOString().slice(0, 10)
const daysFrom = (from: string, to: string): number =>
  Math.round((dayMs(to) - dayMs(from)) / DAY_MS)

/** Whole minutes from one moment to another, never below 0. */
export const minutesBetween = (from: string | Date, to: string | Date): number =>
  Math.max(0, Math.floor((at(to) - at(from)) / MIN_MS))

/** A streak's length in whole minutes: to its end, or to `now` while it is open. */
export const spanMinutes = (s: SoberSpan, now: Date): number =>
  minutesBetween(s.startedAt, s.endedAt ?? now)

/**
 * Where a counter stands: `sober` while its open streak is confirmed; after a reset `waiting` for
 * the rest of that owner's day, then `asking` (the question is due) until it is answered.
 */
export type SoberState = 'sober' | 'waiting' | 'asking'

export function soberState(
  open: { startDay: string; confirmed: boolean },
  today: string,
): SoberState {
  if (open.confirmed) return 'sober'
  return today > open.startDay ? 'asking' : 'waiting'
}

// ── The clock ───────────────────────────────────────────────────────────────────────────────

export interface ClockParts {
  days: number
  hours: number
  minutes: number
  seconds: number
}

/** The time since `since` at `now`, as the big clock's parts. */
export function clockParts(since: string | Date, now: Date): ClockParts {
  const s = Math.max(0, Math.floor((at(now) - at(since)) / 1000))
  return {
    days: Math.floor(s / 86_400),
    hours: Math.floor((s % 86_400) / 3600),
    minutes: Math.floor((s % 3600) / 60),
    seconds: s % 60,
  }
}

export const pad2 = (n: number): string => String(n).padStart(2, '0')

/** "45m", "14h 05m", "12d 4h", "120d": a streak in words, two units under 100 days. */
export function spanWords(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes))
  if (m < 60) return `${String(m)}m`
  if (m < DAY_MIN) {
    const rest = m % 60
    return rest === 0
      ? `${String(Math.floor(m / 60))}h`
      : `${String(Math.floor(m / 60))}h ${pad2(rest)}m`
  }
  const d = Math.floor(m / DAY_MIN)
  const h = Math.floor((m % DAY_MIN) / 60)
  return d >= 100 || h === 0 ? `${String(d)}d` : `${String(d)}d ${String(h)}h`
}

/** "45m", "14h", "4.5d", "21d": one figure for a stat; a tenth of a day under 10 days. */
export function spanShort(minutes: number): string {
  const m = Math.max(0, minutes)
  if (m < 60) return `${String(Math.floor(m))}m`
  if (m < DAY_MIN) return `${String(Math.floor(m / 60))}h`
  const d = m / DAY_MIN
  return d < 10 ? `${String(Math.floor(d * 10) / 10)}d` : `${String(Math.floor(d))}d`
}

/** "1 day", "12 days". */
export const dayCount = (n: number): string => (n === 1 ? '1 day' : `${String(n)} days`)

// ── Milestones ──────────────────────────────────────────────────────────────────────────────

/** The milestones in whole days; past the last, every further year is one. */
export const MILESTONE_DAYS: readonly number[] = [
  1, 2, 3, 5, 7, 10, 14, 21, 30, 45, 60, 90, 120, 150, 180, 270, 365, 500, 730, 1000, 1095, 1460,
  1825,
]

/** "1 day", "1 week", "30 days", "1 year", "1,000 days". */
export function milestoneLabel(days: number): string {
  if (days === 1) return '1 day'
  if (days === 7) return '1 week'
  if (days === 14) return '2 weeks'
  if (days === 21) return '3 weeks'
  if (days % 365 === 0) return days === 365 ? '1 year' : `${String(days / 365)} years`
  return `${days.toLocaleString('en-US')} days`
}

/** The first milestone after `days`: the list's, then the next whole year. */
function milestoneAfter(days: number): number {
  const listed = MILESTONE_DAYS.find((d) => d > days)
  return listed ?? (Math.floor(days / 365) + 1) * 365
}

/** The last milestone at or under `days`, 0 with none. */
function milestoneAtOrUnder(days: number): number {
  const last = MILESTONE_DAYS.at(-1) ?? 0
  if (days >= last + 365) return Math.floor(days / 365) * 365
  let found = 0
  for (const d of MILESTONE_DAYS) if (d <= days) found = d
  return found
}

export interface NextMilestone {
  days: number
  label: string
  /** Whole minutes still to go. */
  minutesLeft: number
  /** How far along from the milestone before it, 0 to 1. */
  fraction: number
}

/** The milestone a streak of `minutes` reaches next. */
export function nextMilestone(minutes: number): NextMilestone {
  const m = Math.max(0, minutes)
  const whole = Math.floor(m / DAY_MIN)
  const next = milestoneAfter(whole)
  const prev = milestoneAtOrUnder(whole)
  const span = (next - prev) * DAY_MIN
  return {
    days: next,
    label: milestoneLabel(next),
    minutesLeft: Math.max(0, next * DAY_MIN - Math.floor(m)),
    fraction: span <= 0 ? 0 : Math.min(1, Math.max(0, (m - prev * DAY_MIN) / span)),
  }
}

/** Every milestone a streak of `minutes` has reached, smallest first. */
export function milestonesReached(minutes: number): number[] {
  const whole = Math.floor(Math.max(0, minutes) / DAY_MIN)
  const listed = MILESTONE_DAYS.filter((d) => d <= whole)
  const last = MILESTONE_DAYS.at(-1) ?? 0
  for (let d = (Math.floor(last / 365) + 1) * 365; d <= whole; d += 365) listed.push(d)
  return listed
}

/** The moment a streak that began at `since` reaches `days` days. */
export const milestoneAt = (since: string, days: number): Date =>
  new Date(at(since) + days * DAY_MS)

// ── The numbers ─────────────────────────────────────────────────────────────────────────────

export interface SoberStatsData {
  /** Streaks that ended: every reset of a confirmed streak. */
  resets: number
  /** The longest streak in minutes, the open one included. */
  bestMinutes: number
  /** The open streak is the longest yet (or ties it). */
  bestIsCurrent: boolean
  /** The longest ended streak; null with none. */
  bestEndedMinutes: number | null
  /** The mean and the median of the ended streaks; null with none. */
  averageMinutes: number | null
  medianMinutes: number | null
  /** Every streak's minutes, the open one to now. */
  totalMinutes: number
  /** The owner's days from the first start to today, both counted, less any still unanswered. */
  trackedDays: number
  /** Those days with no reset on them and outside every lapse. */
  soberDays: number
  /** Resets in the last 30 and 90 owner's days, today included. */
  resets30: number
  resets90: number
  /** The open streak's place among all by length: 1 is the longest. */
  rank: number
  /** The mean of the last ended streaks against the same number before them; null under 2. */
  trend: { recentMinutes: number; beforeMinutes: number; count: number } | null
  /** The mean days a lapse took, the reset's day counted; null with no reset. */
  lapseDays: number | null
}

const mean = (xs: readonly number[]): number => xs.reduce((n, x) => n + x, 0) / xs.length

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2
}

/** What a day was, for the calendar. */
export type SoberDayKind = 'none' | 'sober' | 'reset' | 'lapse'

/**
 * Each owner's day from `from` to `to`: `none` before the counter's first start (and after
 * `today`), `reset` on a day a streak ended, `lapse` on the days after it up to the next streak's
 * start, `sober` otherwise. `spans` are oldest first. With `unanswered` (the open streak's
 * day-after question still waits) the days after its start are `none` too: nobody has said yet
 * what they were.
 */
export function soberDays(
  spans: readonly SoberSpan[],
  from: string,
  to: string,
  today: string,
  unanswered = false,
): { day: string; kind: SoberDayKind }[] {
  const first = spans[0]?.startDay
  const open = unanswered ? spans.find((s) => s.endDay === null) : undefined
  const resets = new Set<string>()
  const lapses = new Set<string>()
  spans.forEach((s, i) => {
    if (s.endDay === null) return
    resets.add(s.endDay)
    const next = spans[i + 1]
    if (next === undefined) return
    for (let d = dayAfter(s.endDay); d <= next.startDay; d = dayAfter(d)) lapses.add(d)
  })
  const out: { day: string; kind: SoberDayKind }[] = []
  for (let d = from; d <= to; d = dayAfter(d)) {
    const kind: SoberDayKind =
      first === undefined || d < first || d > today || (open !== undefined && d > open.startDay)
        ? 'none'
        : resets.has(d)
          ? 'reset'
          : lapses.has(d)
            ? 'lapse'
            : 'sober'
    out.push({ day: d, kind })
  }
  return out
}

/**
 * The numbers of a counter's streaks (oldest first, the last one open) at `now`. With
 * `unanswered`, the days after the open streak's start count as neither tracked nor sober.
 */
export function soberStats(
  spans: readonly SoberSpan[],
  now: Date,
  today: string,
  unanswered = false,
): SoberStatsData {
  const ended = spans.filter((s) => s.endedAt !== null)
  const lengths = ended.map((s) => spanMinutes(s, now))
  const open = spans.find((s) => s.endedAt === null)
  const current = open === undefined ? 0 : spanMinutes(open, now)
  const bestEnded = lengths.length === 0 ? null : Math.max(...lengths)
  const first = spans[0]?.startDay
  const days =
    first === undefined
      ? []
      : soberDays(spans, first, today, today, unanswered).filter((d) => d.kind !== 'none')
  const inLast = (n: number) =>
    ended.filter((s) => s.endDay !== null && daysFrom(s.endDay, today) < n && s.endDay <= today)
      .length
  // The last few against the same number before them: 1 and 1 with two, up to 3 and 3.
  const take = Math.min(3, Math.floor(lengths.length / 2))
  const trend =
    take === 0
      ? null
      : {
          recentMinutes: Math.round(mean(lengths.slice(-take))),
          beforeMinutes: Math.round(mean(lengths.slice(-2 * take, -take))),
          count: take,
        }
  const notSober = days.filter((d) => d.kind === 'reset' || d.kind === 'lapse').length
  return {
    resets: ended.length,
    bestMinutes: Math.max(current, bestEnded ?? 0),
    bestIsCurrent: open !== undefined && current >= (bestEnded ?? 0),
    bestEndedMinutes: bestEnded,
    averageMinutes: lengths.length === 0 ? null : Math.round(mean(lengths)),
    medianMinutes: lengths.length === 0 ? null : Math.round(median(lengths)),
    totalMinutes: lengths.reduce((n, x) => n + x, 0) + current,
    trackedDays: days.length,
    soberDays: days.length - notSober,
    resets30: inLast(30),
    resets90: inLast(90),
    rank: 1 + lengths.filter((x) => x > current).length,
    trend,
    lapseDays: ended.length === 0 ? null : Math.round((notSober / ended.length) * 10) / 10,
  }
}

// ── Patterns ────────────────────────────────────────────────────────────────────────────────

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
const WEEKDAY_NAMES = [
  'Mondays',
  'Tuesdays',
  'Wednesdays',
  'Thursdays',
  'Fridays',
  'Saturdays',
  'Sundays',
] as const

/** A day's place in the week, Monday 0 to Sunday 6. */
export const weekdayOf = (day: string): number => (new Date(dayMs(day)).getUTCDay() + 6) % 7

/** Resets per weekday, Monday first, from the days the streaks ended on. */
export function resetsByWeekday(spans: readonly SoberSpan[]): number[] {
  const counts = Array.from({ length: 7 }, () => 0)
  for (const s of spans) {
    if (s.endDay === null) continue
    const i = weekdayOf(s.endDay)
    counts[i] = (counts[i] ?? 0) + 1
  }
  return counts
}

const joinWords = (words: readonly string[]): string =>
  words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`

/** "12 AM", "9 PM". */
const hourName = (h: number): string =>
  `${String(h % 12 === 0 ? 12 : h % 12)} ${h % 24 < 12 ? 'AM' : 'PM'}`

/** The four parts of a day the hours fall into. */
export const DAY_PARTS = [
  { label: 'Night', from: 0, to: 6 },
  { label: 'Morning', from: 6, to: 12 },
  { label: 'Afternoon', from: 12, to: 18 },
  { label: 'Evening', from: 18, to: 24 },
] as const

/** Resets in each part of the day, from the 24 hour counts. */
export const resetsByDayPart = (byHour: readonly number[]): number[] =>
  DAY_PARTS.map((p) => byHour.slice(p.from, p.to).reduce((n, x) => n + x, 0))

/** Fewer resets than this say nothing about a pattern yet. */
export const PATTERN_MIN_RESETS = 3

/**
 * The patterns in plain words, most telling first: which weekdays and hours resets fall on, where
 * streaks usually end and whether the open one is past it, whether streaks are growing, and how
 * much of the tracked time was sober. Each line only when its numbers hold; none before the first
 * reset.
 */
export function patternLines(input: {
  stats: SoberStatsData
  byWeekday: readonly number[]
  byHour: readonly number[]
  currentMinutes: number
}): string[] {
  const { stats, byWeekday, byHour, currentMinutes } = input
  const lines: string[] = []
  if (stats.resets === 0) return lines
  if (stats.resets >= PATTERN_MIN_RESETS) {
    const top = Math.max(...byWeekday)
    const days = WEEKDAY_NAMES.filter((_, i) => byWeekday[i] === top)
    // A weekday stands out only when it holds more than an even share would.
    if (top >= 2 && days.length <= 3 && top * 7 > stats.resets * 1.5) {
      lines.push(
        `Most resets fall on ${joinWords(days)}: ${String(top * days.length)} of ${String(stats.resets)}.`,
      )
    }
    const parts = resetsByDayPart(byHour)
    const most = Math.max(...parts)
    const part = DAY_PARTS[parts.indexOf(most)]
    if (part !== undefined && most >= 2 && most * 2 > stats.resets) {
      lines.push(
        `${String(most)} of ${String(stats.resets)} resets came in the ${part.label.toLowerCase()}, between ${hourName(part.from)} and ${hourName(part.to)}.`,
      )
    }
  }
  if (stats.medianMinutes !== null) {
    const usual = spanShort(stats.medianMinutes)
    lines.push(
      currentMinutes > stats.medianMinutes
        ? `Half your streaks ended within ${usual}. This one is past that.`
        : `Half your streaks ended within ${usual}: ${spanShort(stats.medianMinutes - currentMinutes)} to go to be past it.`,
    )
  }
  if (stats.trend !== null && stats.trend.recentMinutes !== stats.trend.beforeMinutes) {
    const n = stats.trend.count
    const which = n === 1 ? 'Your last streak' : `Your last ${String(n)} streaks`
    const verb = n === 1 ? 'ran' : 'averaged'
    const way = stats.trend.recentMinutes > stats.trend.beforeMinutes ? 'up from' : 'down from'
    lines.push(
      `${which} ${verb} ${spanShort(stats.trend.recentMinutes)}, ${way} ${spanShort(stats.trend.beforeMinutes)} before.`,
    )
  }
  if (stats.trackedDays >= 7) {
    lines.push(
      `Sober on ${String(stats.soberDays)} of ${dayCount(stats.trackedDays)} tracked (${String(Math.round((stats.soberDays / stats.trackedDays) * 100))}%).`,
    )
  }
  return lines
}

// ── The words every door shares ─────────────────────────────────────────────────────────────

/** "Best 21d · avg 9d · 3 resets"; "No resets yet" before the first. */
export function statsLine(stats: SoberStatsData): string {
  if (stats.resets === 0) return 'No resets yet'
  const best = stats.bestIsCurrent ? 'Longest yet' : `Best ${spanShort(stats.bestMinutes)}`
  const avg = stats.averageMinutes === null ? null : `avg ${spanShort(stats.averageMinutes)}`
  const resets = `${String(stats.resets)} ${stats.resets === 1 ? 'reset' : 'resets'}`
  return [best, avg, resets].filter((w) => w !== null).join(' · ')
}

/** "2 weeks in 1d 19h": the next milestone and the time to it. */
export function nextLine(minutes: number): string {
  const next = nextMilestone(minutes)
  return `${next.label} in ${spanWords(next.minutesLeft)}`
}

/** "Mon, Dec 14" for a YYYY-MM-DD day, with the year when it isn't `today`'s. */
export function dayWords(day: string, today: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
  })
}

/** "9:14 PM" in the owner's time zone. */
export const timeWords = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  )

/**
 * "today at 9:14 PM", "yesterday at 9:14 PM", "Mon, Dec 14 at 9:14 PM": a moment on its owner's
 * day, in the owner's time zone.
 */
export function momentWords(iso: string, day: string, today: string, timeZone: string): string {
  const days = daysFrom(day, today)
  const on = days === 0 ? 'today' : days === 1 ? 'yesterday' : dayWords(day, today)
  return `${on} at ${timeWords(iso, timeZone)}`
}

/** The question a counter asks the day after a reset, as every door words it. */
export const STILL_QUESTION = 'Still not sober?'
export const STILL_YES = 'Yes, still not sober'
export const STILL_NO = "No, I'm sober"
