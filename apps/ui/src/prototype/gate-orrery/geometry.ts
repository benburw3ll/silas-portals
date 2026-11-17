// The corner orrery's placement rule as one pure function of a work area (logical px) and a belt
// count: the builder's spec for apps/desktop/src-tauri/src/layout.rs. Dev only, like the rest of
// the prototype.
//
// The gate is a disc far larger than its corner can hold, centred on the work area's bottom-left
// corner, so a quarter of it shows. From the corner outwards: the inside (the field, the bench, the
// lens, the two controls), the rim, then the deck, an iron band that carries the one orbit. The
// orbs ride the orbit in rows of equal height, so every name plate has a row of its own.
import { inside, intersects, type Rect } from '../geometry.ts'

export { inside, intersects, type Rect }

/** One part of the scene window's region: the two kinds the shell has today. */
export interface Shape {
  kind: 'ellipse' | 'rect'
  /** For an ellipse, its bounding box; the window cuts whatever lies outside the work area. */
  rect: Rect
}

export const PAD = 24
/** The disc's radius where the monitor has room: the deck's outer edge. */
export const RADIUS = 1000
/** From the deck's outer edge inwards: the orbit, the rim's outer edge, the rim's inner edge. */
export const ORBIT_INSET = 42
export const DECK = 84
export const RIM = 70
/** An orb's box and its button (the hit target). */
export const ORB = 72
export const ORB_BUTTON = 56
/** A name plate: two lines, the name at 17 px and the state word at 14 px. */
export const PLATE = { width: 176, height: 52 }
/** A plate's lower-left corner clears the deck's edge by this much. */
const PLATE_GAP = 8
/** The arm from an orb to its plate, as a region strip. */
const ARM = 8
/** The highest row sits at this angle above the taskbar edge; the lowest one PAD above it. */
const TOP_ANGLE = (68 * Math.PI) / 180
/** Rows never sit further apart than this, so a short belt keeps to the arc's lower flank. */
const ROW_MAX = 150
/** Rows closer than this would let one orb's box touch the next. */
export const ROW_MIN = ORB + 2
/** The hub screen (ADR-0031): its least and its most. */
const SCREEN_MIN = { width: 960, height: 600 }
const SCREEN_MAX = { width: 1440, height: 960 }
/** A body too wide for the inside opens on a stage of this size. */
const STAGE = { width: 720, height: 644 }
const SLOT_GAP = 16
const SLOTS = {
  landscape: { w: 356, h: 120, left: 48, top: 40 },
  portrait: { w: 432, h: 124, left: 24, top: 24 },
}

export interface OrreryInput {
  workArea: Rect
  /** The belt's places: every one gets a socket, a row and a plate. */
  belt: number
  /** Glance slots on the rail (default 3). */
  slots?: number
}

export interface Orrery {
  /** The disc's centre: the work area's bottom-left corner. */
  centre: { x: number; y: number }
  /** Radii from the centre: the deck's outer edge, the orbit, the rim's two edges. */
  radius: number
  orbit: number
  rimOuter: number
  rimInner: number
  /** The quarter of the disc that shows. */
  gate: Rect
  /** Row by row from the top: the orb's box, its plate and the strip of arm between them. */
  orbs: Rect[]
  plates: Rect[]
  arms: Rect[]
  /** Inside the rim: the bench with Silas, the lens above him, the two controls. */
  figure: Rect
  lens: Rect
  controls: { hub: Rect; all: Rect }
  /** A portal's body opened inside, and the stage for one too wide for it. */
  body: Rect
  stage: Rect
  /** The gate with its plates: what the hub screen and the stage keep clear of. */
  zone: Rect
  slots: Rect[]
  hub: Rect
  hubSide: 'right' | 'above'
  /** The scene window's region, without the slots' and the open views' own rects. */
  shapes: Shape[]
  /** False when the rows had to sit closer than ROW_MIN: the belt is too long for this radius. */
  fits: boolean
}

const right = (r: Rect) => r.x + r.width
const bottom = (r: Rect) => r.y + r.height

function slotRail(wa: Rect, n: number): Rect[] {
  const s = wa.width >= wa.height ? SLOTS.landscape : SLOTS.portrait
  const perRow = Math.max(1, Math.floor((wa.width - s.left - PAD + SLOT_GAP) / (s.w + SLOT_GAP)))
  return Array.from({ length: Math.min(n, perRow) }, (_, i) => ({
    x: wa.x + s.left + i * (s.w + SLOT_GAP),
    y: wa.y + s.top,
    width: s.w,
    height: s.h,
  }))
}

/**
 * The largest radius that leaves the hub screen its least: beside the zone on a landscape work
 * area, above it on a portrait one.
 */
function radiusFor(wa: Rect, railBottom: number): number {
  const top = railBottom + PAD
  const reach = PLATE_GAP + PLATE.width
  const landscape = wa.width >= wa.height
  const wide = landscape ? wa.width - reach - PAD - SCREEN_MIN.width - PAD : wa.width - reach - PAD
  const high = landscape ? bottom(wa) - top : bottom(wa) - top - SCREEN_MIN.height - PAD
  return Math.max(0, Math.floor(Math.min(RADIUS, wide, high)))
}

