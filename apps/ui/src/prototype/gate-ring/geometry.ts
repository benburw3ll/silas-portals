// The great ring (gate direction A): where everything goes, as one pure function of a work area
// in logical px and a belt limit. Dev only; it is the builder's spec for layout.rs.
//
// The ring keeps its circle and grows. A thin rail runs concentric with it, RAIL_OFFSET outside
// its outer edge, and carries one socket per belt place on two arcs that mirror each other: from
// ARC_TOP down to ARC_END degrees on the left, the same on the right. Each socket's plate lies
// level with it on the outward side (left sockets to the left, right sockets to the right).
import { type Rect, inside, intersects } from '../geometry.ts'

export { type Rect, inside, intersects }

export const PAD = 24
const SLOT_GAP = 16
/** The slot frame's width outside each slot (SCENE_FRAMES.slot.border). */
export const SLOT_FRAME = 12
/** A socket's box: the orb's whole circle is its target. */
export const ORB = 88
/** The rail's radius beyond the ring's outer edge: the orbs sit 6 px off the ring. */
export const RAIL_OFFSET = 50
/** The gate's ellipse reaches this far beyond the rail, for the rail's own width and its fade. */
export const RAIL_MARGIN = 14
export const PLATE_W = 184
export const PLATE_H = 52
/** A plate starts this far inside its orb's box, under the bezel, so the two are one piece. */
export const PLATE_TUCK = 10
/** The arcs, in degrees counter-clockwise from 3 o'clock: the left one; the right one mirrors. */
export const ARC_TOP = 104
export const ARC_END = 215
/** The drawn idle diameter (core's idleSize): the ring's outer edge. */
export const GATE_SIZE = 900
const GATE_MIN = 400
/** The usable inside of the ring and a body's layout box in it, as layout.rs has them. */
export const INSIDE = 0.72
export const RING_BOX = 0.7
export const SCREEN_MIN = { width: 960, height: 600 }
export const SCREEN_MAX = { width: 1440, height: 960 }
/** The console's two buttons. */
export const BUTTON = { width: 196, height: 52 }
const CONSOLE_PAD = 8
const CONSOLE_GAP = 12

const SLOTS = {
  landscape: { w: 356, h: 120, left: 48, top: 40 },
  portrait: { w: 432, h: 124, left: 24, top: 24 },
}

export interface Shape {
  kind: 'ellipse' | 'rect'
  rect: Rect
}

export interface GateInput {
  workArea: Rect
  /** The belt's limit: one socket each. */
  belt: number
  /** How many sockets hold a portal (the first ones); the rest are empty. Default: all. */
  equipped?: number
  slots?: number
  /** The drawn diameter; it only shrinks when the work area cannot hold it. */
  size?: number
}

export interface Socket {
  /** The orb's box. */
  orb: Rect
  plate: Rect
  side: 'left' | 'right'
  /** Degrees counter-clockwise from 3 o'clock, about the ring's centre. */
  angle: number
}

export interface GatePlan {
  /** The ring's outer edge: the box the ring and field layers are drawn in. */
  gate: Rect
  /** The gate's ellipse in the region: the ring, the gutter and the rail. */
  disc: Rect
  centre: { x: number; y: number }
  /** The rail's radius, through every socket's centre. */
  rail: number
  /** In belt order: clockwise from the lower left, over the top, down the right. */
  sockets: Socket[]
  /** The square a body takes inside the ring, and its layout box. */
  interior: Rect
  body: Rect
  /** The "now" plate above the bench, and the lens a hovered portal's glance comes up in. */
  now: Rect
  lens: Rect
  /** The console across the lower rim and its two buttons, "Open the hub" first. */
  console: Rect
  controls: [Rect, Rect]
  /** Everything of the gate: the disc, every socket and every plate. */
  zone: Rect
  slots: Rect[]
  switched: number
  screen: Rect
  screenSide: 'right' | 'above' | 'over'
  /** The window region, in logical px: the builder turns each into one shell shape. */
  shapes: Shape[]
}

