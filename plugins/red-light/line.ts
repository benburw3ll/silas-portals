// Red Light's one line, shared by the widget's compact line and the scene's `line` glance view, so
// the two can't drift (#491). No server code here: the widget imports it.
import type { GlanceTone } from '@silas/sdk'
import type { Score } from './contract.ts'

/** Whole minutes from `since` to `now`, never below zero. */
export const elapsedMinutes = (since: string, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 60_000))

/** "Red light · 12 min" while a light is red, else "3 dodged · 14 red min". */
export function scoreLine(s: Score, now: Date): { value: string; tone: GlanceTone } {
  if (s.red !== null) {
    return { value: `Red light · ${String(elapsedMinutes(s.red.since, now))} min`, tone: 'warn' }
  }
  return {
    value: `${String(s.dodged)} dodged · ${String(s.redMinutes)} red min`,
    tone: 'neutral',
  }
}
