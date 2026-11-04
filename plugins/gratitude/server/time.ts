// Local times in the owner's time zone, as v0.1 writes them into its files.

function localParts(at: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  )
  const local = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
  const offset = Math.round(
    (Date.parse(`${local}Z`) - Math.floor(at.getTime() / 1000) * 1000) / 60_000,
  )
  return { local, offset }
}

/** "2026-11-03T07:12:34.567-06:00", as v0.1's hub writes saved_at. */
export function localIso(at: Date, timeZone: string): string {
  const { local, offset } = localParts(at, timeZone)
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0')
  const ms = String(at.getUTCMilliseconds()).padStart(3, '0')
  return `${local}.${ms}${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`
}

/** "2026-11-03 7:05 PM", as v0.1's reflection files say when they were saved. */
export function savedLabel(at: Date, timeZone: string): string {
  const { local } = localParts(at, timeZone)
  const h = Number(local.slice(11, 13))
  const hour12 = h % 12 === 0 ? 12 : h % 12
  return `${local.slice(0, 10)} ${String(hour12)}:${local.slice(14, 16)} ${h < 12 ? 'AM' : 'PM'}`
}

/** When the owner's next day starts, as a UTC instant (for the widget's countdown). */
export function nextDayStart(now: Date, timeZone: string): Date {
  const today = localParts(now, timeZone).local.slice(0, 10)
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10)
  let guess = Date.parse(`${tomorrow}T00:00:00Z`)
  // Twice, so an offset that changes overnight (DST) settles.
  for (let i = 0; i < 2; i++)
    guess =
      Date.parse(`${tomorrow}T00:00:00Z`) - localParts(new Date(guess), timeZone).offset * 60_000
  return new Date(guess)
}
