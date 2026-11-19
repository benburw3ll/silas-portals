// Red Light's one line, shared by the widget's compact line and the scene's `line` glance view, so
// the two can't drift (#491). No server code here: the widget imports it.
import type { GlanceTone } from '@silas/sdk'
import type { Score } from './contract.ts'

/** Whole minutes from `since` to `now`, never below zero. */
export const elapsedMinutes = (since: string, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 60_000))

/** "12 min", or "1 h 05 min" from an hour. */
export const duration = (minutes: number): string =>
  minutes < 60
    ? `${String(minutes)} min`
    : `${String(Math.floor(minutes / 60))} h ${String(minutes % 60).padStart(2, '0')} min`

/**
 * "Red light · 12 min" while a light is red, "Overdue" while a goal's time passed with no light
 * held (#673), else "3 dodged · 14 red min". A red light is a goal overdue, so its tone is `bad`:
 * red in the line and the compact dot, and red in the console's strip (desktop-console.md
 * sections 3 and 6, #701).
 */
export function scoreLine(s: Score, now: Date): { value: string; tone: GlanceTone } {
  if (s.red !== null) {
    return { value: `Red light · ${duration(elapsedMinutes(s.red.since, now))}`, tone: 'bad' }
  }
  if (s.overdue.length > 0) return { value: 'Overdue', tone: 'neutral' }
  return {
    value: `${String(s.dodged)} dodged · ${String(s.redMinutes)} red min`,
    tone: 'neutral',
  }
}
