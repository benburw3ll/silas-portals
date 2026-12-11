// The SDK's text and number helpers, exported from the index: `squash` (whitespace to one space),
// `oneLine` (squashed, and cut with "…"), `noLinks` (web text with its links taken out),
// `toBase64` (bytes as base64), `clamp` (a number kept in a range), `dayWords` (a day key as
// "yesterday" or "Mon, Dec 1") and `daysAgo` (a count of days as "3 weeks ago"). Portals
// and core import these instead of writing their own: `pnpm check` refuses a plugin file that
// defines one of the shared names (SHARED_HELPERS in scripts/lib/check-shared-helpers.ts).
// Nothing is imported here, so a widget can use them as well as a server.

/**
 * `text` with every run of whitespace (line breaks and tabs too) as one space, and none at either
 * end.
 */
export function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * `text` on one line (as `squash` leaves it), cut to `max` UTF-16 units with "…" when longer. The
 * cut never splits an emoji in two: a lone half shows as a broken glyph on every screen. The
 * result is never longer than `max`, so a `max` under 1 gives "".
 */
export function oneLine(text: string, max: number): string {
  const one = squash(text)
  if (one.length <= max) return one
  if (!(max >= 1)) return ''
  let n = max - 1
  const last = one.charCodeAt(n - 1)
  if (last >= 0xd800 && last <= 0xdbff) n--
  return one.slice(0, n) + '…'
}

/**
 * `text` with every link taken out: a url with its scheme or `www.`, and a site with a path
 * ("example.org/x"), then the spaces they leave squashed. For text a web page or the model wrote
 * (a find's title, a lookup's effects): Telegram turns a bare url into a link no check has seen,
 * so a portal's only link is the one it checked itself.
 */
export function noLinks(text: string): string {
  return text
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '')
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/**
 * `bytes` as base64 with no `data:` prefix, as an action takes a photo or a file. Built in chunks,
 * so a large photo doesn't overflow the call stack; `btoa` works in a widget and on a server.
 */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/**
 * `n` kept inside `lo`..`hi`: `lo` when it is under, `hi` when it is over. NaN stays NaN, and
 * a range given backwards (`lo` over `hi`) gives `hi`. It doesn't round: round or truncate first
 * when a whole number is wanted.
 */
export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A day key ("2026-12-01") as a calendar date at midnight UTC, so no time zone moves it. */
const calendarDate = (day: string): Date => {
  const [y = 0, m = 1, d = 1] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

/**
 * A day key ("2026-12-01") in the words a person reads (#1442): "yesterday" when it is the day
 * before `today`, else "Mon, Dec 1". `today` is the owner's day (`ctx.dayOf()`); left out, the
 * words never say "yesterday", for a line kept past its day. The date is read as a calendar date,
 * never through a time zone.
 */
export function dayWords(day: string, today?: string): string {
  const at = calendarDate(day)
  if (today !== undefined && calendarDate(today).getTime() - at.getTime() === 86_400_000) {
    return 'yesterday'
  }
  const weekday = WEEKDAYS[at.getUTCDay()] ?? ''
  const month = MONTHS[at.getUTCMonth()] ?? ''
  return `${weekday}, ${month} ${String(at.getUTCDate())}`
}

/**
 * How long ago, from a count of whole owner's days: "today" (0 or less), "yesterday", "4 days
 * ago", "3 weeks ago" from 14 days, "2 months ago" from 60. A rail line's age ("Last hunt 4 days
 * ago").
 */
export function daysAgo(days: number): string {
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 14) return `${String(days)} days ago`
  if (days < 60) return `${String(Math.floor(days / 7))} weeks ago`
  return `${String(Math.floor(days / 30))} months ago`
}
