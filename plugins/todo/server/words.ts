// To-do's words for Telegram and its alerts: short, plain and kind, in core's light Markdown.
// An area's colour shows as a coloured square; times are the owner's clock.
import type { SessionRow } from './store.ts'
import { clock } from './time.ts'

/** Each area colour as the nearest coloured square; any other colour gets the plain one. */
const COLOR_DOTS: Record<string, string> = {
  rose: '🟥',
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

/** The next pick in words, for after a block ends. */
export const nextWords = (next: { title: string } | undefined): string =>
  next === undefined ? 'Nothing else is queued.' : `Next up: **${next.title}**.`