const right = (r: Rect) => r.x + r.width
const bottom = (r: Rect) => r.y + r.height
const rad = (deg: number) => (deg * Math.PI) / 180
const around = (cx: number, cy: number, w: number, h: number): Rect => ({
  x: cx - w / 2,
  y: cy - h / 2,
  width: w,
  height: h,
})

export function box(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return {
    x,
    y,
    width: Math.max(...rects.map(right)) - x,
    height: Math.max(...rects.map(bottom)) - y,
  }
}

/**
 * Each socket's angle, in belt order. The left arc holds the larger half; both arcs step by the
 * same angle from the top, so an odd belt leaves the right arc's lowest place bare, not crooked.
 */
export function socketAngles(belt: number): number[] {
  const left = Math.ceil(belt / 2)
  const step = left > 1 ? (ARC_END - ARC_TOP) / (left - 1) : 0
  // One a side sits half-way down its arc.
  const from = left > 1 ? ARC_TOP : (ARC_TOP + ARC_END) / 2
  const down = Array.from({ length: left }, (_, i) => from + step * i)
  const up = down.toReversed()
  return [...up, ...down.slice(0, belt - left).map((a) => 180 - a)]
}

/** How far the zone reaches from the ring's centre: sideways, up and down, for a diameter. */
function reach(d: number) {
  const rail = d / 2 + RAIL_OFFSET
  const disc = rail + RAIL_MARGIN
  return {
    rail,
    disc,
    // Wide enough for a socket at 9 o'clock, so the gate never shifts with the belt's count.
    side: rail + ORB / 2 - PLATE_TUCK + PLATE_W,
    up: Math.max(disc, rail * Math.sin(rad(ARC_TOP)) + ORB / 2),
    down: disc,
  }
}

function slotRects(wa: Rect, n: number): { slots: Rect[]; switched: number } {
  const s = wa.width >= wa.height ? SLOTS.landscape : SLOTS.portrait
  const perRow = Math.max(1, Math.floor((wa.width - s.left - PAD + SLOT_GAP) / (s.w + SLOT_GAP)))
  const slots = Array.from({ length: Math.min(n, perRow) }, (_, i) => ({
    x: wa.x + s.left + i * (s.w + SLOT_GAP),
    y: wa.y + s.top,
    width: s.w,
    height: s.h,
  }))
  return { slots, switched: n > perRow ? n - perRow + 1 : 0 }
}

/**
 * The ring's diameter: the drawn size, shrunk (in even px) only until the zone fits under the
 * slot rail and leaves the hub screen its smallest place, beside the zone on a landscape work
 * area and above it on a portrait one.
 */
export function gateSize(wa: Rect, size: number, top: number): number {
  const landscape = wa.width >= wa.height
  const width = wa.width - 2 * PAD - (landscape ? PAD + SCREEN_MIN.width : 0)
  const height = bottom(wa) - PAD - top - (landscape ? 0 : PAD + SCREEN_MIN.height)
  let d = Math.floor(size / 2) * 2
  while (d > GATE_MIN) {
    const r = reach(d)
    if (2 * r.side <= width && r.up + r.down <= height) break
    d -= 2
  }
  return d
}

/** The hub screen (ADR-0031), by layout.rs's screen_rect: beside the zone, else above, else over. */
function screenRect(wa: Rect, zone: Rect, top: number): Pick<GatePlan, 'screen' | 'screenSide'> {
  const [l, r, b] = [wa.x + PAD, right(wa) - PAD, bottom(wa) - PAD]
  const fits = (w: number, h: number) => w >= SCREEN_MIN.width && h >= SCREEN_MIN.height
  const size = (w: number, h: number) => ({
    width: Math.max(0, Math.min(w, SCREEN_MAX.width)),
    height: Math.max(0, Math.min(h, SCREEN_MAX.height)),
  })
  const beside = right(zone) + PAD
  if (fits(r - beside, b - top)) {
    const s = size(r - beside, b - top)
    return { screen: { x: beside, y: b - s.height, ...s }, screenSide: 'right' }
  }
  const over = zone.y - PAD
  if (fits(r - l, over - top)) {
    const s = size(r - l, over - top)
    const x = Math.max(l, Math.min(zone.x, r - s.width))
    return { screen: { x, y: over - s.height, ...s }, screenSide: 'above' }
  }
  const s = size(r - l, b - top)
  return { screen: { x: l, y: b - s.height, ...s }, screenSide: 'over' }
}

