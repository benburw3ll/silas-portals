// The desktop's motion (ADR-0069 decision 5, decision 8): every move the scene page draws (the
// console's panel, rail and pane, the tiles) runs on one spring for `ms` (520), each block a few
// milliseconds after the one before it, at most 144 late. The shell runs the same spring on its
// own clock for the windows it moves (the body in the pane, the kept bodies, a card's window), so
// both sides pin the same samples in their tests. Under reduced motion, or a jump (`ms` 0),
// nothing transitions and every block is at the same end place at once. (Not `motion.ts`: the
// old looks' check, assets.test.ts, refuses an import of that name.)
import { useLayoutEffect, useRef, type RefObject } from 'react'

/** The spring's damping and its natural frequency (ADR-0069): tuned by eye, in one place. */
const ZETA = 0.68
const OMEGA = 7.8
const OMEGA_D = OMEGA * Math.sqrt(1 - ZETA * ZETA)

/** The spring's furthest past its place, as a share of the travel (at 0.55 of the time). */
const PEAK = 0.0543
/** The most a block goes past its place, in px: under the 8 px gutter between blocks. */
export const MOST_PAST = 6

/** How a change moves, as the shell's `wb:scene` sends it (`ms` 0 is a jump). */
export interface Motion {
  /** How long every move takes, in ms; 0 jumps. */
  ms: number
  /** How much later each tile starts than the one before it, in ms. */
  stagger: number
  /** The latest a tile starts, in ms. */
  most: number
  /** Grows with every change: an older one than the last applied is ignored. */
  seq: number
}

/** The shell's values (ADR-0069): 520 ms, 24 ms apart, at most 144 ms late. */
export const MOTION: Omit<Motion, 'seq'> = { ms: 520, stagger: 24, most: 144 }

