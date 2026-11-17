import { describe, expect, it } from 'vitest'
import { placeDoor } from '../gate-door/geometry.ts'
import { inside, intersects, MONITORS, placeScene, workArea, type Rect } from '../geometry.ts'
import { bodyUnder, CLEAR, HANG, LEAST, MEDIUM, placeDoorMedium, placeMedium } from './geometry.ts'

const AREAS = {
  landscape: workArea(MONITORS.landscape, MONITORS.landscape.scale),
  portrait: workArea(MONITORS.portrait, MONITORS.portrait.scale),
}
const BELTS = [6, 9, 12]
/** Every set of open slots among three: none, each one, each pair, all. */
const SETS = [[], [0], [1], [2], [0, 1], [0, 2], [1, 2], [0, 1, 2]]
const xy = (r: Rect | null) => (r === null ? null : [r.x, r.y, r.width, r.height])
const bottom = (r: Rect) => r.y + r.height
const shown = (views: (Rect | null)[]) => views.filter((v): v is Rect => v !== null)

describe('the medium views under the door’s rail', () => {
  for (const [name, wa] of Object.entries(AREAS)) {
    for (const orbs of BELTS) {
      const door = placeDoor({ workArea: wa, orbs, sockets: Math.min(12, orbs + 1) })
      const gate = door.shapes.map((s) => s.rect)

      it(`${name}, ${String(orbs)} orbs: open views meet nothing and stay in the work area`, () => {
        for (const open of SETS) {
          const plan = placeDoorMedium(wa, door, open)
          const views = shown(plan.views)
          // Every slot asked for opened: the room is there on both monitors.
          expect(views).toHaveLength(open.length)
          for (const v of views) {
            expect(inside(v, wa)).toBe(true)
            for (const g of gate) expect(intersects(v, g)).toBe(false)
            for (const s of plan.slots) expect(intersects(v, s)).toBe(false)
            expect(plan.hub === null || intersects(v, plan.hub)).toBe(false)
            for (const other of views) expect(other === v || !intersects(v, other)).toBe(true)
          }
        }
      })

      it(`${name}, ${String(orbs)} orbs: the hub screen keeps its least size and its place`, () => {
        for (const open of SETS) {
          const { hub, slots } = placeDoorMedium(wa, door, open)
          if (hub === null) throw new Error('the door has a hub screen')
          expect(hub.width).toBeGreaterThanOrEqual(960)
          expect(hub.height).toBeGreaterThanOrEqual(600)
          expect(inside(hub, wa)).toBe(true)
          for (const g of gate) expect(intersects(hub, g)).toBe(false)
          for (const s of slots) expect(intersects(hub, s)).toBe(false)
          // Only its top moves, and with nothing open it is the door's own hub screen.
          expect([hub.x, hub.width, bottom(hub)]).toEqual([
            door.hub.x,
            door.hub.width,
            bottom(door.hub),
          ])
          if (open.length === 0) expect(hub).toEqual(door.hub)
        }
      })

      it(`${name}, ${String(orbs)} orbs: the rail is the same whatever is open`, () => {
        const closed = placeDoorMedium(wa, door, [])
        for (const open of SETS) {
          const plan = placeDoorMedium(wa, door, open)
          expect(plan.slots).toEqual(closed.slots)
          plan.views.forEach((v, i) => {
            const slot = plan.slots[i]
            if (v === null || slot === undefined) return
            // In place: under its own slot, as wide as it.
            expect([v.x, v.width, v.y]).toEqual([slot.x, slot.width, bottom(slot) + HANG])
          })
        }
        for (const s of closed.slots) {
          expect(inside(s, wa)).toBe(true)
          for (const g of gate) expect(intersects(s, g)).toBe(false)
        }
      })
    }
  }

  it('has these numbers on the two monitors with all three open', () => {
    const at = (wa: Rect) =>
      placeDoorMedium(wa, placeDoor({ workArea: wa, orbs: 9, sockets: 10 }), [0, 1, 2])
    const l = at(AREAS.landscape)
    expect(l.slots.map(xy)).toEqual([
      [840, 40, 356, 120],
      [1212, 40, 356, 120],
      [1584, 40, 356, 120],
    ])
    expect(l.views.map(xy)).toEqual([
      [840, 180, 356, MEDIUM.landscape],
      [1212, 180, 356, MEDIUM.landscape],
      [1584, 180, 356, MEDIUM.landscape],
    ])
    expect(xy(l.hub)).toEqual([840, 492, 1440, 704])
    const p = at(AREAS.portrait)
    expect(p.slots.map(xy)).toEqual([
      [24, 24, 432, 124],
      [472, 24, 432, 124],
      [920, 24, 432, 124],
    ])
    expect(p.views.map(xy)).toEqual([
      [24, 168, 432, MEDIUM.portrait],
      [472, 168, 432, MEDIUM.portrait],
      [920, 168, 432, MEDIUM.portrait],
    ])
    expect(xy(p.hub)).toEqual([24, 536, 1392, 780])
  })

  it('finds no room where the rail is today on the landscape monitor: the crown is under it', () => {
    const wa = AREAS.landscape
    const door = placeDoor({ workArea: wa, orbs: 9, sockets: 10 })
    const plan = placeDoorMedium(wa, door, [0, 1, 2], [], 'today')
    expect(plan.slots).toEqual(door.slots)
    expect(plan.able).toEqual([false, false, false])
    expect(shown(plan.views)).toEqual([])
    expect(plan.hub).toEqual(door.hub)
    // 60 px from the rail to the crown, less the hang and the clearance.
    expect(door.gate.y - bottom(door.slots[0] ?? door.gate)).toBe(60)
  })

  it('gives a card slot no medium size', () => {
    const wa = AREAS.portrait
    const door = placeDoor({ workArea: wa, orbs: 9, sockets: 10 })
    const plan = placeDoorMedium(wa, door, [0, 1, 2], [1])
    expect(plan.able).toEqual([true, false, true])
    expect(plan.views[1]).toBeNull()
    expect(shown(plan.views)).toHaveLength(2)
  })

  it('shortens a view to leave the hub screen 600 px, and gives none under the least height', () => {
    const wa = AREAS.portrait
    const slots = [{ x: 24, y: 24, width: 432, height: 124 }]
    const hubAt = (height: number) => ({ x: 24, y: 356, width: 1392, height })
    const tight = placeMedium({ workArea: wa, slots, open: [0], gate: [], hub: hubAt(700) })
    // The hub's bottom is at 1056: its top may drop to 456, so the view ends at 432.
    expect(xy(tight.views[0] ?? null)).toEqual([24, 168, 432, 432 - 168])
    expect(tight.hub?.height).toBe(600)
    const none = placeMedium({ workArea: wa, slots, open: [0], gate: [], hub: hubAt(620) })
    expect(1056 - 80 - 600 - CLEAR - 168).toBeLessThan(LEAST)
    expect(none.able).toEqual([false])
    expect(none.views).toEqual([null])
    expect(none.hub).toEqual(hubAt(620))
  })

  it('leaves the rail where it is when it would not fit beside the door', () => {
    // 1900 wide: the hub screen still fits beside the door, three slots from its edge do not.
    const wa = { ...AREAS.landscape, width: 1900 }
    const door = placeDoor({ workArea: wa, orbs: 9, sockets: 10 })
    expect(door.hubSide).toBe('right')
    const plan = placeDoorMedium(wa, door, [0, 1, 2])
    expect(plan.slots).toEqual(door.slots)
    expect(shown(plan.views)).toEqual([])
  })

  it('opens a body under the lowest open plate, over no plate and no slot', () => {
    for (const wa of Object.values(AREAS)) {
      const door = placeDoor({ workArea: wa, orbs: 9, sockets: 10 })
      for (const open of SETS) {
        const plan = placeDoorMedium(wa, door, open)
        plan.slots.forEach((slot) => {
          const body = bodyUnder(wa, slot, plan.views)
          expect(inside(body, wa)).toBe(true)
          expect(body.height).toBeGreaterThanOrEqual(400)
          for (const r of [...plan.slots, ...shown(plan.views)]) {
            expect(intersects(body, r)).toBe(false)
          }
          // With nothing open it is where a body under its slot is today (#472).
          if (open.length === 0) expect([body.x, body.y]).toEqual([slot.x, bottom(slot) + HANG])
        })
      }
    }
  })

  it('fits under today’s rail above the classic gate', () => {
    const wa = AREAS.landscape
    const scene = placeScene({ workArea: wa, gate: 620, cap: 1.11, slots: 3, orbs: 6 })
    const plan = placeMedium({
      workArea: wa,
      slots: scene.slots,
      open: [0, 1, 2],
      gate: [scene.zone],
      hub: null,
    })
    expect(plan.views.map((v) => v?.height)).toEqual([288, 288, 288])
    for (const v of shown(plan.views)) expect(intersects(v, scene.zone)).toBe(false)
  })
})
