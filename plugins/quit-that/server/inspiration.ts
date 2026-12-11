// The inspiring line a check-in gives when no approved research fits (#446): one sentence built
// from the owner's own numbers, with no AI. Pure: no context and no clock of its own.
// - Each template is tied to one fact and shows only when that fact is true; a missing fact is
//   never true, so a habit with no history gets no line and its saved benefits show.
// - The first true template that isn't among the habit's last 5 check-ins' lines wins.
// - The words are generic: no figure that isn't in the facts, no guilt.
import { duration, perDay } from '../shared.ts'

/** How many of the last check-ins' lines are remembered, so none repeats within them. */
export const RECENT_LINES = 5

/**
 * What a check-in that showed no line remembers, so the list ages by check-ins: a habit whose
 * numbers hold fewer than 5 lines still gets each again once it is 5 check-ins back. No template
 * has this id.
 */
export const NO_LINE = '-'

const WEEK_MS = 7 * 1440 * 60_000

/** The owner's numbers a line may use; null when the data doesn't give one. */
export interface Facts {
  minutesSinceLast: number | null
  usualGapMinutes: number | null
  /** The longest gap in the 7 × 24 h before now, the open one included (easing.ts). */
  longestGapThisWeek: number | null
  /** Urges waited out in the 7 × 24 h before now. */
  waitedThisWeek: number | null
  /** The daily averages: the 7 days before today, and the 7 before those. */
  avg7: number | null
  prevAvg7: number | null
  /** Ended days in a row at or under the limit; null while measuring. */
  streakDays: number | null
}

export interface Template {
  id: string
  when: (f: Facts) => boolean
  /** Only called when `when` is true, so its facts are there. */
  text: (f: Facts) => string
}

const n = (v: number | null): number => v ?? 0
const plural = (count: number, one: string, many: string) =>
  count === 1 ? `1 ${one}` : `${String(count)} ${many}`
/** As perDay() writes it, so "down" is never "down to 3 from 3". */
const tenth = (v: number) => Math.round(v * 10)

export const TEMPLATES: readonly Template[] = [
  {
    id: 'past-usual',
    // As duration() writes them, so the two never read the same.
    when: (f) =>
      f.minutesSinceLast !== null &&
      f.usualGapMinutes !== null &&
      f.minutesSinceLast > f.usualGapMinutes &&
      duration(f.minutesSinceLast) !== duration(f.usualGapMinutes),
    text: (f) =>
      `You've already waited ${duration(n(f.minutesSinceLast))}, longer than your usual gap of ${duration(n(f.usualGapMinutes))}.`,
  },
  {
    id: 'longest-gap',
    when: (f) => f.longestGapThisWeek !== null && f.longestGapThisWeek >= 60,
    text: (f) =>
      `Your longest gap this week was ${duration(n(f.longestGapThisWeek))}. Every wait like that adds up.`,
  },
  {
    id: 'waited-week',
    when: (f) => f.waitedThisWeek !== null && f.waitedThisWeek >= 1,
    text: (f) => `You've waited out ${plural(n(f.waitedThisWeek), 'urge', 'urges')} this week.`,
  },
  {
    id: 'average-down',
    when: (f) => f.avg7 !== null && f.prevAvg7 !== null && tenth(f.avg7) < tenth(f.prevAvg7),
    text: (f) =>
      `Your daily average is down to ${perDay(n(f.avg7))} from ${perDay(n(f.prevAvg7))} the week before.`,
  },
  {
    id: 'streak',
    when: (f) => f.streakDays !== null && f.streakDays >= 1,
    text: (f) => `${plural(n(f.streakDays), 'day', 'days')} in a row at or under your limit.`,
  },
  {
    id: 'near-usual',
    when: (f) =>
      f.minutesSinceLast !== null &&
      f.usualGapMinutes !== null &&
      f.minutesSinceLast < f.usualGapMinutes,
    text: (f) =>
      `${duration(n(f.usualGapMinutes) - n(f.minutesSinceLast))} more and you pass your usual gap.`,
  },
]

export interface Line {
  id: string
  text: string
}

/** The first template whose fact is true and that isn't among the last lines shown, or null. */
export function pickLine(facts: Facts, recent: readonly string[]): Line | null {
  const last = recent.slice(0, RECENT_LINES)
  const t = TEMPLATES.find((x) => !last.includes(x.id) && x.when(facts))
  return t === undefined ? null : { id: t.id, text: t.text(facts) }
}

/**
 * The last check-ins' lines once one more check-in showed `id` (NO_LINE for none): it first, at
 * most RECENT_LINES. A line shown again moves up; NO_LINE repeats, one per check-in.
 */
export const remember = (recent: readonly string[], id: string): string[] =>
  [id, ...recent.filter((r) => r !== id || id === NO_LINE)].slice(0, RECENT_LINES)

/** The facts from a status, its easing's longest gap, its entries and the streak. */
export function factsOf(a: {
  status: {
    minutesSinceLast: number | null
    usualGapMinutes: number | null
    avg7: number | null
    prevAvg7: number | null
  }
  longestGapThisWeek: number | null
  /** At least the 7 × 24 h before now. */
  entries: readonly { kind: 'had' | 'waited'; at: string }[]
  now: Date
  streakDays: number | null
}): Facts {
  const now = a.now.getTime()
  const waitedThisWeek = a.entries.filter((e) => {
    const t = Date.parse(e.at)
    return e.kind === 'waited' && t >= now - WEEK_MS && t <= now
  }).length
  const { minutesSinceLast, usualGapMinutes, avg7, prevAvg7 } = a.status
  return {
    minutesSinceLast,
    usualGapMinutes,
    longestGapThisWeek: a.longestGapThisWeek,
    waitedThisWeek,
    avg7,
    prevAvg7,
    streakDays: a.streakDays,
  }
}

/** The facts as plain lines for the fresh AI take, only those the data gives; `unit` for averages. */
export function factLines(f: Facts, unit = ''): string[] {
  const line = (label: string, v: number | null, show: (x: number) => string) =>
    v === null ? [] : [`${label}: ${show(v)}`]
  const avg = (v: number) => `${perDay(v)}${unit}`
  return [
    ...line('Since the last one', f.minutesSinceLast, duration),
    ...line('Usual gap', f.usualGapMinutes, duration),
    ...line('Longest gap this week', f.longestGapThisWeek, duration),
    ...line('Urges waited out this week', f.waitedThisWeek, String),
    ...line('Daily average, last 7 days', f.avg7, avg),
    ...line('Daily average, the week before', f.prevAvg7, avg),
    ...line('Days in a row at or under the limit', f.streakDays, String),
  ]
}
