// The red-light score (#491), counted from the runs table and never judged. Pure functions over the
// rows and the owner's days ("YYYY-MM-DD", already in the owner's time zone), so the tests pin
// every rule with synthetic rows. It counts three outcomes over a rolling 7 days; a calendar
// week's numbers (`weekOf`) are only for a caller that asks for a week.
import type { Bulb, DayMark, Outcome, RecordMeasure, Score, WeekScore } from '../contract.ts'
import { redTime } from '../line.ts'

export interface Run {
  day: string
  nudge: string
  /** An owner goal's key (ADR-0094), '' or absent for a nudge's own run: each is a run apart. */
  key?: string
  startedAt: string | null
  endedAt: string | null
  outcome: 'dodged' | 'fixed' | 'gave_up' | 'unlit' | null
  seconds: number | null
}

const DAY_MS = 86_400_000

/** A run with no end is open this long from its start, a nudge's longest window; then it is lost. */
export const OPEN_FOR_MS = DAY_MS

/** `day` moved by `n` days. */
export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

/** The Monday of `day`'s week. */
export const mondayOf = (day: string): string =>
  addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7))

/**
 * How a run went, in the contract's words: stored `fixed` is late, `gave_up` failed. A run with no
 * end is `open` while it started at `openFrom` or later (an ISO time, OPEN_FOR_MS before now);
 * older, its end was lost, and a goal never recorded done failed. `unlit`: no light was held, so
 * it is none of the three.
 */
function wentOf(r: Run, openFrom: string): Outcome | 'open' | 'unlit' {
  switch (r.outcome) {
    case 'dodged':
      return 'dodged'
    case 'fixed':
      return 'late'
    case 'gave_up':
      return 'failed'
    case 'unlit':
      return 'unlit'
    case null:
      return r.startedAt !== null && r.startedAt >= openFrom ? 'open' : 'failed'
  }
}

/** How long a late or failed run's light was red; null for a dodge, an unlit run or a lost end. */
const redOf = (r: Run): number | null =>
  r.outcome === 'fixed' || r.outcome === 'gave_up' ? r.seconds : null

const redSeconds = (rows: readonly Run[]): number => rows.reduce((n, r) => n + (redOf(r) ?? 0), 0)

/** The late runs' red seconds. */
const lateSeconds = (rows: readonly Run[]): number[] =>
  rows.flatMap((r) => (r.outcome === 'fixed' && r.seconds !== null ? [r.seconds] : []))

/** The three outcomes and the unlit runs among `rows`; an open run counts in none. */
export function countsOf(
  rows: readonly Run[],
  openFrom: string,
): Omit<Score['last7'], 'lateSeconds'> {
  const n = { dodged: 0, late: 0, failed: 0, unlit: 0 }
  for (const r of rows) {
    const went = wentOf(r, openFrom)
    if (went !== 'open') n[went]++
  }
  return n
}

/** The middle of `ns`, the mean of the middle two rounded up for an even count; null for none. */
export function median(ns: readonly number[]): number | null {
  const sorted = [...ns].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length === 0) return null
  if (sorted.length % 2 === 1) return sorted[mid] ?? null
  return Math.ceil(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2)
}

/** How long the late runs' lights were red: the middle one, the quickest, the longest; or null. */
function lateSecondsOf(rows: readonly Run[]): Score['last7']['lateSeconds'] {
  const seconds = lateSeconds(rows)
  const typical = median(seconds)
  if (typical === null) return null
  return { typical, fastest: Math.min(...seconds), longest: Math.max(...seconds) }
}

/**
 * A day's mark from its runs, worst first: `red` while one of them is open and a light is red
 * now; else failed, late, dodged, or `none` when none of the three ended that day.
 */
export function markOf(rows: readonly Run[], openFrom: string, redNow: boolean): DayMark {
  const went = new Set(rows.map((r) => wentOf(r, openFrom)))
  if (redNow && went.has('open')) return 'red'
  return (['failed', 'late', 'dodged'] as const).find((o) => went.has(o)) ?? 'none'
}

