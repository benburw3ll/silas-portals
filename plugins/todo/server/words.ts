// To-do's words for Telegram and its alerts: short, plain and kind, in core's light Markdown.
// An area's colour shows as a coloured square; times are the owner's clock.
import type { SessionRow } from './store.ts'
import { clock, minutesBetween } from './time.ts'

/** Each area colour as the nearest coloured square; any other colour gets the plain one. */
const COLOR_DOTS: Record<string, string> = {
  rose: '🩷',
  clay: '🟫',
  olive: '🟨',
  sage: '🟩',
  jade: '🟩',
  teal: '🟦',
  blue: '🟦',
  indigo: '🟦',
  orchid: '🟪',
  berry: '🟪',
  slate: '⬜',
  sand: '🟨',
}
/** Tasks in no area, and a colour with no square. */
export const PLAIN_DOT = '▫️'

export const dot = (color: string | null | undefined): string =>
  color == null ? PLAIN_DOT : (COLOR_DOTS[color] ?? PLAIN_DOT)

/** "On it with you: **Title**, 15 min. I'll ping at 14:35." (a break says so). */
export function startedText(row: SessionRow, timeZone: string): string {
  const at = clock(row.endsAt, timeZone)
  const n = String(row.plannedMinutes)
  return row.kind === 'break'
    ? `☕ Break, ${n} min. I'll ping at ${at}.`
    : `On it with you: **${row.title}**, ${n} min. I'll ping at ${at}.`
}

/** A paused block in words: "paused, 13 min left", or what one with no set length has run. */
export function pausedWords(row: SessionRow): string {
  const at = row.pausedAt
  if (at === null) return 'paused'
  if (row.untimed !== 0) return `paused, ${String(minutesBetween(row.startedAt, at))} min in`
  const left = Math.ceil((Date.parse(row.endsAt) - Date.parse(at)) / 60_000)
  return left > 0 ? `paused, ${String(left)} min left` : 'paused, past its time'
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * An owner day in words from today: "today", "tomorrow", "Thursday" within the week, else
 * "Thu 12 Mar". Day maths only (the days are owner days already), so no clock or zone.
 */
export function dayWords(day: string, today: string): string {
  const at = new Date(Date.parse(`${day}T00:00:00Z`))
  const ahead = Math.round((at.getTime() - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
  if (ahead === 0) return 'today'
  if (ahead === 1) return 'tomorrow'
  const weekday = WEEKDAYS[at.getUTCDay()] ?? ''
  if (ahead > 1 && ahead < 7) return weekday
  return `${weekday.slice(0, 3)} ${String(at.getUTCDate())} ${MONTHS[at.getUTCMonth()] ?? ''}`
}

/**
 * Where a task is planned, after "Added: …": "", ", for tomorrow", ", in the Backlog", or
 * ", carried over" for one from an earlier day.
 */
export const plannedWords = (day: string | null, today: string): string =>
  day === null
    ? ', in the Backlog'
    : day === today
      ? ''
      : day < today
        ? ', carried over'
        : `, for ${dayWords(day, today)}`

/** The next pick in words, for after a block ends. */
export const nextWords = (next: { title: string } | undefined): string =>
  next === undefined ? 'Nothing else is on today.' : `Next up: **${next.title}**.`
