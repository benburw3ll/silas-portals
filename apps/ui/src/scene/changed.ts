// One rule for "what a portal shows has changed" (#1293, #1299), for a tile's arc and its glow
// (slots/cue.ts). The rail's rows once had a dot by it too (#1300), retired with their values
// (the owner, 2026-11-27). What a portal shows is one string to compare, its clock words masked,
// or null while there is nothing to compare: still loading, off, offline (core going and coming
// back is not the portal's news) or a `card`, which the portal's own window draws over its tile.
// A change is a new string after the first: the first read is no change, and nothing to compare
// changes nothing. Pure: what the page has seen is its caller's, kept in the page's memory only,
// so a reload starts over.
import type { SlotData } from './slots/useSlotViews.ts'

/**
 * Words that change by the clock alone ("in 6 days", "4 days ago", "3 h left", "yesterday"): a
 * text that differs only in them has not changed.
 */
const CLOCK_WORDS =
  /\b(?:in\s+)?\d+\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|months?|y|yrs?|years?)\b(?:\s+(?:ago|left))?|\b(?:today|tonight|yesterday|tomorrow)\b/gi

/** A text as the rule compares it: its clock words masked. */
export const masked = (text: string): string => text.replace(CLOCK_WORDS, '#')

/** A payload's field, or undefined when it is not an object. */
export const field = (payload: unknown, name: string): unknown =>
  typeof payload === 'object' && payload !== null
    ? (payload as Record<string, unknown>)[name]
    : undefined

/** A payload's text as the tile shows it, its clock words masked. */
const words = (payload: unknown, name: string): string => {
  const v = field(payload, name)
  return typeof v === 'string' ? masked(v) : ''
}

/** A payload's list field, or none. */
export const list = (payload: unknown, name: string): unknown[] => {
  const v = field(payload, name)
  return Array.isArray(v) ? (v as unknown[]) : []
}

/**
 * What a tile shows, as one string to compare, or null while there is nothing to compare: still
 * loading, off, offline or a `card`. Never a time stamp: a `due` view counts its title and its
 * time, not its state word, which counts down by itself ("in 6 days", "time's up"); a still
 * counts its image's id, never the page's URL for it.
 */
export function shownOf(data: SlotData | null): string | null {
  if (data?.kind !== 'view' || data.state === 'offline') return null
  const { state, shape, payload: p } = data
  if (shape === 'card') return null
  // A state in place of the view says its own words (setup, failing, empty).
  if (state !== 'ready' && state !== 'urgent') return JSON.stringify([state])
  switch (shape) {
    case 'line':
      return JSON.stringify([state, words(p, 'value'), words(p, 'state'), field(p, 'tone')])
    case 'still':
      return JSON.stringify([state, field(p, 'blob'), words(p, 'caption'), words(p, 'state')])
    case 'graph': {
      const values = list(p, 'points').map((point) => field(point, 'value'))
      return JSON.stringify([state, words(p, 'value'), words(p, 'change'), values])
    }
    case 'due': {
      const at = field(p, 'at')
      const minute = typeof at === 'string' ? Math.floor(Date.parse(at) / 60_000) : null
      return JSON.stringify([state, words(p, 'title'), minute])
    }
    case 'rings': {
      const rings = list(p, 'rings').map((r) => [
        words(r, 'label'),
        words(r, 'value'),
        field(r, 'tone'),
      ])
      return JSON.stringify([state, rings, words(p, 'note')])
    }
  }
}

/**
 * What the page has seen of a portal: what it showed last, and whether it is marked, changed
 * since its portal was last open (with a tone of warn or bad, a tile's glow).
 */
export interface Seen {
  shown: string
  marked: boolean
}

/** Whether `shown` is a change from what was seen: the first read and nothing to compare are not. */
export const isChange = (last: Seen | null, shown: string | null): boolean =>
  last !== null && shown !== null && last.shown !== shown

/**
 * One read of a portal against what was seen of it. A change marks it, unless its portal is open,
 * where the owner sees it; an open portal's mark clears and stays clear until the next change.
 * Nothing to compare changes nothing else. The first read is marked only when `first` says so
 * (a tile already in trouble at its first paint; never a row). `last` itself when nothing moved.
 */
export function see(
  last: Seen | null,
  shown: string | null,
  open: boolean,
  first = false,
): Seen | null {
  if (shown === null) return last?.marked === true && open ? { ...last, marked: false } : last
  if (last === null) return { shown, marked: first && !open }
  const marked = !open && (last.marked || last.shown !== shown)
  return marked === last.marked && shown === last.shown ? last : { shown, marked }
}
