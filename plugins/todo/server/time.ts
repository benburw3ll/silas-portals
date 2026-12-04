// Days and clock times for To-do: owner days are "YYYY-MM-DD" strings (ctx.dayOf()), so day maths
// is date maths in UTC, which no clock change can skew. Clock times are shown in the owner's zone.
import { WEEKDAYS, type Weekday } from '../contract.ts'

const DAY_MS = 86_400_000

/** The owner day `n` days after `day` (before it, for a negative `n`). */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
}

/** The weekday of an owner day, Monday first: day maths in UTC, so no zone can shift it. */
export function weekdayOf(day: string): Weekday {
  return WEEKDAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7] ?? 'mon'
}

/**
 * The first owner day on one of `on`'s weekdays from `from`: `from` itself when `inclusive`, else
 * strictly after it. `on` is never empty, so a week always holds one.
 */
export function nextWeekday(on: readonly Weekday[], from: string, inclusive: boolean): string {
  for (let n = inclusive ? 0 : 1; n <= 7; n++) {
    const day = addDays(from, n)
    if (on.includes(weekdayOf(day))) return day
  }
  return addDays(from, inclusive ? 0 : 7)
}

/** Weekdays as stored: each once, in week order, comma-joined ("tue,fri"). */
export function weekdaysToText(on: readonly Weekday[]): string {
  return WEEKDAYS.filter((d) => on.includes(d)).join(',')
}

/** Weekdays from their stored text; null for none (or nothing it can read). */
export function weekdaysOf(text: string | null): Weekday[] | null {
  if (text === null) return null
  const on = WEEKDAYS.filter((d) => text.split(',').includes(d))
  return on.length === 0 ? null : on
}

/** An ISO time `minutes` after `at`. */
export function addMinutes(at: string | Date, minutes: number): string {
  const t = typeof at === 'string' ? Date.parse(at) : at.getTime()
  return new Date(t + minutes * 60_000).toISOString()
}

/** Whole minutes from `from` to `to`, never below 0. */
export function minutesBetween(from: string, to: string | Date): number {
  const end = typeof to === 'string' ? Date.parse(to) : to.getTime()
  return Math.max(0, Math.round((end - Date.parse(from)) / 60_000))
}

/** "14:35" in the owner's time zone. */
export function clock(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(new Date(at))
}

/** "40 min", "2 h" or "1 h 40 min". */
export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${String(m)} min`
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`
}
