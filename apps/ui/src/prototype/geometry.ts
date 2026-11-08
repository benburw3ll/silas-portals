// The scene's placement rule (docs/design/desktop-scene.md, sections 4 and 10) as pure functions
// of a work area in logical px, so the prototype and its test share one source. Dev only (#385).
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export const PAD = 24
const GAP = 16
const ORB = 72
const ORB_GAP = 12
/** The usable inside of the ring, as a share of its diameter (the wall is thick). */
export const INSIDE = 0.72

/** The designer's slot and focus shapes: landscape and portrait work areas. */
const SHAPES = {
  landscape: { slot: { w: 356, h: 120, left: 48, top: 40 }, focus: { w: 720, h: 644 } },
  portrait: { slot: { w: 432, h: 124, left: 24, top: 24 }, focus: { w: 800, h: 672 } },
}

export interface SceneInput {
  workArea: Rect
  /** Idle gate diameter, in logical px. */
  gate: number
  /** Growth cap on entry, as a multiple of the idle diameter. */
  cap: number
  slots: number
  orbs: number
}

export interface Scene {
  gate: Rect
  entered: Rect
  interior: Rect
  orbs: Rect[]
  zone: Rect
  slots: Rect[]
  /** How many slots share the row's last place through a switcher (0: none). */
  switched: number
  focus: Rect
  focusSide: 'right' | 'above'
}

const right = (r: Rect) => r.x + r.width
const bottom = (r: Rect) => r.y + r.height
export const intersects = (a: Rect, b: Rect) =>
  a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a)
export const inside = (r: Rect, area: Rect) =>
  r.x >= area.x && r.y >= area.y && right(r) <= right(area) && bottom(r) <= bottom(area)

/** The orb arc: from about 8 o'clock over the top to about 1 o'clock, outside the grown ring. */
function orbCentres(diameter: number, n: number): { dx: number; dy: number }[] {
  const r = diameter / 2 + ORB_GAP + ORB / 2
  const from = (210 * Math.PI) / 180
  const to = (60 * Math.PI) / 180
  return Array.from({ length: n }, (_, i) => {
    const a = n === 1 ? Math.PI / 2 : from + ((to - from) * i) / (n - 1)
    return { dx: r * Math.cos(a), dy: -r * Math.sin(a) }
  })
}

/**
 * The slot rail along the top. Slots that don't fit side by side never wrap into the focus view
 * or the gate: the last place in the row becomes a switcher over the rest (section 10).
 */
function slotRects(wa: Rect, n: number): { slots: Rect[]; switched: number } {
  const s = wa.width >= wa.height ? SHAPES.landscape.slot : SHAPES.portrait.slot
  const perRow = Math.max(1, Math.floor((wa.width - s.left - PAD + GAP) / (s.w + GAP)))
  const slots = Array.from({ length: Math.min(n, perRow) }, (_, i) => ({
    x: wa.x + s.left + i * (s.w + GAP),
    y: wa.y + s.top,
    width: s.w,
    height: s.h,
  }))
  return { slots, switched: n > perRow ? n - perRow + 1 : 0 }
}

const box = (rects: Rect[]): Rect => {
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return {
    x,
    y,
    width: Math.max(...rects.map(right)) - x,
    height: Math.max(...rects.map(bottom)) - y,
  }
}

export function placeScene({ workArea: wa, gate, cap, slots: slotCount, orbs }: SceneInput): Scene {
  const { slots, switched } = slotRects(wa, slotCount)
  const railBottom = slots.length === 0 ? wa.y : Math.max(...slots.map(bottom))
  // The zone (the grown ring plus the orbs above it) is the gate's height times the cap plus one
  // orb row: shrink the gate only when that would reach the slot rail.
  const room = bottom(wa) - PAD - (railBottom + PAD) - ORB - ORB_GAP
  const d = Math.min(gate, Math.floor(room / cap))
  const big = d * cap
  const centres = orbCentres(big, orbs)
  // The 8 o'clock orb hangs left of the ring: the zone, not the ring, sits on the left padding.
  const overhang = Math.max(0, ...centres.map((c) => -(c.dx + big / 2) + ORB / 2))
  const gx = wa.x + PAD + overhang
  const gb = bottom(wa) - PAD
  const entered = { x: gx, y: gb - big, width: big, height: big }
  const cx = gx + big / 2
  const cy = gb - big / 2
  const orbRects = centres.map((c) => ({
    x: cx + c.dx - ORB / 2,
    y: cy + c.dy - ORB / 2,
    width: ORB,
    height: ORB,
  }))
  const zone = box([entered, ...orbRects])
  const side = INSIDE * big
  const interior = { x: cx - side / 2, y: cy - side / 2, width: side, height: side }
  const f = wa.width >= wa.height ? SHAPES.landscape.focus : SHAPES.portrait.focus
  // Right of the zone it ends 80 px above the taskbar (the designer's 68 to 80, section 4).
  const fitsRight = right(wa) >= right(zone) + 40 + f.w + PAD
  const focus = fitsRight
    ? { x: right(zone) + 40, y: bottom(wa) - 80 - f.h, width: f.w, height: f.h }
    : { x: zone.x, y: zone.y - PAD - f.h, width: f.w, height: f.h }
  return {
    gate: { x: gx, y: gb - d, width: d, height: d },
    entered,
    interior,
    orbs: orbRects,
    zone,
    slots,
    switched,
    focus,
    focusSide: fitsRight ? 'right' : 'above',
  }
}

/** A monitor's work area in logical px at a scale, with a 48 px taskbar on one side. */
export function workArea(
  px: { width: number; height: number },
  scale: number,
  taskbar: 'bottom' | 'top' | 'left' | 'right' = 'bottom',
): Rect {
  const w = Math.round(px.width / scale)
  const h = Math.round(px.height / scale)
  const t = 48
  if (taskbar === 'bottom') return { x: 0, y: 0, width: w, height: h - t }
  if (taskbar === 'top') return { x: 0, y: t, width: w, height: h - t }
  if (taskbar === 'left') return { x: t, y: 0, width: w - t, height: h }
  return { x: 0, y: 0, width: w - t, height: h }
}

/** The owner's two monitors (ADR-0010), in physical px with their scale. */
export const MONITORS = {
  landscape: { width: 2560, height: 1440, scale: 1 },
  portrait: { width: 2160, height: 3840, scale: 1.5 },
} as const
