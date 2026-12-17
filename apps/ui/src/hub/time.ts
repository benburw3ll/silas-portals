// One way for every hub page to say when something happened or will happen (#1497, the System
// page's form from #821): the time alone today, a word for the day either side, else the date and
// the time, with the year only when it isn't this one. Never seconds.

const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/**
 * A time, short: "9:41 AM" today, "yesterday 9:41 AM" and "tomorrow 9:41 AM", else "Jan 9 9:41 AM"
 * ("Jan 9, 2025 9:41 AM" in another year).
 */
export function short(iso: string, now = new Date()): string {
  const at = new Date(iso)
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const days = Math.round((dayOf(at) - dayOf(now)) / 86_400_000)
  if (days === 0) return time
  if (days === 1) return `tomorrow ${time}`
  if (days === -1) return `yesterday ${time}`
  const date = at.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })
  return `${date} ${time}`
}
