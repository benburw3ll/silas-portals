// The red-light score (#491), counted from the runs table and never judged. Pure functions over the
// rows and the owner's days ("YYYY-MM-DD", already in the owner's time zone), so the tests pin
// every rule with synthetic rows.
import type { Bulb, Score } from '../contract.ts'

export interface Run {
  day: string
  portal: string
  startedAt: string | null
  outcome: 'dodged' | 'fixed' | 'gave_up' | null
  seconds: number | null
  hinted: boolean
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
 * A day's bulb: red when a light was red that day (red seconds, or a run still open), warm when a
 * light was dodged and none went red, grey when nothing was due or the day hasn't come.
 */
export function bulbOf(rows: readonly Run[], day: string, today: string): Bulb {
  if (day > today) return 'grey'
  const mine = rows.filter((r) => r.day === day)
  if (mine.some((r) => r.outcome === null) || redSeconds(mine) > 0) return 'red'
  return mine.some((r) => r.outcome === 'dodged') ? 'warm' : 'grey'
}

/** The week from `monday`: Monday to Sunday, each with its bulb and its spark. */
export function bulbsOf(rows: readonly Run[], monday: string, today: string): Score['bulbs'] {
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(monday, i)
    const spark = rows.some((r) => r.day === day && r.outcome === 'fixed' && !r.hinted)
    return { day, bulb: bulbOf(rows, day, today), spark }
  })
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

/** The week's numbers: everything in Score but `red`, `cleanWeeks` and `at`. */
export function weekOf(
  rows: readonly Run[],
  monday: string,
  today: string,
): Omit<Score, 'red' | 'cleanWeeks' | 'anyRuns' | 'at'> {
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
    fastestFixSeconds: fixes.length === 0 ? null : Math.min(...fixes.map((r) => r.seconds ?? 0)),
    redMinutes: minutesOf(redSeconds(week)),
    lastWeekRedMinutes: minutesOf(redSeconds(last)),
    bulbs: bulbsOf(rows, monday, today),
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
