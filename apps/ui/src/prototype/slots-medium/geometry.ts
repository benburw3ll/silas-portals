// A medium size per glance slot (#583, docs/design/desktop-scene.md section 16, Proposed): the
// placement rule as one pure function of rects in logical px, so the prototype and its test share
// one source. Dev only. A medium view hangs under its own slot, as wide as the slot, and takes
// the room its column has: down to the gate, the work area's bottom, or the line that leaves the
// hub screen its least height. The hub screen starts under the lowest open view.
import type { Rect } from '../geometry.ts'
import type { DoorScene } from '../gate-door/geometry.ts'

/** Under the slot: the slot frame's 12 px and 8 more, as a body under its slot has (#472). */
export const HANG = 20
/** Between a medium view and the gate, the hub screen or the work area's edge. */
export const CLEAR = 24
/** A medium view's height at its best: one footprint per monitor shape, whatever the view. */
export const MEDIUM = { landscape: 288, portrait: 344 }
/** Under this much room a slot has no medium size at its place. */
export const LEAST = 200
/** The hub screen's least height (ADR-0031). */
const HUB_LEAST = 600

export interface MediumInput {
  workArea: Rect
  /** The rail's slots, in order. */
  slots: Rect[]
  /** The slots the owner opened at medium size, by index. */
  open: readonly number[]
  /** The slots that hold a card (ADR-0032): they have no medium size. */
  cards?: readonly number[]
  /** The gate, as the boxes of its region's shapes (the door: crown, jambs, shelf). */
  gate: Rect[]
  /** The hub screen's full place; null where there is none. */
  hub: Rect | null
}

export interface MediumPlan {
  /** Per slot: its medium view's rect, or null (closed, a card, or no room at its place). */
  views: (Rect | null)[]
  /** Per slot: whether it has a medium size at all here (a card or a cramped column has none). */
  able: boolean[]
  /** The hub screen with these views open: its top is under the lowest one over its columns. */
  hub: Rect | null
}

const right = (r: Rect) => r.x + r.width
const bottom = (r: Rect) => r.y + r.height
/** Whether two rects share a column, with `CLEAR` between them counted as sharing. */
const sameColumn = (a: Rect, b: Rect) => a.x < right(b) + CLEAR && b.x < right(a) + CLEAR

/** The most a slot's medium view may be: under the slot, down to the first thing in its column. */
function room(input: MediumInput, slot: Rect): Rect {
  const { workArea: wa, gate, hub } = input
  const y = bottom(slot) + HANG
  const floors = [
    bottom(wa) - CLEAR,
    ...gate.filter((g) => sameColumn(slot, g) && bottom(g) > y).map((g) => g.y - CLEAR),
    // The hub screen gives way, but never below its least height.
    ...(hub !== null && sameColumn(slot, hub) ? [bottom(hub) - HUB_LEAST - CLEAR] : []),
  ]
  const best = wa.width >= wa.height ? MEDIUM.landscape : MEDIUM.portrait
  const height = Math.max(0, Math.min(best, Math.min(...floors) - y))
  return { x: slot.x, y, width: slot.width, height }
}

export function placeMedium(input: MediumInput): MediumPlan {
  const { slots, open, cards = [], hub } = input
  const rooms = slots.map((s) => room(input, s))
  const able = rooms.map((r, i) => !cards.includes(i) && r.height >= LEAST)
  const views = rooms.map((r, i) => (able[i] === true && open.includes(i) ? r : null))
  if (hub === null) return { views, able, hub }
  const over = views.filter((v): v is Rect => v !== null && sameColumn(v, hub))
  const top = Math.max(hub.y, ...over.map((v) => bottom(v) + CLEAR))
  return { views, able, hub: { ...hub, y: top, height: bottom(hub) - top } }
}

/**
 * The rail for the door: where the hub screen is beside the door (a landscape work area) the
 * rail starts at the hub screen's left edge, since the crown stands 60 px under the rail where
 * the rail is today; where the hub screen is above the door, the rail stays as it is. The slots
 * keep their size, their top and their order, and the rail never changes with what is open.
 */
export function railFor(workArea: Rect, door: DoorScene): Rect[] {
  const first = door.slots[0]
  const last = door.slots.at(-1)
  if (door.hubSide !== 'right' || first === undefined || last === undefined) return door.slots
  const dx = door.hub.x - first.x
  // A rail that would not fit beside the door stays where it is.
  if (dx <= 0 || right(last) + dx > right(workArea) - CLEAR) return door.slots
  return door.slots.map((s) => ({ ...s, x: s.x + dx }))
}

/**
 * Where a portal's body asked for from a slot or its plate opens: #472's rule (from the slot's
 * left edge, slid left only to stay inside the work area, at most 560 tall and never past the
 * work area's bottom less 24), but under the lowest open plate, 8 px clear, so it covers none.
 */
export function bodyUnder(workArea: Rect, slot: Rect, views: (Rect | null)[], width = 400): Rect {
  const plates = views.filter((v): v is Rect => v !== null)
  const y = Math.max(bottom(slot) + HANG, ...plates.map((v) => bottom(v) + 8))
  const w = Math.max(0, Math.min(width, workArea.width - 2 * CLEAR))
  return {
    x: Math.max(workArea.x, Math.min(slot.x, right(workArea) - CLEAR - w)),
    y,
    width: w,
    height: Math.max(0, Math.min(560, bottom(workArea) - CLEAR - y)),
  }
}

/** The scene's rects for the door with these slots open: the test's and the page's one call. */
export function placeDoorMedium(
  workArea: Rect,
  door: DoorScene,
  open: readonly number[],
  cards: readonly number[] = [],
  rail: 'beside' | 'today' = 'beside',
): MediumPlan & { slots: Rect[] } {
  const slots = rail === 'beside' ? railFor(workArea, door) : door.slots
  const gate = door.shapes.map((s) => s.rect)
  return { slots, ...placeMedium({ workArea, slots, open, cards, gate, hub: door.hub }) }
}
