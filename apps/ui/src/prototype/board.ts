// The board's placement rule (docs/design/desktop-board.md section 3, ADR-0035 decision B2) as
// one pure function of a work area in logical px: no clock, no DOM. The prototype draws it, its
// test proves it, and the shell's tests reuse BOARD_VECTORS. Dev only (#497).
import { MONITORS, placeScene, workArea, type Rect } from './geometry.ts'

/**
 * Every number of the rule, in logical px: the padding inside the work area and clear of the zone;
 * the gaps between a cluster's columns, a column's widgets and two panels; a panel's margin and
 * the band at its top with the cluster's name; a folded widget's window at scale 1 (the frame's
 * 40 px compact line with its padding and shadow room); the portrait rule's step; board.scale's
 * bounds.
 */
export const BOARD = {
  pad: 24,
  columnGap: 16,
  widgetGap: 12,
  clusterGap: 16,
  panelPad: 8,
  panelHead: 36,
  folded: 100,
  step: 8,
  minScale: 1,
  maxScale: 1.75,
} as const

/** A widget's window as the shell measures it at scale 1 (its full body, compact off). */
export interface BoardWidget {
  id: string
  width: number
  height: number
}

export interface BoardCluster {
  id: string
  name: string
  /** In the owner's order. */
  widgets: readonly BoardWidget[]
}

export interface BoardInput {
  workArea: Rect
  /** The orb zone with its labels, the gate inside it; null on a monitor other than the gate's. */
  zone: Rect | null
  /** In the owner's order. */
  clusters: readonly BoardCluster[]
  /** board.scale, clamped to 1 to 1.75. */
  scale: number
  /** board.hidden: these open no window and take no place. */
  hidden?: readonly string[]
}

export interface PlacedWidget {
  id: string
  cluster: string
  rect: Rect
  folded: boolean
}

export interface BoardPanel {
  cluster: string
  name: string
  rect: Rect
}

export interface BoardPlan {
  shape: 'landscape' | 'portrait'
  /** Where the board may go: the work area less its padding and the orb zone. */
  area: Rect
  /** Every shown widget with a place, in board order. */
  widgets: PlacedWidget[]
  panels: BoardPanel[]
  /** Folded to their compact line, in the order they folded: the last widgets first. */
  folded: string[]
  /** No room even folded, so no window: the last widgets first, after every one folded. */
  left: string[]
  /** The tallest a column's content may be. */
  column: number
}

type Item = BoardWidget & { folded: boolean }

const right = (r: Rect) => r.x + r.width
const bottom = (r: Rect) => r.y + r.height

/** One cluster's columns from (x, y), each at most `limit` tall; null when an item can't fit. */
function packCluster(items: readonly Item[], x: number, y: number, limit: number) {
  const top = y + BOARD.panelHead
  let colX = x + BOARD.panelPad
  let colW = 0
  let next = top
  let low = top
  const rects: Rect[] = []
  for (const it of items) {
    if (it.height > limit) return null
    if (next > top && next + it.height > top + limit) {
      colX += colW + BOARD.columnGap
      colW = 0
      next = top
    }
    rects.push({ x: colX, y: next, width: it.width, height: it.height })
    colW = Math.max(colW, it.width)
    low = Math.max(low, next + it.height)
    next += it.height + BOARD.widgetGap
  }
  const panel = {
    x,
    y,
    width: colX + colW + BOARD.panelPad - x,
    height: low + BOARD.panelPad - y,
  }
  return { panel, rects }
}

/** Clusters left to right, wrapping into rows; null when they don't all fit `area`. */
function pack(groups: readonly { id: string; items: Item[] }[], area: Rect, column: number) {
  let x = area.x
  let rowTop = area.y
  let rowBottom = area.y
  const out: { cluster: string; panel: Rect; rects: Rect[] }[] = []
  for (const g of groups) {
    const at = (top: number) =>
      packCluster(
        g.items,
        x,
        top,
        Math.min(column, bottom(area) - BOARD.panelPad - top - BOARD.panelHead),
      )
    let p = at(rowTop)
    if ((p === null || right(p.panel) > right(area)) && x > area.x) {
      rowTop = rowBottom + BOARD.clusterGap
      x = area.x
      p = at(rowTop)
    }
    if (p === null || right(p.panel) > right(area) || bottom(p.panel) > bottom(area)) return null
    out.push({ cluster: g.id, ...p })
    x = right(p.panel) + BOARD.clusterGap
    rowBottom = Math.max(rowBottom, bottom(p.panel))
  }
  return out
}

