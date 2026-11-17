import { describe, expect, it } from 'vitest'
import { MONITORS, workArea } from '../geometry.ts'
import {
  ARC_TOP,
  BUTTON,
  inside,
  intersects,
  ORB,
  PLATE_H,
  PLATE_W,
  placeGate,
  type Rect,
  SCREEN_MIN,
  socketAngles,
} from './geometry.ts'

const AREAS = {
  landscape: workArea(MONITORS.landscape, MONITORS.landscape.scale),
  portrait: workArea(MONITORS.portrait, MONITORS.portrait.scale),
}
const BELTS = [6, 9, 12]
const CASES = Object.entries(AREAS).flatMap(([name, wa]) =>
  BELTS.map((belt) => ({ name, belt, wa, plan: placeGate({ workArea: wa, belt }) })),
)
const bottom = (r: Rect) => r.y + r.height
const right = (r: Rect) => r.x + r.width

/** Whether the rect reaches into the circle inscribed in the square `c`. */
const meetsCircle = (r: Rect, c: Rect) => {
  const [cx, cy, rad] = [c.x + c.width / 2, c.y + c.height / 2, c.width / 2]
  const nx = Math.min(Math.max(cx, r.x), right(r))
  const ny = Math.min(Math.max(cy, r.y), bottom(r))
  return Math.hypot(nx - cx, ny - cy) < rad
}

/** Whether the whole rect lies in the circle inscribed in the square `c`. */
const inCircle = (r: Rect, c: Rect) => {
  const [cx, cy, rad] = [c.x + c.width / 2, c.y + c.height / 2, c.width / 2]
  return [r.x, right(r)].every((x) =>
    [r.y, bottom(r)].every((y) => Math.hypot(x - cx, y - cy) <= rad),
  )
}

