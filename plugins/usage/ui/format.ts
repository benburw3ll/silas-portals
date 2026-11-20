// How v0.1's usage widget words times, in the owner's time zone.

const formats = new Map<string, Intl.DateTimeFormat>()
const fmt = (timeZone: string | undefined, weekday: boolean) => {
  const key = `${timeZone ?? ''}|${String(weekday)}`
  let f = formats.get(key)
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', {
      ...(timeZone === undefined ? {} : { timeZone }),
      ...(weekday ? { weekday: 'short' } : {}),
      hour: 'numeric',
      minute: '2-digit',
    })
    formats.set(key, f)
  }
  return f
}

const dayOf = (at: Date, timeZone: string | undefined) =>
  new Intl.DateTimeFormat('en-CA', timeZone === undefined ? {} : { timeZone }).format(at)

/** "3:40 PM" today, "Tue 3:40 PM" on another day. */
export function formatWhen(at: Date, now: Date, timeZone?: string): string {
  return fmt(timeZone, dayOf(at, timeZone) !== dayOf(now, timeZone)).format(at)
}

/** "1h 05m 03s" under a day, "2d 4h 07m" over. */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(s / 86_400)
  const h = Math.floor((s % 86_400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  if (d >= 1) return `${String(d)}d ${String(h)}h ${pad(m)}m`
  return `${String(Math.floor(s / 3600))}h ${pad(m)}m ${pad(s % 60)}s`
}

/** "$0.012", "$1.84": small amounts get more digits, as v0.1 shows today's spend. */
export const usd = (n: number, digits = 2): string => `$${n.toFixed(digits)}`

/** Today's spend: "$0.004" under a cent, else two digits ("$0.00", "$0.12") as the caps (#839). */
export const spend = (n: number): string => usd(n, n > 0 && n < 0.01 ? 3 : 2)
