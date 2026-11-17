import { describe, expect, it } from 'vitest'
import { MONITORS, workArea } from '../geometry.ts'
import { inside, intersects, ORB_BUTTON, placeOrrery, type Rect } from './geometry.ts'

const AREAS = {
  landscape: workArea(MONITORS.landscape, MONITORS.landscape.scale),
  portrait: workArea(MONITORS.portrait, MONITORS.portrait.scale),
}
const corners = (r: Rect) => [
  [r.x, r.y],
  [r.x + r.width, r.y],
  [r.x, r.y + r.height],
  [r.x + r.width, r.y + r.height],
]

describe('the corner orrery’s placement rule', () => {
  for (const [name, wa] of Object.entries(AREAS)) {
    for (const belt of [6, 9, 12]) {
      const o = placeOrrery({ workArea: wa, belt })
      const from = ([x, y]: number[]) => Math.hypot((x ?? 0) - o.centre.x, (y ?? 0) - o.centre.y)

      it(`keeps everything inside the ${name} work area with ${String(belt)} orbs`, () => {
        const all = [o.gate, o.zone, o.hub, o.stage, o.body, o.figure, o.lens]
          .concat(o.orbs, o.plates, o.arms, o.slots)
          .concat([o.controls.hub, o.controls.all])
        for (const r of all) expect(inside(r, wa)).toBe(true)
        expect(o.fits).toBe(true)
        expect(o.radius).toBe(1000)
      })

      it(`gives every plate a row of its own on ${name} with ${String(belt)} orbs`, () => {
        expect(o.orbs).toHaveLength(belt)
        expect(o.plates).toHaveLength(belt)
        o.plates.forEach((plate, i) => {
          for (const other of o.plates.slice(i + 1)) expect(intersects(plate, other)).toBe(false)
          for (const orb of o.orbs) expect(intersects(plate, orb)).toBe(false)
          // Directly right of its own orb, on the orb's row, wholly outside the disc.
          const orb = o.orbs[i]
          expect(orb).toBeDefined()
          if (orb === undefined) return
          expect(plate.y + plate.height / 2).toBe(orb.y + orb.height / 2)
          expect(plate.x).toBeGreaterThan(orb.x + orb.width)
          for (const c of corners(plate)) expect(from(c)).toBeGreaterThan(o.radius)
        })
        o.orbs.forEach((orb, i) => {
          for (const other of o.orbs.slice(i + 1)) expect(intersects(orb, other)).toBe(false)
          // The whole box rides the deck: outside the rim, inside the disc's edge.
          const at = from([orb.x + orb.width / 2, orb.y + orb.height / 2])
          expect(at - orb.width / 2).toBeGreaterThanOrEqual(o.rimOuter)
          expect(at + orb.width / 2).toBeLessThanOrEqual(o.radius)
          expect(orb.width).toBeGreaterThanOrEqual(ORB_BUTTON)
        })
      })

      it(`leaves the hub screen its place on ${name} with ${String(belt)} orbs`, () => {
        expect(o.hubSide).toBe(name === 'landscape' ? 'right' : 'above')
        expect(o.hub.width).toBeGreaterThanOrEqual(960)
        expect(o.hub.height).toBeGreaterThanOrEqual(600)
        for (const r of [o.hub, o.stage]) {
          expect(intersects(r, o.zone)).toBe(false)
          for (const slot of o.slots) expect(intersects(r, slot)).toBe(false)
        }
        for (const slot of o.slots) expect(intersects(slot, o.zone)).toBe(false)
      })

      it(`keeps the cockpit inside the rim on ${name} with ${String(belt)} orbs`, () => {
        const { hub, all } = o.controls
        for (const r of [o.figure, o.body, hub, all]) {
          for (const c of corners(r)) expect(from(c)).toBeLessThanOrEqual(o.rimInner)
        }
        const lens = [o.lens.x + o.lens.width / 2, o.lens.y + o.lens.height / 2]
        expect(from(lens) + o.lens.width / 2).toBeLessThanOrEqual(o.rimInner)
        // The controls never sit under the body, the lens or each other, and are easy to hit.
        for (const r of [hub, all]) {
          expect(r.height).toBeGreaterThanOrEqual(44)
          for (const other of [o.body, o.lens, o.figure]) expect(intersects(r, other)).toBe(false)
        }
        expect(intersects(hub, all)).toBe(false)
        expect(o.body.width).toBeGreaterThanOrEqual(342)
      })

      it(`needs only ellipses and rects on ${name} with ${String(belt)} orbs`, () => {
        expect(o.shapes.filter((s) => s.kind === 'ellipse')).toHaveLength(1)
        expect(o.shapes.filter((s) => s.kind === 'rect')).toHaveLength(2 * belt)
        // Each arm's strip joins the disc to its plate with no gap.
        o.arms.forEach((arm, i) => {
          expect(from([arm.x, arm.y + arm.height / 2])).toBeLessThan(o.radius)
          expect(arm.x + arm.width).toBe(o.plates[i]?.x)
        })
      })
    }
  }

  it('says so when a belt is too long for the radius', () => {
    expect(placeOrrery({ workArea: AREAS.landscape, belt: 13 }).fits).toBe(false)
  })
})
