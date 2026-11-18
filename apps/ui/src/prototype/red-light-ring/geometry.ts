// The ring's layout: every bulb a lamp on one circle just inside the disc's edge, an arc per room,
// a small tag inside each ruled lamp, and each room's name along its arc where nothing is in the
// way. Pure numbers, so the "no label collides or leaves the disc" promise is a test.
// Angles are radians, 0 at three o'clock, growing clockwise (the screen's y points down).

/** From the disc's edge to the lamps' circle. */
export const EDGE = 24
/** The space between two rooms along the lamps' circle, px. */
export const GAP = 26
/** The smallest slot a lamp can be a button in (the hit target). */
export const MIN_HIT = 32
/** The middle's three boxes in the gate's 544 px disc, from the centre: nothing on the ring may
    reach into them (ring.module.css places them). */
export const MIDDLE = [
  { x: -98, y: -160, w: 196, h: 32 },
  { x: -138, y: -116, w: 276, h: 232 },
  { x: -98, y: 120, w: 196, h: 32 },
] as const
export const TAG_H = 18
const TAG_CHAR = 6.1
const TAG_PAD = 10
/** A room's name: 12 px capitals, spaced. */
const NAME_CHAR = 9.2
/** From the lamps' circle in to the names' band. */
const NAME_IN = 36
const NAME_CAP = 9

export interface LampIn {
  id: string
  /** The tag's words, or null for a lamp with none. */
  tag: string | null
  /** A ruled lamp is drawn larger. */
  big: boolean
}

export interface GroupIn {
  room: string
  lamps: readonly LampIn[]
}

export interface Lamp {
  id: string
  angle: number
  x: number
  y: number
  big: boolean
}

export interface Tag {
  /** The lamps this tag speaks for: neighbours with the same words share one when they are close. */
  ids: string[]
  text: string
  /** The box's centre and size. */
  x: number
  y: number
  w: number
  h: number
  /** The first and last lamp's angle, for the bracket under a shared tag. */
  from: number
  to: number
}

export interface NameArc {
  from: number
  to: number
  radius: number
  /** Clear arc past each end: the path runs that much longer, so a wide glyph is never cut. */
  slack: number
  /** On the lower half the text runs the other way round, so it never hangs upside down. */
  flip: boolean
}

export interface RoomArc {
  room: string
  from: number
  to: number
  /** Null when the name has no clear stretch: the middle names the room instead. */
  name: NameArc | null
}

export interface RingLayout {
  size: number
  /** The centre, on both axes. */
  c: number
  /** The lamps' circle. */
  radius: number
  /** A lamp's slot along the circle, px. */
  slot: number
  /** A lamp's button, px square; under MIN_HIT the lamps are marks, not buttons. */
  hit: number
  big: number
  small: number
  lamps: Lamp[]
  tags: Tag[]
  arcs: RoomArc[]
}

/** How far a w by h box reaches from its centre along the direction at `angle`. */
const reach = (angle: number, w: number, h: number) =>
  (Math.abs(Math.cos(angle)) * w + Math.abs(Math.sin(angle)) * h) / 2

const overlaps = (a: Tag, b: Tag, margin: number) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 + margin && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + margin

export const tagWidth = (text: string, scale = 1) =>
  Math.ceil(text.length * TAG_CHAR * scale + TAG_PAD)

