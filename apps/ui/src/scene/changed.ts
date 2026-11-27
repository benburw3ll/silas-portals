// One rule for "what a portal shows has changed" (#1293, #1299, #1300), for a tile's arc and its
// glow (slots/cue.ts) and a rail row's dot (Console.tsx). What a portal shows is one string to compare, its clock words masked, or null
// while there is nothing to compare: still loading, off, offline (core going and coming back is
// not the portal's news) or a `card`, which the portal's own window draws over its tile. A change
// is a new string after the first: the first read is no change, and nothing to compare changes
// nothing. Pure: what the page has seen is its caller's, kept in the page's memory only, so a
// reload starts over.
import type { Portal } from './data.ts'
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
      return JSON.stringify([state, rings])
    }
  }
}

/**
 * What a rail row shows (its portal's line: its value, its state word and its tone), or null
 * while its line loads, while it is off and while core is away.
 */
export function lineShownOf(p: Portal, online: boolean): string | null {
  if (!online || p.state.off || p.loading === true) return null
  return JSON.stringify([masked(p.value ?? ''), masked(p.state.word), p.state.tone])
}

/**
 * What the page has seen of a portal: what it showed last, and whether it is marked, changed
 * since its portal was last open (a row's dot; with a tone of warn or bad, a tile's glow).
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

/**
 * The rail's rows read once more (#1300): each by `see`, its portal open when it is the one in the
 * pane or is kept open beside the console (whose row opens nothing, so a mark could never clear).
 * A portal that left the rail is forgotten, so it starts over when it comes back. `seen` itself
 * when nothing moved, so a caller keeping it as state draws again only on a change.
 */
export function seeRows(
  seen: ReadonlyMap<string, Seen>,
  rail: readonly Portal[],
  online: boolean,
  open: string | null,
  kept: readonly string[],
): ReadonlyMap<string, Seen> {
  const next = new Map<string, Seen>()
  let moved = false
  for (const p of rail) {
    const last = seen.get(p.id) ?? null
    const now = see(last, lineShownOf(p, online), open === p.id || kept.includes(p.id))
    if (now !== last) moved = true
    if (now !== null) next.set(p.id, now)
  }
  return moved || next.size !== seen.size ? next : seen
}
