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