/** `fontSize` is the place's text size: 12 in the gate, 13 on the page. */
export function layout(size: number, groups: readonly GroupIn[], fontSize = 12): RingLayout {
  const scale = fontSize / 12
  const count = groups.reduce((sum, g) => sum + g.lamps.length, 0)
  const c = size / 2
  const radius = c - EDGE
  const gap = GAP / radius
  const step = (2 * Math.PI - groups.length * gap) / Math.max(1, count)
  const slot = step * radius
  // Fewer bulbs, larger lamps.
  const big = slot >= 100 ? 15 : slot >= 48 ? 13 : 11
  const small = slot >= 100 ? 10 : slot >= 48 ? 8 : 7
  const at = (angle: number, r: number) => ({
    x: c + r * Math.cos(angle),
    y: c + r * Math.sin(angle),
  })

  // The lamps: the first room starts just right of twelve o'clock, half a gap in.
  const lamps: Lamp[] = []
  const arcs: RoomArc[] = []
  const runs: { text: string; lamps: Lamp[] }[] = []
  let angle = -Math.PI / 2 + gap / 2 + step / 2
  for (const g of groups) {
    if (g.lamps.length === 0) continue
    const first = angle
    let run: { text: string; lamps: Lamp[] } | null = null
    for (const l of g.lamps) {
      const lamp = { id: l.id, angle, ...at(angle, radius), big: l.big }
      lamps.push(lamp)
      // Neighbours with the same words share a tag only when two tags would not fit side by side.
      if (l.tag === null) run = null
      else if (run !== null && run.text === l.tag && slot < 2.2 * tagWidth(l.tag, scale))
        run.lamps.push(lamp)
      else {
        run = { text: l.tag, lamps: [lamp] }
        runs.push(run)
      }
      angle += step
    }
    arcs.push({ room: g.room, from: first - step / 2, to: angle - step / 2, name: null })
    angle += gap
  }

  // The tags: inside the lamp, one step further in when a neighbour's tag is in the way.
  const tags: Tag[] = []
  for (const run of runs) {
    const first = run.lamps[0]
    const last = run.lamps[run.lamps.length - 1]
    if (first === undefined || last === undefined) continue
    const mid = (first.angle + last.angle) / 2
    const w = tagWidth(run.text, scale)
    const lampR = first.big ? big : small
    let tag: Tag | null = null
    for (let level = 0; level < 3; level++) {
      const r = radius - lampR - 5 - reach(mid, w, TAG_H) - level * (TAG_H + 4)
      tag = {
        ids: run.lamps.map((l) => l.id),
        text: run.text,
        ...at(mid, r),
        w,
        h: TAG_H,
        from: first.angle,
        to: last.angle,
      }
      const placed = tag
      if (!tags.some((t) => overlaps(placed, t, 3))) break
    }
    if (tag !== null) tags.push(tag)
  }

  // The rooms' names: on the band inside the lamps, in the widest stretch no tag covers.
  const nameR = radius - NAME_IN
  // A name may lean a quarter of the gap into it on each side of its arc.
  const pad = 6 / nameR - gap / 4
  for (const arc of arcs) {
    const blocked: [number, number][] = []
    for (const t of tags) {
      const centre = Math.atan2(t.y - c, t.x - c)
      // Across the tag, at right angles to the radius.
      const half = (reach(centre + Math.PI / 2, t.w, t.h) + 6) / (nameR - NAME_CAP)
      for (const turn of [-2 * Math.PI, 0, 2 * Math.PI]) {
        const from = centre + turn - half
        const to = centre + turn + half
        if (to > arc.from && from < arc.to) blocked.push([from, to])
      }
    }
    blocked.sort((a, b) => a[0] - b[0])
    let free: [number, number] = [0, 0]
    let cursor = arc.from + pad
    for (const [from, to] of [...blocked, [arc.to - pad, arc.to] as [number, number]]) {
      if (from - cursor > free[1] - free[0]) free = [cursor, from]
      cursor = Math.max(cursor, to)
    }
    const need = (arc.room.length * NAME_CHAR * scale) / nameR
    if (free[1] - free[0] < need) continue
    const centre = Math.min(
      Math.max((arc.from + arc.to) / 2, free[0] + need / 2),
      free[1] - need / 2,
    )
    const flip = Math.sin(centre) > 0
    arc.name = {
      from: centre - need / 2,
      to: centre + need / 2,
      radius: flip ? nameR + NAME_CAP : nameR,
      slack: Math.min(centre - need / 2 - free[0], free[1] - centre - need / 2),
      flip,
    }
  }

  return {
    size,
    c,
    radius,
    slot,
    hit: Math.min(40, Math.floor(slot)),
    big,
    small,
    lamps,
    tags,
    arcs,
  }
}

/** An arc of the circle of radius r about (c, c) as an SVG path, from one angle to the other. */
export function arcPath(c: number, r: number, from: number, to: number): string {
  const p = (a: number) => `${(c + r * Math.cos(a)).toFixed(1)} ${(c + r * Math.sin(a)).toFixed(1)}`
  const large = Math.abs(to - from) > Math.PI ? 1 : 0
  return `M ${p(from)} A ${String(r)} ${String(r)} 0 ${String(large)} ${to > from ? '1' : '0'} ${p(to)}`
}

/** A room name's path: clockwise on the upper half, the other way on the lower. */
export const namePath = (c: number, n: NameArc) =>
  n.flip
    ? arcPath(c, n.radius, n.to + n.slack, n.from - n.slack)
    : arcPath(c, n.radius, n.from - n.slack, n.to + n.slack)
