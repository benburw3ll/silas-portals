// Times are stored in UTC; daily things (logs, AI caps) also get the owner's calendar day.

const formats = new Map<string, Intl.DateTimeFormat>()

/** The calendar day of `at` in `timeZone`, as YYYY-MM-DD. */
export function dayKey(at: Date, timeZone: string): string {
  let format = formats.get(timeZone)
  if (format === undefined) {
    // en-CA formats dates as YYYY-MM-DD.
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    formats.set(timeZone, format)
  }
  return format.format(at)
}

/** The machine's time zone, until the owner profile (M1.7) holds one. */
export const systemTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

/** A message is old when it was sent more than this before core handles it (#86). */
export const OLD_MESSAGE_MS = 5 * 60_000

/** How long ago, roughly, for the owner: "12 min" under an hour, else "3 h". */
export function ago(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000))
  return min < 60 ? `${String(min)} min` : `${String(Math.round(min / 60))} h`
}

/** `at` as "06:10" in `timeZone`, or "Thu 23:50" when it isn't the same day as `ref`. */
export function clockTime(at: Date, timeZone: string, ref: Date): string {
  const sameDay = dayKey(at, timeZone) === dayKey(ref, timeZone)
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(sameDay ? {} : { weekday: 'short' }),
  }).format(at)
}