/** One block's move: how long, and how late it starts. */
export interface BlockMotion {
  ms: number
  delay: number
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The spring at `x`, the share of the time gone: 0 at or before the start and exactly 1 at or
 * after the end. It passes 1 at 0.4, is furthest past it (5.43%) at 0.55 and settles by the end.
 */
export function spring(x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const decay = Math.exp(-ZETA * OMEGA * x)
  return 1 - decay * (Math.cos(OMEGA_D * x) + ((ZETA * OMEGA) / OMEGA_D) * Math.sin(OMEGA_D * x))
}

/**
 * The spring for a move `travel` px long: its overshoot cut so the block goes at most
 * `MOST_PAST` px past its place, whatever the travel. Each of left, top, width and height is
 * eased by its own travel (as the shell does), so no edge crosses the gutter.
 */
export function eased(x: number, travel: number): number {
  const p = spring(x)
  if (p <= 1) return p
  const k = travel === 0 ? 1 : Math.min(1, MOST_PAST / (PEAK * Math.abs(travel)))
  return 1 + (p - 1) * k
}

/** How many points the CSS easing has: one every 13 ms of a 520 ms move. */
const SAMPLES = 40
/** Travels are rounded up to this step for the cache; up, so the overshoot only gets smaller. */
const BUCKET = 16
const easings = new Map<number, string>()

/** The spring with no overshoot: as it is up to its place, then there (the shell's `landed`). */
export function landed(x: number): number {
  return Math.min(spring(x), 1)
}

/** `landed` as a CSS `linear(…)` easing: a size that shrinks rides it. */
export const LANDING = `linear(${Array.from({ length: SAMPLES + 1 }, (_, i) =>
  String(Math.round(landed(i / SAMPLES) * 10_000) / 10_000),
).join(', ')})`

/**
 * `eased` for a move `travel` px long as a CSS `linear(…)` easing, cached by travel: every travel
 * short enough for the whole overshoot shares one.
 */
export function easing(travel: number): string {
  const t = Math.abs(travel)
  const bucket = t * PEAK <= MOST_PAST ? 0 : Math.ceil(t / BUCKET) * BUCKET
  const known = easings.get(bucket)
  if (known !== undefined) return known
  const points = Array.from({ length: SAMPLES + 1 }, (_, i) =>
    String(Math.round(eased(i / SAMPLES, bucket) * 10_000) / 10_000),
  )
  const css = `linear(${points.join(', ')})`
  easings.set(bucket, css)
  return css
}

const SIDES = ['x', 'y', 'width', 'height'] as const
const PROPS = { x: 'left', y: 'top', width: 'width', height: 'height' } as const

/** Whether a size grows (or stays, or was never drawn): it may go past its place. */
const grows = (a: number, b: number) => !Number.isFinite(a) || b >= a

/**
 * A block's transitions from `from` to `to`: each side with its own easing and the block's delay.
 * A width or height that shrinks lands without going past its place (`LANDING`), and so does
 * the left or top beside it: a surface never shrinks below its own least size (ADR-0069,
 * decision 5), and the edge that stays (the console's foot as it sinks) stays, as the shell's
 * `between` moves its windows.
 */
export function transitions(from: Box, to: Box, motion: BlockMotion): string {
  const past = {
    x: grows(from.width, to.width),
    width: grows(from.width, to.width),
    y: grows(from.height, to.height),
    height: grows(from.height, to.height),
  }
  return SIDES.map((side) => {
    const travel = Number.isFinite(from[side]) ? to[side] - from[side] : 0
    const curve = past[side] ? easing(travel) : LANDING
    return `${PROPS[side]} ${String(motion.ms)}ms ${curve} ${String(motion.delay)}ms`
  }).join(', ')
}

const px = (n: number) => `${String(n)}px`

/** Where `el` is drawn now (mid-move too), as its computed left, top, width and height. */
function drawn(el: HTMLElement): Box {
  const s = getComputedStyle(el)
  return {
    x: Number.parseFloat(s.left),
    y: Number.parseFloat(s.top),
    width: Number.parseFloat(s.width),
    height: Number.parseFloat(s.height),
  }
}

/**
 * Moves `el` to `to`: from where it is drawn now on the spring when `motion` moves, else at once.
 * Its `left`, `top`, `width` and `height` are the page's to set here, never React's. With `shut`
 * given, it is also hidden (true) or shown, hidden only once its move is over.
 */
export function moveBlock(
  el: HTMLElement,
  to: Box,
  motion: BlockMotion | null,
  shut?: boolean,
): void {
  const s = el.style
  if (motion === null || motion.ms <= 0) {
    s.transition = 'none'
  } else {
    const all = [transitions(drawn(el), to, motion)]
    // Visible all through a move (a discrete step that is visible between its ends).
    if (shut !== undefined) {
      all.push(`visibility ${String(motion.ms)}ms linear ${String(motion.delay)}ms`)
    }
    s.transition = all.join(', ')
  }
  if (shut !== undefined) s.visibility = shut ? 'hidden' : 'visible'
  s.left = px(to.x)
  s.top = px(to.y)
  s.width = px(to.width)
  s.height = px(to.height)
}

/** How far above its place an arriving tile starts, falling into it as it fades in. */
export const FALL = 24

/**
 * Keeps an element at `rect`: placed at once when it mounts, then moved on the spring by
 * `motion` (the latest given) whenever the rect changes. With `arrive` true when it mounts (a
 * tile new to a shown console), it fades in while it falls the last `FALL` px; with `shut`
 * given, it is hidden while shut, once its move is over. The element's place is the hook's;
 * React never sets its left, top, width, height or visibility.
 */
export function useBlock<T extends HTMLElement>(
  rect: Box,
  motion: BlockMotion | null,
  opts: { arrive?: RefObject<boolean>; shut?: boolean } = {},
): RefObject<T | null> {
  const el = useRef<T | null>(null)
  // What was last set, and on which element: an element drawn anew (mounted, or remounted under
  // a condition) is placed at once, wherever the others are in their moves.
  const set = useRef<{ node: T; at: string } | null>(null)
  const { x, y, width, height } = rect
  const { arrive, shut } = opts
  useLayoutEffect(() => {
    const node = el.current
    if (node === null) {
      set.current = null
      return
    }
    const at = `${String(x)} ${String(y)} ${String(width)} ${String(height)} ${String(shut)}`
    const last = set.current
    if (last?.node === node && last.at === at) return
    set.current = { node, at }
    const to = { x, y, width, height }
    if (last?.node === node) {
      moveBlock(node, to, motion, shut)
      return
    }
    if (arrive?.current !== true || motion === null || motion.ms <= 0) {
      moveBlock(node, to, null, shut)
      return
    }
    // A tile new to the console: drawn FALL px above its place, clear, then let go.
    moveBlock(node, { ...to, y: y - FALL }, null, shut)
    node.style.opacity = '0'
    node.getBoundingClientRect()
    moveBlock(node, to, motion, shut)
    node.style.transition += `, opacity ${String(motion.ms)}ms ease-out ${String(motion.delay)}ms`
    node.style.opacity = '1'
  })
  return el
}

/**
 * A block no longer drawn fades out where it was: a copy of its last look, taken as it leaves
 * and gone after `ms()` (read once the change is drawn; 0 for a jump, which leaves no copy). Only
 * a real leave: an element still in the page a moment later (React's strict mode trying its
 * effects twice) leaves no copy, nor one whose whole page went.
 */
export function fadeOut(el: HTMLElement, ms: () => number): void {
  const parent = el.parentNode
  if (parent === null) return
  const copy = el.cloneNode(true) as HTMLElement
  queueMicrotask(() => {
    const fade = ms()
    if (fade <= 0 || el.isConnected || !parent.isConnected) return
    copy.setAttribute('aria-hidden', 'true')
    copy.inert = true
    copy.dataset.leaving = ''
    copy.style.transition = `opacity ${String(fade)}ms ease-out`
    parent.appendChild(copy)
    copy.getBoundingClientRect()
    copy.style.opacity = '0'
    setTimeout(() => {
      copy.remove()
    }, fade)
  })
}
