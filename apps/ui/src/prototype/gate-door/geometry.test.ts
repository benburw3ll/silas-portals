import { describe, expect, it } from 'vitest'
import { inside, intersects, MONITORS, workArea, type Rect } from '../geometry.ts'
import { DOOR, insideShapes, meetsShapes, ORB, PLATE, placeDoor } from './geometry.ts'

const AREAS = {
  landscape: workArea(MONITORS.landscape, MONITORS.landscape.scale),
  portrait: workArea(MONITORS.portrait, MONITORS.portrait.scale),
}
const BELTS = [6, 9, 12]
const pairs = (rects: Rect[]): [Rect, Rect][] =>
  rects.flatMap((a, i) => rects.slice(i + 1).map((b): [Rect, Rect] => [a, b]))

describe('the tower door placement rule', () => {
  for (const [name, wa] of Object.entries(AREAS)) {
    for (const orbs of BELTS) {
      const s = placeDoor({ workArea: wa, orbs, sockets: Math.min(12, orbs + 1) })

      it(`${name}, ${String(orbs)} orbs: everything is inside the work area`, () => {
        const all = [s.gate, s.shelf, s.hub, s.board, s.body, s.controls.hub, s.controls.all]
        for (const r of [...all, ...s.sockets, ...s.plates, ...s.slots]) {
          expect(inside(r, wa)).toBe(true)
        }
      })

      it(`${name}, ${String(orbs)} orbs: no plate lies over another plate or an orb`, () => {
        expect(s.orbs).toHaveLength(orbs)
        expect(s.plates).toHaveLength(orbs)
        for (const [a, b] of pairs([...s.sockets, ...s.plates])) {
          expect(intersects(a, b)).toBe(false)
        }
        // One rule for every name: the plate is directly under its orb, on the orb's centre.
        s.plates.forEach((plate, i) => {
          const orb = s.orbs[i] ?? plate
          expect(plate.x + plate.width / 2).toBe(orb.x + orb.width / 2)
          expect(plate.y).toBeGreaterThan(orb.y + orb.height)
          expect([plate.width, plate.height]).toEqual([PLATE.width, PLATE.height])
          expect(orb.width).toBeGreaterThanOrEqual(56)
        })
      })

      it(`${name}, ${String(orbs)} orbs: the hub screen has its place, clear of the gate`, () => {
        expect(s.hub.width).toBeGreaterThanOrEqual(960)
        expect(s.hub.height).toBeGreaterThanOrEqual(600)
        expect(meetsShapes(s.hub, s.shapes)).toBe(false)
        expect(s.hubSide).toBe(name === 'landscape' ? 'right' : 'above')
        for (const slot of s.slots) {
          expect(intersects(slot, s.hub)).toBe(false)
          expect(meetsShapes(slot, s.shapes)).toBe(false)
        }
      })

      it(`${name}, ${String(orbs)} orbs: three shapes hold the whole gate`, () => {
        expect(s.shapes.map((x) => x.kind)).toEqual(['ellipse', 'rect', 'rect'])
        // An orb brought forward on hover (1.12 times) still lies inside the shelf.
        const grown = s.sockets.map((o) => {
          const d = (ORB * 0.12) / 2
          return { x: o.x - d, y: o.y - d, width: o.width + 2 * d, height: o.height + 2 * d }
        })
        const parts = [s.board, s.body, s.controls.hub, s.controls.all, ...grown, ...s.plates]
        for (const r of parts) expect(insideShapes(r, s.shapes)).toBe(true)
        expect(intersects(s.controls.hub, s.controls.all)).toBe(false)
        expect(Math.min(s.controls.hub.height, s.controls.all.height)).toBeGreaterThanOrEqual(44)
      })

      it(`${name}, ${String(orbs)} orbs: the door keeps its full size and a body fits`, () => {
        expect(s.scale).toBe(1)
        expect([s.gate.width, s.gate.height]).toEqual([DOOR.width, DOOR.height])
        expect(s.gate.y + s.gate.height).toBe(s.shelf.y)
        expect(s.body.width).toBeGreaterThanOrEqual(342)
        expect(inside(s.body, { ...s.opening, x: s.gate.x, width: s.gate.width })).toBe(true)
      })
    }
  }

  it('wraps the shelf into even tiers only when one row cannot fit', () => {
    expect(placeDoor({ workArea: AREAS.landscape, orbs: 12 }).tiers).toEqual([12])
    expect(placeDoor({ workArea: AREAS.portrait, orbs: 9, sockets: 10 }).tiers).toEqual([10])
    expect(placeDoor({ workArea: AREAS.portrait, orbs: 12 }).tiers).toEqual([6, 6])
  })

  it('shrinks the door, never the hub screen, on a small work area', () => {
    const small = placeDoor({ workArea: { x: 0, y: 0, width: 1280, height: 1392 }, orbs: 9 })
    expect(small.hubSide).toBe('above')
    expect(small.scale).toBeLessThan(1)
    expect(small.hub.height).toBeGreaterThanOrEqual(600)
    expect(inside(small.gate, { x: 0, y: 0, width: 1280, height: 1392 })).toBe(true)
    expect(meetsShapes(small.hub, small.shapes)).toBe(false)
  })
})