describe('the great ring', () => {
  it('is 900 px on the landscape monitor and 856 px on the portrait one', () => {
    expect(placeGate({ workArea: AREAS.landscape, belt: 9 }).gate.width).toBe(900)
    expect(placeGate({ workArea: AREAS.portrait, belt: 9 }).gate.width).toBe(856)
  })

  it.each(CASES)('keeps everything inside the $name work area, belt $belt', ({ wa, plan }) => {
    const all = [
      plan.gate,
      plan.disc,
      plan.zone,
      plan.console,
      ...plan.controls,
      ...plan.sockets.flatMap((s) => [s.orb, s.plate]),
      ...plan.slots,
      plan.screen,
      ...plan.shapes.map((s) => s.rect),
    ]
    for (const r of all) expect(inside(r, wa)).toBe(true)
    // The zone is the disc, the orbs and the plates, 24 px inside the left and bottom edges.
    for (const s of plan.sockets) {
      expect(inside(s.orb, plan.zone)).toBe(true)
      expect(inside(s.plate, plan.zone)).toBe(true)
    }
    expect([plan.zone.x - wa.x, bottom(wa) - bottom(plan.zone)]).toEqual([24, 24])
  })

  it.each(CASES)('lays no plate over a plate or an orb, $name belt $belt', ({ belt, plan }) => {
    expect(plan.sockets).toHaveLength(belt)
    plan.sockets.forEach((a, i) => {
      plan.sockets.forEach((b, j) => {
        if (i === j) return
        expect(intersects(a.plate, b.plate)).toBe(false)
        // An orb is a circle: a plate may pass its box's corner, never its glass.
        expect(meetsCircle(a.plate, b.orb)).toBe(false)
        expect(Math.hypot(a.orb.x - b.orb.x, a.orb.y - b.orb.y)).toBeGreaterThanOrEqual(ORB + 8)
      })
      // Its own plate is level with it, on the outward side, tucked under the bezel.
      expect(a.plate.y + PLATE_H / 2).toBeCloseTo(a.orb.y + ORB / 2)
      expect(a.side).toBe(a.orb.x + ORB / 2 < plan.centre.x ? 'left' : 'right')
      const gap = a.side === 'left' ? a.orb.x - right(a.plate) : a.plate.x - right(a.orb)
      expect(gap).toBeCloseTo(-10)
      // The plate never lies on the ring itself, only on the rail's gutter.
      expect(meetsCircle(a.plate, plan.gate)).toBe(false)
      expect([a.plate.width, a.plate.height]).toEqual([PLATE_W, PLATE_H])
    })
  })

  it.each(CASES)('leaves the hub screen its place, $name belt $belt', ({ name, plan }) => {
    expect(plan.screenSide).toBe(name === 'landscape' ? 'right' : 'above')
    expect(plan.screen.width).toBeGreaterThanOrEqual(SCREEN_MIN.width)
    expect(plan.screen.height).toBeGreaterThanOrEqual(SCREEN_MIN.height)
    expect(intersects(plan.screen, plan.zone)).toBe(false)
    for (const s of plan.sockets) {
      expect(intersects(plan.screen, s.orb)).toBe(false)
      expect(intersects(plan.screen, s.plate)).toBe(false)
    }
    // Nothing reaches the slot rail: the zone and the screen start 24 px under the slots.
    const rail = Math.max(...plan.slots.map(bottom))
    expect(plan.zone.y).toBeGreaterThanOrEqual(rail + 24)
    expect(plan.screen.y).toBeGreaterThanOrEqual(rail + 24)
    for (const slot of plan.slots) expect(intersects(slot, plan.zone)).toBe(false)
  })

  it.each(CASES)('keeps the console and the inside in the ring, $name belt $belt', ({ plan }) => {
    expect(inCircle(plan.console, plan.disc)).toBe(true)
    for (const b of plan.controls) {
      expect(inside(b, plan.console)).toBe(true)
      expect(b.height).toBe(BUTTON.height)
      expect(b.height).toBeGreaterThanOrEqual(44)
    }
    expect(intersects(plan.controls[0], plan.controls[1])).toBe(false)
    // A regular body (342 px) fits its box, and the box clears the console.
    expect(plan.body.width).toBeGreaterThanOrEqual(342)
    expect(intersects(plan.body, plan.console)).toBe(false)
    expect(intersects(plan.lens, plan.console)).toBe(false)
    expect(intersects(plan.lens, plan.now)).toBe(false)
  })

  it.each(CASES)('covers every drawn part with a region shape, $name belt $belt', ({ plan }) => {
    const kinds = plan.shapes.map((s) => s.kind)
    const n = plan.sockets.length
    expect(kinds).toEqual([
      'ellipse',
      ...plan.sockets.map(() => 'ellipse'),
      ...plan.sockets.map(() => 'rect'),
      ...plan.slots.map(() => 'rect'),
    ])
    expect(plan.shapes[0]?.rect).toEqual(plan.disc)
    expect(plan.shapes.slice(1, 1 + n).map((s) => s.rect)).toEqual(plan.sockets.map((s) => s.orb))
    expect(plan.shapes.slice(1 + n, 1 + 2 * n).map((s) => s.rect)).toEqual(
      plan.sockets.map((s) => s.plate),
    )
  })

  it('gives an empty socket an orb shape and no plate shape', () => {
    const plan = placeGate({ workArea: AREAS.landscape, belt: 12, equipped: 9 })
    expect(plan.sockets).toHaveLength(12)
    expect(plan.shapes.filter((s) => s.kind === 'ellipse')).toHaveLength(13)
    expect(plan.shapes.filter((s) => s.kind === 'rect')).toHaveLength(9 + plan.slots.length)
  })

  it('runs the belt clockwise from the lower left, the two arcs mirrored', () => {
    expect(socketAngles(6).map(Math.round)).toEqual([215, 160, 104, 76, 21, -35])
    const nine = socketAngles(9)
    expect(nine.slice(0, 5).every((a) => a > 90)).toBe(true)
    expect(nine.slice(5).every((a) => a < 90)).toBe(true)
    expect(nine[4]).toBe(ARC_TOP)
    // An odd belt: the right arc steps as the left one does and ends one place short.
    expect(nine.slice(5)).toEqual(
      nine
        .slice(1, 5)
        .toReversed()
        .map((a) => 180 - a),
    )
  })

  it('never moves the gate with the belt, and shrinks on a small work area', () => {
    const at = (belt: number) => placeGate({ workArea: AREAS.landscape, belt }).gate
    expect(at(6)).toEqual(at(12))
    const small = { x: 0, y: 0, width: 2200, height: 1200 }
    const plan = placeGate({ workArea: small, belt: 9 })
    expect(plan.gate.width).toBe(632)
    expect(inside(plan.zone, small)).toBe(true)
    expect(plan.screen.width).toBe(SCREEN_MIN.width)
    expect(intersects(plan.screen, plan.zone)).toBe(false)
    // Narrower than 1968 px there is no room for a 400 px ring, its plates and the hub screen
    // side by side: the ring stops at 400 and the hub screen opens over it, as layout.rs does.
    const narrow = placeGate({ workArea: { x: 0, y: 0, width: 1920, height: 1032 }, belt: 9 })
    expect([narrow.gate.width, narrow.screenSide]).toEqual([400, 'over'])
  })
})