/** How high above the taskbar edge each row sits, from the top row down. */
function rowHeights(orbit: number, n: number): { rows: number[]; pitch: number } {
  const low = PAD + ORB / 2
  if (n <= 1) return { rows: n === 1 ? [low] : [], pitch: ROW_MAX }
  const pitch = Math.min(ROW_MAX, (orbit * Math.sin(TOP_ANGLE) - low) / (n - 1))
  return { rows: Array.from({ length: n }, (_, i) => low + (n - 1 - i) * pitch), pitch }
}

export function placeOrrery({ workArea: wa, belt, slots: slotCount = 3 }: OrreryInput): Orrery {
  const slots = slotRail(wa, slotCount)
  const railBottom = slots.length === 0 ? wa.y : Math.max(...slots.map(bottom))
  const radius = radiusFor(wa, railBottom)
  const k = radius / RADIUS
  const centre = { x: wa.x, y: bottom(wa) }
  const orbit = radius - ORBIT_INSET
  const rimOuter = radius - DECK
  const rimInner = rimOuter - RIM
  /** A rect given from the corner, x to the right and y up, in the full radius's own px. */
  const fromCorner = (x: number, y: number, width: number, height: number): Rect => ({
    x: Math.round(centre.x + x * k),
    y: Math.round(centre.y - (y + height) * k),
    width: Math.round(width * k),
    height: Math.round(height * k),
  })
  /** Where a circle of radius r about the corner crosses the height y above the taskbar edge. */
  const across = (r: number, y: number) => Math.sqrt(Math.max(0, r * r - y * y))

  const { rows, pitch } = rowHeights(orbit, belt)
  const orbs = rows.map((y) => ({
    x: Math.round(centre.x + across(orbit, y) - ORB / 2),
    y: Math.round(centre.y - y - ORB / 2),
    width: ORB,
    height: ORB,
  }))
  // The one plate rule: every plate sits directly to the right of its orb, on the orb's own row,
  // its lower-left corner PLATE_GAP outside the deck's edge.
  const plates = rows.map((y) => ({
    x: Math.ceil(centre.x + across(radius, y - PLATE.height / 2)) + PLATE_GAP,
    y: Math.round(centre.y - y - PLATE.height / 2),
    ...PLATE,
  }))
  // The arm shows through the deck up to its edge; this strip carries it on to the plate.
  const arms = rows.map((y, i) => {
    const x = Math.floor(centre.x + across(radius, y)) - 2
    return {
      x,
      y: Math.round(centre.y - y - ARM / 2),
      width: (plates[i]?.x ?? x) - x,
      height: ARM,
    }
  })

  const gate = { x: wa.x, y: centre.y - radius, width: radius, height: radius }
  const zone = {
    x: gate.x,
    y: gate.y,
    width: Math.max(right(gate), ...plates.map(right)) - gate.x,
    height: gate.height,
  }

  // The hub screen, by the shell's own rule (layout.rs `screen_rect`): beside the zone when the
  // free area there is at least its least, else above the zone.
  const top = railBottom + PAD
  const edge = { left: wa.x + PAD, right: right(wa) - PAD, bottom: bottom(wa) - PAD }
  const size = (w: number, h: number) => ({
    width: Math.max(0, Math.min(SCREEN_MAX.width, w)),
    height: Math.max(0, Math.min(SCREEN_MAX.height, h)),
  })
  const beside = right(zone) + PAD
  const besideFits =
    edge.right - beside >= SCREEN_MIN.width && edge.bottom - top >= SCREEN_MIN.height
  const over = zone.y - PAD
  const hubSize = besideFits
    ? size(edge.right - beside, edge.bottom - top)
    : size(edge.right - edge.left, over - top)
  const hub = besideFits
    ? { x: beside, y: edge.bottom - hubSize.height, ...hubSize }
    : { x: edge.left, y: over - hubSize.height, ...hubSize }

  // The stage, by the focus view's rule: 40 px right of the zone, ending 80 px above the taskbar
  // edge, else above the zone.
  const stageRight = right(zone) + 40 + STAGE.width + PAD <= right(wa)
  const stage = stageRight
    ? { x: right(zone) + 40, y: bottom(wa) - 80 - STAGE.height, ...STAGE }
    : { x: edge.left, y: over - STAGE.height, ...STAGE }

  const disc = { x: centre.x - radius, y: centre.y - radius, width: 2 * radius, height: 2 * radius }
  return {
    centre,
    radius,
    orbit,
    rimOuter,
    rimInner,
    gate,
    orbs,
    plates,
    arms,
    figure: fromCorner(44, 0, 480, 406),
    lens: fromCorner(16, 396, 400, 400),
    controls: { hub: fromCorner(590, 92, 216, 56), all: fromCorner(590, 24, 216, 56) },
    body: fromCorner(24, 24, 540, 560),
    stage,
    zone,
    slots,
    hub,
    hubSide: besideFits ? 'right' : 'above',
    shapes: [
      { kind: 'ellipse', rect: disc },
      ...plates.map((rect) => ({ kind: 'rect' as const, rect })),
      ...arms.map((rect) => ({ kind: 'rect' as const, rect })),
    ],
    fits: belt <= 1 || pitch >= ROW_MIN,
  }
}
