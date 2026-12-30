// Red Light's one line, shared by the widget's compact line and the scene's `line` glance view, so
// the two can't drift (#491), and the one way a time red is written. No server code here: the
// widget imports it.
import type { GlanceTone } from '@silas/sdk'
import type { Score } from './contract.ts'

/** Whole seconds from `since` to `now`, never below zero. */
export const elapsedSeconds = (since: string, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 1000))

const MINUTE = 60
const HOUR = 3600
const DAY = 86_400

/**
 * How long a light was or is red, written one way everywhere: "40 s" under a minute, "12 min",
 * "1 h 05 min" from an hour, "1 d 2 h" from a day. Whole units, rounded down, so never a bare
 * minute count past 59.
 */
export function redTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / HOUR)
  const min = Math.floor((s % HOUR) / MINUTE)
  if (s < MINUTE) return `${String(s)} s`
  if (s < HOUR) return `${String(min)} min`
  if (s < DAY) return `${String(h)} h ${String(min).padStart(2, '0')} min`
  return `${String(Math.floor(s / DAY))} d ${String(h % 24)} h`
}

/** The period the line's counts are for: its muted state text. */
const PERIOD = 'last 7 days'
/** What a pause means: the paused line's muted state text. */
const PAUSED = 'no light turns red'

/**
 * "Red light · 12 min" while a light is red, "Paused" while the rules are paused (ADR-0097),
 * "Overdue" while a goal's time passed with no light held (#673), else the last 7 days' outcomes,
 * all three always so the owner learns them ("2 dodged · 1 late · 0 failed"), or "Nothing came
 * due" when no run ended in them, with the period
 * as the state text. A red light is a goal overdue, so its tone is `bad`: red in the line and the
 * compact dot, and red in the console's strip (desktop-console.md sections 3 and 6, #701).
 */
export function scoreLine(s: Score, now: Date): { value: string; state: string; tone: GlanceTone } {
  if (s.red !== null) {
    const value = `Red light · ${redTime(elapsedSeconds(s.red.since, now))}`
    return { value, state: '', tone: 'bad' }
  }
  // Paused (ADR-0097): the one thing to know, since nothing comes due while it is on. Before
  // Overdue, as the body's card is.
  if (s.paused !== null) return { value: 'Paused', state: PAUSED, tone: 'neutral' }
  if (s.overdue.length > 0) return { value: 'Overdue', state: '', tone: 'neutral' }
  const { dodged, late, failed, unlit } = s.last7
  const value =
    dodged + late + failed + unlit === 0
      ? 'Nothing came due'
      : `${String(dodged)} dodged · ${String(late)} late · ${String(failed)} failed`
  return { value, state: PERIOD, tone: 'neutral' }
}
