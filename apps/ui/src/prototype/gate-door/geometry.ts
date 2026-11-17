// The tower door (gate direction B): its placement rule as a pure function of a work area in
// logical px and a belt, so the prototype, its test and the shell's builder share one source.
// Dev only. The gate is a round-topped doorway (the ring's top half as its crown, the ring's
// lower half unrolled into two straight jambs) standing on a shelf of sockets, the belt as a
// hotbar: one orb per socket, its name plate directly under it.
import { intersects, placeScene, type Rect } from '../geometry.ts'

export const PAD = 24
/** The door at full size: as wide as its crown's circle, a crown of half that, then the jambs. */
export const DOOR = { width: 760, height: 1000 }
/** The ring's band, as a share of its radius (the inner edge is at 0.8, as layers.ts says). */
export const BAND = 0.2
/** One socket: an orb's box, the pitch between sockets and the plate under each orb. */
export const ORB = 72
export const PITCH = 136
export const PLATE = { width: 128, height: 48 }
/** A tier of the shelf, top to bottom: rail, orb, gap, plate, foot. */
const TIER = { rail: 14, gap: 6, foot: 8 }
export const TIER_HEIGHT = TIER.rail + ORB + TIER.gap + PLATE.height + TIER.foot
/** The shelf's end caps, and how far it runs past the door's left jamb. */
const END = 16
const LIP = 16
/** The hub screen (ADR-0031): never smaller than this, never larger than that. */
const HUB = { min: { width: 960, height: 600 }, max: { width: 1440, height: 960 } }
const HUB_GAP = 40

export type Shape = { kind: 'ellipse'; rect: Rect } | { kind: 'rect'; rect: Rect }

export interface DoorInput {
  workArea: Rect
  /** Equipped portals on the belt. */
  orbs: number
  /** The belt's limit: sockets drawn, the empty ones too. Never below `orbs`. */
  sockets?: number
  /** Glance slots along the top (the rail keeps today's rule). */
  slots?: number
}

export interface DoorScene {
  /** The door's scale against DOOR: 1 unless the work area is too small. */
  scale: number
  /** The whole doorway: crown and jambs. */
  gate: Rect
  /** The crown's circle: the ring's box, of which the top half shows. */
  crown: Rect
  /** The clear opening between the jambs, under the crown's spring line. */
  opening: Rect
  /** The live board hung in the crown. */
  board: Rect
  /** Where a portal's body opens inside the doorway. */
  body: Rect
  controls: { hub: Rect; all: Rect }
  shelf: Rect
  /** Sockets per tier, top tier first. */
  tiers: number[]
  /** Every socket's orb box, in belt order: the first `orbs` hold an orb. */
  sockets: Rect[]
  orbs: Rect[]
  plates: Rect[]
  slots: Rect[]
  hub: Rect
  hubSide: 'right' | 'above'
  /** The gate's part of the window region: three shapes, whatever the belt holds. */
  shapes: Shape[]
}

const right = (r: Rect) => r.x + r.width
const bottom = (r: Rect) => r.y + r.height

/** Sockets per tier: one row while it fits the work area's width, else even rows. */
function tiersOf(width: number, sockets: number): number[] {
  const perTier = Math.max(1, Math.floor((width - 2 * PAD - 2 * END) / PITCH))
  const rows = Math.max(1, Math.ceil(sockets / perTier))
  const each = Math.ceil(sockets / rows)
  return Array.from({ length: rows }, (_, i) => Math.min(each, sockets - i * each))
}

