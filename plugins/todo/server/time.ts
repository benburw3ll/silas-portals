// Days and clock times for To-do: owner days are "YYYY-MM-DD" strings (ctx.dayOf()), so day maths
// is date maths in UTC, which no clock change can skew. Clock times are shown in the owner's zone.

const DAY_MS = 86_400_000

/** The owner day `n` days after `day` (before it, for a negative `n`). */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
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