/**
 * The board's area: right of the zone on a landscape work area, above it on a portrait one; with
 * no zone (a board monitor other than the gate's), the work area less its padding.
 */
export function boardArea(wa: Rect, zone: Rect | null): Rect {
  const p = BOARD.pad
  if (zone === null) {
    return {
      x: wa.x + p,
      y: wa.y + p,
      width: Math.max(0, wa.width - 2 * p),
      height: Math.max(0, wa.height - 2 * p),
    }
  }
  if (wa.width >= wa.height) {
    const x = Math.max(wa.x + p, right(zone) + p)
    return { x, y: wa.y + p, width: Math.max(0, right(wa) - p - x), height: wa.height - 2 * p }
  }
  return {
    x: wa.x + p,
    y: wa.y + p,
    width: wa.width - 2 * p,
    height: Math.max(0, zone.y - p - (wa.y + p)),
  }
}

export function placeBoard(input: BoardInput): BoardPlan {
  const shape = input.workArea.width >= input.workArea.height ? 'landscape' : 'portrait'
  const area = boardArea(input.workArea, input.zone)
  const scale = Number.isFinite(input.scale)
    ? Math.min(BOARD.maxScale, Math.max(BOARD.minScale, input.scale))
    : BOARD.minScale
  const hidden = new Set(input.hidden ?? [])
  // A column holds at most the area's height less a panel's head and foot; a wider or taller
  // widget is capped to it and scrolls inside its window.
  const full = Math.max(0, area.height - BOARD.panelHead - BOARD.panelPad)
  const widest = Math.max(0, area.width - 2 * BOARD.panelPad)
  const shown = input.clusters.map((c) => ({
    id: c.id,
    name: c.name,
    widgets: c.widgets.filter((w) => !hidden.has(w.id)),
  }))
  const order = shown.flatMap((c) => c.widgets.map((w) => w.id))

  const groups = (folded: ReadonlySet<string>, left: ReadonlySet<string>) =>
    shown
      .map((c) => {
        const kept = c.widgets.filter((w) => !left.has(w.id))
        const item = (w: BoardWidget, f: boolean): Item => ({
          id: w.id,
          width: Math.min(widest, w.width * scale),
          height: Math.min(full, (f ? BOARD.folded : w.height) * scale),
          folded: f,
        })
        // Folded widgets go to the end of their cluster, in their order.
        const open = kept.filter((w) => !folded.has(w.id)).map((w) => item(w, false))
        const lines = kept.filter((w) => folded.has(w.id)).map((w) => item(w, true))
        return { id: c.id, items: [...open, ...lines] }
      })
      .filter((g) => g.items.length > 0)

  const attempt = (gs: ReturnType<typeof groups>) => {
    if (gs.length === 0) return { packed: [], column: full }
    if (shape === 'landscape') return { packed: pack(gs, area, full), column: full }
    // Portrait: the shortest column height, from the tallest widget up, at which every cluster
    // fits in rows above the zone.
    const tallest = Math.max(...gs.flatMap((g) => g.items.map((i) => i.height)))
    for (let column = tallest; ; column = Math.min(full, column + BOARD.step)) {
      const packed = pack(gs, area, column)
      if (packed !== null || column >= full) return { packed, column }
    }
  }

  // The fewest folded, the last widgets first; only when every one is folded and the board still
  // overflows, the fewest left off, the last first, and the folding starts again without them.
  for (let off = 0; off <= order.length; off++) {
    const kept = order.slice(0, order.length - off)
    const left = order.slice(kept.length).reverse()
    for (let n = 0; n <= kept.length; n++) {
      const folded = kept.slice(kept.length - n).reverse()
      const gs = groups(new Set(folded), new Set(left))
      const { packed, column } = attempt(gs)
      if (packed === null) continue
      const widgets = gs.flatMap((g, i) =>
        g.items.map((it, j) => ({
          id: it.id,
          cluster: g.id,
          rect: packed[i]?.rects[j] ?? { x: 0, y: 0, width: 0, height: 0 },
          folded: it.folded,
        })),
      )
      const panels = packed.map((p) => ({
        cluster: p.cluster,
        name: shown.find((c) => c.id === p.cluster)?.name ?? p.cluster,
        rect: p.panel,
      }))
      return { shape, area, widgets, panels, folded, left, column }
    }
  }
  // With every widget left off the empty board fits, so the loop always returns.
  throw new Error('unreachable: the empty board always fits')
}