export function placeGate(input: GateInput): GatePlan {
  const { workArea: wa, belt, equipped = belt, slots: slotCount = 3, size = GATE_SIZE } = input
  const { slots, switched } = slotRects(wa, slotCount)
  const railBottom = slots.length === 0 ? wa.y : Math.max(...slots.map(bottom)) + SLOT_FRAME
  // 24 px clear of the slots themselves, as the hub screen and the focus view are today.
  const top = (slots.length === 0 ? wa.y : railBottom - SLOT_FRAME) + PAD
  const d = gateSize(wa, size, top)
  const r = reach(d)
  const cx = wa.x + PAD + r.side
  const cy = bottom(wa) - PAD - r.down
  const gate = around(cx, cy, d, d)
  const disc = around(cx, cy, 2 * r.disc, 2 * r.disc)

  const sockets = socketAngles(belt).map((angle): Socket => {
    const ox = cx + r.rail * Math.cos(rad(angle))
    const oy = cy - r.rail * Math.sin(rad(angle))
    const orb = around(ox, oy, ORB, ORB)
    const side = angle > 90 ? 'left' : 'right'
    const plate = {
      x: side === 'left' ? orb.x + PLATE_TUCK - PLATE_W : right(orb) - PLATE_TUCK,
      y: oy - PLATE_H / 2,
      width: PLATE_W,
      height: PLATE_H,
    }
    return { orb, plate, side, angle }
  })

  const zone = {
    x: cx - r.side,
    y: cy - r.up,
    width: 2 * r.side,
    height: r.up + r.down,
  }
  const interior = around(cx, cy, INSIDE * d, INSIDE * d)
  const body = around(cx, cy, RING_BOX * INSIDE * d, RING_BOX * INSIDE * d)
  const now = around(cx, cy - 0.27 * d, 360, 84)
  const lens = around(cx, cy + 0.03 * d, 0.5 * d, 0.36 * d)

  // The console straddles the lower rim, as low as its corners stay inside the gate's ellipse.
  const cw = 2 * BUTTON.width + CONSOLE_GAP + 2 * CONSOLE_PAD
  const ch = BUTTON.height + 2 * CONSOLE_PAD
  const low = Math.floor(Math.sqrt(Math.max(0, (r.disc - 2) ** 2 - (cw / 2) ** 2)))
  const consoleRect = { x: cx - cw / 2, y: cy + low - ch, width: cw, height: ch }
  const button = (i: number): Rect => ({
    x: consoleRect.x + CONSOLE_PAD + i * (BUTTON.width + CONSOLE_GAP),
    y: consoleRect.y + CONSOLE_PAD,
    ...BUTTON,
  })

  const shapes: Shape[] = [
    { kind: 'ellipse', rect: disc },
    ...sockets.map((s): Shape => ({ kind: 'ellipse', rect: s.orb })),
    // An empty socket has no plate, so its place stays the desktop's.
    ...sockets.slice(0, equipped).map((s): Shape => ({ kind: 'rect', rect: s.plate })),
    ...slots.map((s): Shape => ({
      kind: 'rect',
      rect: {
        x: s.x - SLOT_FRAME,
        y: s.y - SLOT_FRAME,
        width: s.width + 2 * SLOT_FRAME,
        height: s.height + 2 * SLOT_FRAME,
      },
    })),
  ]

  return {
    gate,
    disc,
    centre: { x: cx, y: cy },
    rail: r.rail,
    sockets,
    interior,
    body,
    now,
    lens,
    console: consoleRect,
    controls: [button(0), button(1)],
    zone,
    slots,
    switched,
    ...screenRect(wa, zone, top),
    shapes,
  }
}
