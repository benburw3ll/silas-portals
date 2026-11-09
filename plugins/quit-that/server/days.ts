// Calendar days as "YYYY-MM-DD" strings, the owner's days from ctx.dayOf(): plain date math,
// with no time zone involved.
const DAY_MS = 86_400_000
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`)

export const addDays = (day: string, n: number): string =>
  new Date(ms(day) + n * DAY_MS).toISOString().slice(0, 10)

/** Whole days from `from` to `to`: 1 for consecutive days, negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((ms(to) - ms(from)) / DAY_MS)

/** Every day from `from` to `to`, inclusive. */
export function dayRange(from: string, to: string): string[] {
  const n = daysBetween(from, to)
  return Array.from({ length: Math.max(0, n + 1) }, (_, i) => addDays(from, i))
}

/** The owner's minute of the day at `now` in their time zone: 0 at midnight, 1439 at 23:59. */
export function minuteOfDay(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now)
  const part = (type: 'hour' | 'minute') => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return (part('hour') % 24) * 60 + part('minute')
}

const hourFormats = new Map<string, Intl.DateTimeFormat>()

/**
 * The owner's local hour (0–23) of a UTC time, in `timeZone` (from ctx.owner()). Intl applies the
 * zone's rules, so a daylight-saving change is handled there, never by adding offsets.
 */
export function hourOf(iso: string, timeZone: string): number {
  let format = hourFormats.get(timeZone)
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' })
    hourFormats.set(timeZone, format)
  }
  return Number(format.format(new Date(iso))) % 24
}