/** An orb's label, 104 by 34 px with a 6 px gap (the shell's LABEL_W, LABEL_H and LABEL_GAP). */
const LABEL = { w: 104, h: 34, gap: 6 }

/**
 * The orb zone the vectors use: the scene's zone (geometry.ts, no slots, the gate grown by the
 * default 1.11, one orb per portal up to MAX_BELT, 12) with each orb's label on the side away
 * from the ring's centre, kept inside the work area: the first place the shell's label rule
 * tries. The shell passes its own ScenePlan zone with the labels.
 */
export function zoneFor(wa: Rect, portals: number): Rect {
  const s = placeScene({
    workArea: wa,
    gate: 620,
    cap: 1.11,
    slots: 0,
    orbs: Math.min(portals, 12),
  })
  const cx = s.entered.x + s.entered.width / 2
  const cy = s.entered.y + s.entered.height / 2
  const labels = s.orbs.map((o) => {
    const dx = o.x + o.width / 2 - cx
    const dy = o.y + o.height / 2 - cy
    const side =
      Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'above' : 'below'
    const x =
      side === 'left'
        ? o.x - LABEL.gap - LABEL.w
        : side === 'right'
          ? right(o) + LABEL.gap
          : o.x + (o.width - LABEL.w) / 2
    const y =
      side === 'above'
        ? o.y - LABEL.gap - LABEL.h
        : side === 'below'
          ? bottom(o) + LABEL.gap
          : o.y + (o.height - LABEL.h) / 2
    return {
      x: Math.min(right(wa) - LABEL.w, Math.max(wa.x, x)),
      y: Math.min(bottom(wa) - LABEL.h, Math.max(wa.y, y)),
      width: LABEL.w,
      height: LABEL.h,
    }
  })
  const all = [s.zone, ...labels]
  const x = Math.min(...all.map((r) => r.x))
  const y = Math.min(...all.map((r) => r.y))
  return {
    x,
    y,
    width: Math.max(...all.map(right)) - x,
    height: Math.max(...all.map(bottom)) - y,
  }
}

/** Invented widget heights at scale 1 (full bodies with the frame), varied on purpose. */
const HEIGHTS = [
  182, 264, 338, 226, 412, 300, 154, 386, 242, 292, 206, 352, 172, 430, 262, 316,
].concat([194, 274, 364, 236])
/** Every portal's content is 340 px wide, plus 31 px of frame on each side; one in four is 300. */
const width = (i: number) => (i % 4 === 3 ? 362 : 402)

/** n synthetic portals, `Example Portal 1` …, in the default clusters' shares: 2 home, 2 mind. */
export function syntheticClusters(n: number): BoardCluster[] {
  const portals = Array.from({ length: n }, (_, i) => ({
    id: `example-portal-${String(i + 1)}`,
    width: width(i),
    height: HEIGHTS[i % HEIGHTS.length] ?? 240,
  }))
  const home = Math.min(2, n)
  const mind = Math.min(2, Math.max(0, n - home))
  return [
    { id: 'home', name: 'Home', widgets: portals.slice(0, home) },
    { id: 'body', name: 'Body', widgets: portals.slice(home, n - mind) },
    { id: 'mind', name: 'Mind & tools', widgets: portals.slice(n - mind) },
  ]
}

export const portalName = (id: string) => `Example Portal ${id.replace('example-portal-', '')}`

/**
 * The vectors: both monitor shapes (landscape 2560 by 1440, portrait 1440 by 2560 logical px,
 * the taskbar at the bottom) with 9, 12 and 20 portals at the default scale. The shell's tests
 * reuse them.
 */
export const BOARD_VECTORS: readonly { name: string; input: BoardInput & { zone: Rect } }[] = (
  [
    ['landscape', workArea(MONITORS.landscape, 1)],
    ['portrait', workArea(MONITORS.portrait, 1.5)],
  ] as const
).flatMap(([shape, wa]) =>
  [9, 12, 20].map((n) => ({
    name: `${shape}, ${String(n)} portals`,
    input: { workArea: wa, zone: zoneFor(wa, n), clusters: syntheticClusters(n), scale: 1.25 },
  })),
)
