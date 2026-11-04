// Calendar-day arithmetic on "YYYY-MM-DD" keys, in UTC so no time zone or DST shifts a day.
// Charts take days already in the owner's time zone (ctx.dayOf on the server).

const MS_PER_DAY = 86_400_000

const toUtc = (day: string): number => {
  const [y, m, d] = day.split('-').map(Number)
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)
}

const fromUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export const addDays = (day: string, n: number): string => fromUtc(toUtc(day) + n * MS_PER_DAY)

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((toUtc(to) - toUtc(from)) / MS_PER_DAY)

/** 0 for Monday through 6 for Sunday, as v0.1's weeks start on Monday. */
export const weekdayIndex = (day: string): number => (new Date(toUtc(day)).getUTCDay() + 6) % 7

/** The Monday of the day's week. */
export const weekStart = (day: string): string => addDays(day, -weekdayIndex(day))

/** "11/3", as v0.1's axes show dates. */
export const shortDate = (day: string): string => {
  const [, m, d] = day.split('-').map(Number)
  return `${String(m)}/${String(d)}`
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

/** "Mon 11/3". */
export const dayLabel = (day: string): string =>
  `${WEEKDAYS[weekdayIndex(day)] ?? ''} ${shortDate(day)}`
