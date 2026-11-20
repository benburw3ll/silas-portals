// The red-light score (#491), counted from the runs table and never judged. Pure functions over the
// rows and the owner's days ("YYYY-MM-DD", already in the owner's time zone), so the tests pin
// every rule with synthetic rows.
import type { Bulb, RecordMeasure, Score } from '../contract.ts'

export interface Run {
  day: string
  startedAt: string | null
  outcome: 'dodged' | 'fixed' | 'gave_up' | 'unlit' | null
  seconds: number | null
}

const DAY_MS = 86_400_000

/** `day` moved by `n` days. */
export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

/** The Monday of `day`'s week. */
export const mondayOf = (day: string): string =>
  addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7))

/** Red time counts in whole minutes, rounded up: a light that went red never counts as 0. */
export const minutesOf = (seconds: number): number => Math.ceil(seconds / 60)

const redSeconds = (rows: readonly Run[]): number =>
  rows.reduce(
    (n, r) => n + (r.outcome === 'fixed' || r.outcome === 'gave_up' ? (r.seconds ?? 0) : 0),
    0,
  )

/**
 * A day's bulb: red for red seconds or a run still open, warm when a light was dodged and none went
 * red, grey when nothing was due or the day hasn't come. Today, an open run makes it red only while
 * a light is red now (`redNow`, #685): a run whose lock step was skipped holds no light. An open
 * run on an earlier day stays red, as before. A run's end still stores its whole length as red
 * seconds until core says how long a lock held (the rest of #685).
 */
export function bulbOf(rows: readonly Run[], day: string, today: string, redNow = true): Bulb {
  if (day > today) return 'grey'
  const mine = rows.filter((r) => r.day === day)
  const open = mine.some((r) => r.outcome === null) && (day !== today || redNow)
  if (open || redSeconds(mine) > 0) return 'red'
  return mine.some((r) => r.outcome === 'dodged') ? 'warm' : 'grey'
}

/** The week from `monday`: Monday to Sunday, each with its bulb. */
export function bulbsOf(
  rows: readonly Run[],
  monday: string,
  today: string,
  redNow = true,
): Score['bulbs'] {
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(monday, i)
    return { day, bulb: bulbOf(rows, day, today, redNow) }
  })
}

/**
 * What the record week is measured by (#588): the week with the most dodged lights. It only grows
 * by meeting goals before their time; "most fixed" would grow by missing them. Change it here
 * alone to measure the record another way.
 */
export const RECORD_MEASURE: RecordMeasure = 'dodged'

/** A light red longer than this counts in `longRed`. */
export const LONG_RED_SECONDS = 4 * 3600

const smallest = (ns: readonly number[]): number | null =>
  ns.length === 0 ? null : Math.min(...ns)

/** The week with the most runs of `measure`, the earliest on a tie; null when no week has one. */
export function recordWeekOf(
  rows: readonly Run[],
  measure: RecordMeasure = RECORD_MEASURE,
): Score['recordWeek'] {
  const counts = new Map<string, number>()
  for (const r of rows) {
    if (r.outcome === measure) counts.set(mondayOf(r.day), (counts.get(mondayOf(r.day)) ?? 0) + 1)
  }
  let best: Score['recordWeek'] = null
  for (const [week, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
    if (best === null || count > best.count) best = { week, measure, count }
  }
  return best
}

/**
 * The all-time numbers (#588). `longRed` counts ended runs (fixed or given up) red over 4 hours:
 * an open run counts once it ends, so the number only ever grows. The open light's time is the
 * timer's.
 */
export function allTimeOf(
  rows: readonly Run[],
): Pick<
  Score,
  'fixedAllTime' | 'dodgedAllTime' | 'longRed' | 'fastestFixEverSeconds' | 'recordWeek'
> {
  const fixes = rows.filter((r) => r.outcome === 'fixed')
  return {
    fixedAllTime: fixes.length,
    dodgedAllTime: rows.filter((r) => r.outcome === 'dodged').length,
    longRed: rows.filter(
      (r) =>
        (r.outcome === 'fixed' || r.outcome === 'gave_up') && (r.seconds ?? 0) > LONG_RED_SECONDS,
    ).length,
    fastestFixEverSeconds: smallest(fixes.flatMap((r) => (r.seconds === null ? [] : [r.seconds]))),
    recordWeek: recordWeekOf(rows),
  }
}

/**
 * Finished weeks (before this one) with every bulb warm or grey and at least three warm. Rows are
 * only added and closed, and an open run already counts red, so a finished week keeps its count.
 */
export function cleanWeeksOf(rows: readonly Run[], today: string): number {
  const current = mondayOf(today)
  const mondays = new Set(rows.map((r) => mondayOf(r.day)).filter((m) => m < current))
  let clean = 0
  for (const monday of mondays) {
    const bulbs = bulbsOf(rows, monday, addDays(monday, 6)).map((b) => b.bulb)
    if (!bulbs.includes('red') && bulbs.filter((b) => b === 'warm').length >= 3) clean++
  }
  return clean
}

/** The week's numbers. */
export function weekOf(
  rows: readonly Run[],
  monday: string,
  today: string,
  /** Whether a light is red now: today's open runs make its bulb red only then (#685). */
  redNow = true,
): Pick<
  Score,
  | 'week'
  | 'dodged'
  | 'fixed'
  | 'gaveUp'
  | 'fastestFixSeconds'
  | 'redMinutes'
  | 'lastWeekRedMinutes'
  | 'bulbs'
> {
  const sunday = addDays(monday, 6)
  const week = rows.filter((r) => r.day >= monday && r.day <= sunday)
  const lastMonday = addDays(monday, -7)
  const last = rows.filter((r) => r.day >= lastMonday && r.day < monday)
  const fixes = week.filter((r) => r.outcome === 'fixed' && r.seconds !== null)
  return {
    week: monday,
    dodged: week.filter((r) => r.outcome === 'dodged').length,
    fixed: week.filter((r) => r.outcome === 'fixed').length,
    gaveUp: week.filter((r) => r.outcome === 'gave_up').length,
    fastestFixSeconds: smallest(fixes.map((r) => r.seconds ?? 0)),
    redMinutes: minutesOf(redSeconds(week)),
    lastWeekRedMinutes: minutesOf(redSeconds(last)),
    bulbs: bulbsOf(rows, monday, today, redNow),
  }
}

/** "Red lights: 2 dodged, 1 fixed, 14 minutes red.", or null for a day with no runs. */
export function dailyLineOf(rows: readonly Run[], day: string): string | null {
  const mine = rows.filter((r) => r.day === day)
  if (mine.length === 0) return null
  const dodged = mine.filter((r) => r.outcome === 'dodged').length
  const fixed = mine.filter((r) => r.outcome === 'fixed').length
  const minutes = minutesOf(redSeconds(mine))
  return `Red lights: ${String(dodged)} dodged, ${String(fixed)} fixed, ${String(minutes)} ${minutes === 1 ? 'minute' : 'minutes'} red.`
}