export function placeDoor({ workArea: wa, orbs, sockets = orbs, slots = 3 }: DoorInput): DoorScene {
  const count = Math.max(orbs, sockets)
  const rail = placeScene({ workArea: wa, gate: 620, cap: 1, slots, orbs: 0 }).slots
  const railBottom = rail.length === 0 ? wa.y : Math.max(...rail.map(bottom))
  const top = railBottom + PAD

  // The shelf first: it stands on the work area's bottom padding, at least as wide as the door.
  const tiers = tiersOf(wa.width, count)
  const widest = Math.max(...tiers)
  const shelfHeight = tiers.length * TIER_HEIGHT
  const shelfTop = bottom(wa) - PAD - shelfHeight

  // The hub screen goes beside the door when 960 px fit there, else above it; the door gives
  // way (it scales down) only when the screen's least size would not fit.
  const besideAt = (doorWidth: number) => wa.x + PAD + LIP + doorWidth + HUB_GAP
  const beside = right(wa) - PAD - besideAt(DOOR.width) >= HUB.min.width
  const roomAbove = shelfTop - top
  const doorRoom = beside ? roomAbove : roomAbove - HUB.min.height - PAD
  const scale = Math.min(1, doorRoom / DOOR.height, (wa.width - 2 * PAD - 2 * LIP) / DOOR.width)
  const k = (n: number) => n * scale
  const width = k(DOOR.width)
  const height = k(DOOR.height)

  const shelf: Rect = {
    x: wa.x + PAD,
    y: shelfTop,
    width: Math.max(2 * END + widest * PITCH, width + 2 * LIP),
    height: shelfHeight,
  }
  const gate: Rect = { x: shelf.x + LIP, y: shelf.y - height, width, height }
  const crown: Rect = { x: gate.x, y: gate.y, width, height: width }
  const band = (BAND * width) / 2
  const spring = gate.y + width / 2
  const opening: Rect = {
    x: gate.x + band,
    y: spring,
    width: width - 2 * band,
    height: bottom(gate) - spring,
  }

  // The door's furniture, in the door's own px (760 by 1000), scaled with it.
  const at = (x: number, y: number, w: number, h: number): Rect => ({
    x: gate.x + k(x),
    y: gate.y + k(y),
    width: k(w),
    height: k(h),
  })
  const board = at(160, 196, 440, 270)
  const controls = { hub: at(92, 936, 280, 52), all: at(388, 936, 280, 52) }
  const body = at(88, 380, 584, 544)

  const socketRects: Rect[] = []
  const plates: Rect[] = []
  tiers.forEach((n, row) => {
    const y = shelf.y + row * TIER_HEIGHT
    for (let i = 0; i < n; i++) {
      const cx = shelf.x + END + PITCH * (i + 0.5)
      socketRects.push({ x: cx - ORB / 2, y: y + TIER.rail, width: ORB, height: ORB })
      plates.push({
        x: cx - PLATE.width / 2,
        y: y + TIER.rail + ORB + TIER.gap,
        width: PLATE.width,
        height: PLATE.height,
      })
    }
  })

  const hubHeight = (room: number) => Math.min(HUB.max.height, room)
  const hub: Rect = beside
    ? {
        x: right(gate) + HUB_GAP,
        y: shelf.y - PAD - hubHeight(shelf.y - PAD - top),
        width: Math.min(HUB.max.width, right(wa) - PAD - right(gate) - HUB_GAP),
        height: hubHeight(shelf.y - PAD - top),
      }
    : {
        x: wa.x + PAD,
        y: gate.y - PAD - hubHeight(gate.y - PAD - top),
        width: Math.min(HUB.max.width, wa.width - 2 * PAD),
        height: hubHeight(gate.y - PAD - top),
      }

  return {
    scale,
    gate,
    crown,
    opening,
    board,
    body,
    controls,
    shelf,
    tiers,
    sockets: socketRects,
    orbs: socketRects.slice(0, orbs),
    plates: plates.slice(0, orbs),
    slots: rail,
    hub,
    hubSide: beside ? 'right' : 'above',
    shapes: [
      // The crown: the ring's own circle, as today's gate ellipse.
      { kind: 'ellipse', rect: crown },
      // The jambs and the opening, from the spring line down to the shelf.
      { kind: 'rect', rect: { x: gate.x, y: spring, width, height: bottom(gate) - spring } },
      // The shelf: every socket, orb and plate lies inside it.
      { kind: 'rect', rect: shelf },
    ],
  }
}

/** True when `r` lies inside the union of the region's shapes (corners tested per shape). */
export function insideShapes(r: Rect, shapes: Shape[]): boolean {
  const corners: [number, number][] = [
    [r.x, r.y],
    [right(r), r.y],
    [r.x, bottom(r)],
    [right(r), bottom(r)],
  ]
  return corners.every(([x, y]) =>
    shapes.some(({ kind, rect }) => {
      if (kind === 'rect')
        return x >= rect.x && x <= right(rect) && y >= rect.y && y <= bottom(rect)
      const nx = (x - rect.x - rect.width / 2) / (rect.width / 2)
      const ny = (y - rect.y - rect.height / 2) / (rect.height / 2)
      return nx * nx + ny * ny <= 1
    }),
  )
}

/** True when `r` meets any of the gate's shapes (an ellipse by its box: the stricter test). */
export const meetsShapes = (r: Rect, shapes: Shape[]) => shapes.some((s) => intersects(r, s.rect))