/** The 14 days ending `today`, oldest first, each with its mark. */
export function daysOf(
  rows: readonly Run[],
  today: string,
  openFrom: string,
  redNow: boolean,
): Score['days'] {
  return Array.from({ length: 14 }, (_, i) => {
    const day = addDays(today, i - 13)
    const mine = rows.filter((r) => r.day === day)
    return { day, mark: markOf(mine, openFrom, redNow) }
  })
}

/** How many ended runs `recent` keeps (the contract's most). */
const RECENT_RUNS = 10

/**
 * The newest ended runs, lost ones included (they failed), never an open or unlit one: newest
 * first by day, then by when each ended (a lost one by its start).
 */
export function recentOf(rows: readonly Run[], openFrom: string): Score['recent'] {
  const when = (r: Run) => r.endedAt ?? r.startedAt ?? ''
  return rows
    .flatMap((r) => {
      const outcome = wentOf(r, openFrom)
      return outcome === 'open' || outcome === 'unlit' ? [] : [{ r, outcome }]
    })
    .sort((a, b) => b.r.day.localeCompare(a.r.day) || when(b.r).localeCompare(when(a.r)))
    .slice(0, RECENT_RUNS)
    .map(({ r, outcome }) => ({
      day: r.day,
      nudge: r.nudge,
      // A goal's run carries its key, so the widget names it by its goal's title (#1476).
      ...(r.key === undefined || r.key === '' ? {} : { key: r.key }),
      outcome,
      redSeconds: redOf(r),
    }))
}

/**
 * A day's bulb in a calendar week's string (the `week` path, and the clean weeks' rule): red for
 * red seconds or a run still open, warm when a light was dodged and none went red, grey when
 * nothing was due or the day hasn't come. Today, an open run makes it red only while a light is
 * red now (`redNow`, #685).
 */
function bulbOf(rows: readonly Run[], day: string, today: string, redNow = true): Bulb {
  if (day > today) return 'grey'
  const mine = rows.filter((r) => r.day === day)
  const open = mine.some((r) => r.outcome === null) && (day !== today || redNow)
  if (open || redSeconds(mine) > 0) return 'red'
  return mine.some((r) => r.outcome === 'dodged') ? 'warm' : 'grey'
}

/** The week from `monday`: Monday to Sunday, each with its bulb. */
function bulbsOf(
  rows: readonly Run[],
  monday: string,
  today: string,
  redNow = true,
): WeekScore['bulbs'] {
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(monday, i)
    return { day, bulb: bulbOf(rows, day, today, redNow) }
  })
}

/**
 * What the record week is measured by (#588): the week with the most dodged lights. It only grows
 * by meeting goals before their time; "most late" would grow by missing them. Change it here
 * alone to measure the record another way.
 */
export const RECORD_MEASURE: RecordMeasure = 'dodged'

/** A light red longer than this counts in `longRed`. */
const LONG_RED_SECONDS = 4 * 3600

const smallest = (ns: readonly number[]): number | null =>
  ns.length === 0 ? null : Math.min(...ns)

