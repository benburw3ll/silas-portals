// A tile says when something happened (the owner, 2026-11-26: "maybe if something happens on a
// mini widget its border gets a spin animation"): when what a tile shows changes after its first
// paint, a short arc of light goes once round its border, then the border is as before. Colour
// is state: the arc is the tile's tone when that is good, warn or bad, else the console's accent.
// It stays an alert, not decoration: never on a first paint or a reload, never for what changes
// by the clock alone, at most once a tile every CUE_QUIET_MS, and under reduced motion nothing
// travels (the border holds the colour and fades back). The element's `data-cue` and
// `data-cue-tone` are the hook's to set, never React's, as a block's place is spring.ts's.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { SlotData } from './useSlotViews.ts'

/** How long the arc takes round the border (or the still colour holds). */
export const CUE_MS = 1400
/** The least time between two cues of one tile; its first paint counts as one. */
export const CUE_QUIET_MS = 20_000

/** The tones a cue takes; any other is the accent. */
export type CueTone = 'good' | 'warn' | 'bad'

/**
 * Words that change by the clock alone ("in 6 days", "4 days ago", "3 h left", "yesterday"): a
 * text that differs only in them has not changed.
 */
const CLOCK_WORDS =
  /\b(?:in\s+)?\d+\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|months?|y|yrs?|years?)\b(?:\s+(?:ago|left))?|\b(?:today|tonight|yesterday|tomorrow)\b/gi

const field = (payload: unknown, name: string): unknown =>
  typeof payload === 'object' && payload !== null
    ? (payload as Record<string, unknown>)[name]
    : undefined

/** A payload's text as the tile shows it, its clock words masked. */
const words = (payload: unknown, name: string): string => {
  const v = field(payload, name)
  return typeof v === 'string' ? v.replace(CLOCK_WORDS, '#') : ''
}

const list = (payload: unknown, name: string): unknown[] => {
  const v = field(payload, name)
  return Array.isArray(v) ? (v as unknown[]) : []
}

/**
 * What a tile shows, as one string to compare, or null while there is nothing to compare: still
 * loading, off, offline (core going and coming back is not the tile's news) or a `card`, which
 * the portal's own window draws over the tile. Never a time stamp: a `due` view counts its title
 * and its time, not its state word, which counts down by itself ("in 6 days", "time's up"); a
 * still counts its image's id, never the page's URL for it.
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

/** Worst first: the tone a tile's cue takes when its parts differ. */
const TONES: readonly CueTone[] = ['bad', 'warn', 'good']

/**
 * The tile's tone, for the cue's colour: a state's (failing and a live event bad, setup warn),
 * else the line's tone, or the worst of the rings'; null (the accent) for anything else.
 */
export function cueToneOf(data: SlotData | null): CueTone | null {
  if (data?.kind !== 'view') return null
  if (data.state === 'failing' || data.state === 'urgent') return 'bad'
  if (data.state === 'needsSetup') return 'warn'
  if (data.state !== 'ready') return null
  const tones =
    data.shape === 'line'
      ? [field(data.payload, 'tone')]
      : data.shape === 'rings'
        ? list(data.payload, 'rings').map((r) => field(r, 'tone'))
        : []
  return TONES.find((t) => tones.includes(t)) ?? null
}

/** Lights `node`'s border: the arc (`sweep`) or the still colour, in `tone` or the accent. */
function light(node: HTMLElement, kind: 'sweep' | 'still', tone: CueTone | null): void {
  node.dataset.cue = kind
  if (tone === null) delete node.dataset.cueTone
  else node.dataset.cueTone = tone
}

/** Ends `node`'s cue, if it has one: its border is as before at once. */
export function unlight(node: HTMLElement): void {
  delete node.dataset.cue
  delete node.dataset.cueTone
}

/**
 * Lights `el`'s border once when what `data` shows changes, by the rules above. `at` is the
 * tile's place as text: a move, like the tile leaving, ends a cue on its way. `reduced`: the
 * still variant, with nothing travelling.
 */
export function useCue(
  el: RefObject<HTMLElement | null>,
  data: SlotData | null,
  at: string,
  reduced: boolean,
): void {
  const shown = shownOf(data)
  const tone = cueToneOf(data)
  // What the tile showed last, and when it last lit (its first paint counts).
  const seen = useRef<{ shown: string; lit: number } | null>(null)
  // Ends the cue on its way, if one is.
  const end = useRef<(() => void) | null>(null)
  // A move or the tile leaving ends a cue on its way: the border is as before at once.
  useLayoutEffect(
    () => () => {
      end.current?.()
    },
    [at],
  )
  useEffect(() => {
    if (shown === null) return
    const now = Date.now()
    const last = seen.current
    if (last === null) {
      seen.current = { shown, lit: now }
      return
    }
    if (last.shown === shown) return
    const quiet = now - last.lit < CUE_QUIET_MS
    seen.current = { shown, lit: quiet ? last.lit : now }
    const node = el.current
    if (quiet || node === null) return
    end.current?.()
    light(node, reduced ? 'still' : 'sweep', tone)
    const stop = (): void => {
      clearTimeout(timer)
      unlight(node)
      if (end.current === stop) end.current = null
    }
    const timer = setTimeout(stop, CUE_MS)
    end.current = stop
  }, [el, shown, tone, reduced])
}
