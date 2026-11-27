// A tile says when something happened (the owner, 2026-11-26: "maybe if something happens on a
// mini widget its border gets a spin animation"): when what a tile shows changes after its first
// paint, a short arc of light goes once round its border, then the border is as before. Colour
// is state: the arc is the tile's tone when that is good, warn or bad, else the console's accent.
// It stays an alert, not decoration: never on a first paint or a reload, never for what changes
// by the clock alone (changed.ts, the one rule), at most once a tile every CUE_QUIET_MS, and under
// reduced motion nothing travels (the border holds the colour and fades back).
//
// A tile in trouble keeps a glow (#1299; the owner chose both: one arc on any change, and a soft
// glow on a warning or red tile until its portal is opened, so trouble cannot be missed): from
// the moment it turns warn or bad, or from its first paint when it already is, its border
// breathes slowly in its tone until its portal is opened or its tone is good or neutral again.
// Opened while still in trouble, it stays clear until what it shows changes again. The arc and
// the glow are one ring and never run together: the arc first, then the glow. Under reduced
// motion the glow holds still. What a tile has seen is in the page's memory only.
//
// The element's `data-cue` and `data-cue-tone` are the hook's to set, never React's, as a
// block's place is spring.ts's.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { field, isChange, list, see, shownOf, type Seen } from '../changed.ts'
import type { SlotData } from './useSlotViews.ts'

/** How long the arc takes round the border (or the still colour holds). */
export const CUE_MS = 1400
/** The least time between two cues of one tile; its first paint counts as one. */
export const CUE_QUIET_MS = 20_000

/** The tones a cue takes; any other is the accent. */
export type CueTone = 'good' | 'warn' | 'bad'

/**
 * How a tile's border is lit: the arc (`sweep`) or its still colour, and a tile in trouble's glow
 * (`glow`, breathing) or its still one (`held`).
 */
type CueKind = 'sweep' | 'still' | 'glow' | 'held'

/** A tile in trouble's border at rest: its glow, in its tone. */
interface Glow {
  kind: 'glow' | 'held'
  tone: CueTone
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

/** Lights `node`'s border as `kind` says, in `tone` or the accent. */
function light(node: HTMLElement, kind: CueKind, tone: CueTone | null): void {
  node.dataset.cue = kind
  if (tone === null) delete node.dataset.cueTone
  else node.dataset.cueTone = tone
}

/** Ends `node`'s cue or glow, if it has one: its border is as before at once. */
export function unlight(node: HTMLElement): void {
  delete node.dataset.cue
  delete node.dataset.cueTone
}

/** `node`'s border with no arc on its way: its glow, or as before. */
function rest(node: HTMLElement, glow: Glow | null): void {
  if (glow === null) unlight(node)
  else light(node, glow.kind, glow.tone)
}

/**
 * Lights `el`'s border once when what `data` shows changes, and keeps a tile in trouble glowing,
 * by the rules above. `at` is the tile's place as text: a move, like the tile leaving, ends an arc
 * on its way. `reduced`: the still variants, with nothing travelling or breathing. `open`: the
 * tile's portal is open, which clears its glow.
 */
export function useCue(
  el: RefObject<HTMLElement | null>,
  data: SlotData | null,
  at: string,
  reduced: boolean,
  open = false,
): void {
  const shown = shownOf(data)
  const tone = cueToneOf(data)
  // What the tile showed last and whether it is marked (changed.ts), and when it last lit (its
  // first paint counts).
  const seen = useRef<Seen | null>(null)
  const lit = useRef(0)
  // The border's rest once an arc on its way ends: the tile's glow, or none.
  const glow = useRef<Glow | null>(null)
  // Ends the arc on its way, if one is.
  const end = useRef<(() => void) | null>(null)
  // A move or the tile leaving ends an arc on its way: the border is at its rest at once.
  useLayoutEffect(
    () => () => {
      end.current?.()
    },
    [at],
  )
  useEffect(() => {
    const last = seen.current
    const trouble = tone === 'warn' || tone === 'bad'
    // A tile already in trouble at its first paint is marked too, with no arc.
    const next = see(last, shown, open, trouble)
    seen.current = next
    // Nothing to compare (offline, a card) draws no glow; one kept through core going and coming
    // back is drawn again on its next read.
    glow.current =
      shown !== null && trouble && next?.marked === true
        ? { kind: reduced ? 'held' : 'glow', tone }
        : null
    const now = Date.now()
    if (last === null && next !== null) lit.current = now
    const sweep = isChange(last, shown) && now - lit.current >= CUE_QUIET_MS
    if (sweep) lit.current = now
    const node = el.current
    if (node === null) return
    if (!sweep) {
      // An arc on its way rests on the glow when it ends.
      if (end.current === null) rest(node, glow.current)
      return
    }
    end.current?.()
    light(node, reduced ? 'still' : 'sweep', tone)
    const stop = (): void => {
      clearTimeout(timer)
      if (end.current === stop) end.current = null
      rest(node, glow.current)
    }
    const timer = setTimeout(stop, CUE_MS)
    end.current = stop
  }, [el, shown, tone, reduced, open])
}