/** The week with the most runs of `measure`, the earliest on a tie; null when no week has one. */
export function recordWeekOf(
  rows: readonly Run[],
  measure: RecordMeasure = RECORD_MEASURE,
): Score['allTime']['recordWeek'] {
  const counts = new Map<string, number>()
  for (const r of rows) {
    if (r.outcome === measure) counts.set(mondayOf(r.day), (counts.get(mondayOf(r.day)) ?? 0) + 1)
  }
  let best: Score['allTime']['recordWeek'] = null
  for (const [week, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
    if (best === null || count > best.count) best = { week, measure, count }
  }
  return best
}

/**
 * Finished calendar weeks (before this one) with every bulb warm or grey and at least three warm.
 * Rows are only added and closed, and an open run already counts red, so a finished week keeps
 * its count.
 */
function cleanWeeksOf(rows: readonly Run[], today: string): number {
  const current = mondayOf(today)
  const mondays = new Set(rows.map((r) => mondayOf(r.day)).filter((m) => m < current))
  let clean = 0
  for (const monday of mondays) {
    const bulbs = bulbsOf(rows, monday, addDays(monday, 6)).map((b) => b.bulb)
    if (!bulbs.includes('red') && bulbs.filter((b) => b === 'warm').length >= 3) clean++
  }
  return clean
}

/**
 * The all-time numbers (#588). `longRed` counts ended runs (late or failed) red over 4 hours: an
 * open run counts once it ends, so the number only ever grows.
 */
function allTimeOf(rows: readonly Run[], today: string, openFrom: string): Score['allTime'] {
  const { dodged, late, failed } = countsOf(rows, openFrom)
  return {
    dodged,
    late,
    failed,
    fastestLateSeconds: smallest(lateSeconds(rows)),
    longRed: rows.filter((r) => (redOf(r) ?? 0) > LONG_RED_SECONDS).length,
    cleanWeeks: cleanWeeksOf(rows, today),
    recordWeek: recordWeekOf(rows),
  }
}

/**
 * The score's rolling part: today and the six days before by each run's own day, the seven before
 * those to compare, the 14 days' marks, the newest runs and all time.
 */
export function rollingOf(
  rows: readonly Run[],
  today: string,
  openFrom: string,
  /** Whether a light is red now: an open run marks its day red only then. */
  redNow: boolean,
): Pick<Score, 'period' | 'last7' | 'previous7' | 'days' | 'recent' | 'allTime'> {
  const from = addDays(today, -6)
  const period = rows.filter((r) => r.day >= from && r.day <= today)
  const before = rows.filter((r) => r.day >= addDays(from, -7) && r.day < from)
  const { dodged, late, failed } = countsOf(before, openFrom)
  return {
    period: { from, to: today },
    last7: { ...countsOf(period, openFrom), lateSeconds: lateSecondsOf(period) },
    previous7: { dodged, late, failed },
    days: daysOf(rows, today, openFrom, redNow),
    recent: recentOf(rows, openFrom),
    allTime: allTimeOf(rows, today, openFrom),
  }
}

/** Red time counts in whole minutes, rounded up: a light that went red never counts as 0. */
const minutesOf = (seconds: number): number => Math.ceil(seconds / 60)

/**
 * A calendar week's numbers, for a caller that sends `week`: exactly what the score answered
 * before it counted a rolling 7 days, with the older all-time names taken from `allTime`.
 */
export function weekOf(
  rows: readonly Run[],
  monday: string,
  today: string,
  /** Whether a light is red now: today's open runs make its bulb red only then (#685). */
  redNow: boolean,
  allTime: Score['allTime'],
): WeekScore {
  const sunday = addDays(monday, 6)
  const week = rows.filter((r) => r.day >= monday && r.day <= sunday)
  const lastMonday = addDays(monday, -7)
  const last = rows.filter((r) => r.day >= lastMonday && r.day < monday)
  return {
    week: monday,
    dodged: week.filter((r) => r.outcome === 'dodged').length,
    fixed: week.filter((r) => r.outcome === 'fixed').length,
    gaveUp: week.filter((r) => r.outcome === 'gave_up').length,
    fastestFixSeconds: smallest(lateSeconds(week)),
    redMinutes: minutesOf(redSeconds(week)),
    lastWeekRedMinutes: minutesOf(redSeconds(last)),
    bulbs: bulbsOf(rows, monday, today, redNow),
    fixedAllTime: allTime.late,
    dodgedAllTime: allTime.dodged,
    fastestFixEverSeconds: allTime.fastestLateSeconds,
    cleanWeeks: allTime.cleanWeeks,
    longRed: allTime.longRed,
    recordWeek: allTime.recordWeek,
  }
}

/**
 * The day's line: "Red lights: 2 dodged, 1 late, 0 failed, red for 14 min." when a light was red
 * that day, else the counts alone. An open run counts in none, and a day with none of the three
 * (no runs, or only open and unlit ones) has no line.
 */
export function dailyLineOf(rows: readonly Run[], day: string, openFrom: string): string | null {
  const mine = rows.filter((r) => r.day === day)
  const { dodged, late, failed } = countsOf(mine, openFrom)
  // A day whose only runs are still open or held no light has none of the three to say.
  if (dodged + late + failed === 0) return null
  const counts = `Red lights: ${String(dodged)} dodged, ${String(late)} late, ${String(failed)} failed`
  const red = redSeconds(mine)
  return red > 0 ? `${counts}, red for ${redTime(red)}.` : `${counts}.`
}
