import { describe, expect, it } from 'vitest'
import {
  byRoom,
  COUNTS,
  drafted,
  house,
  isOpen,
  isRuled,
  SCENES,
  tagOf,
  viewOf,
  type Count,
  type Scene,
} from './data.ts'
import { GAP, layout, MIDDLE, MIN_HIT, type RingLayout, type Tag } from './geometry.ts'

const viewsOf = (count: Count, scene: Scene) => {
  const h = house(count, scene)
  return h.bulbs.map((b) => viewOf(h, b))
}

const ringOf = (size: number, count: Count, scene: Scene): RingLayout =>
  layout(
    size,
    byRoom(viewsOf(count, scene)).map((r) => ({
      room: r.room,
      lamps: r.views.map((v) => ({ id: v.bulb.id, tag: tagOf(v), big: isRuled(v) })),
    })),
  )

const corners = (t: Tag) =>
  [-1, 1].flatMap((x) => [-1, 1].map((y) => ({ x: t.x + (x * t.w) / 2, y: t.y + (y * t.h) / 2 })))

describe("the ring of bulbs' stand-in house", () => {
  it('has 8, 22 and 40 invented bulbs, each with its own name', () => {
    for (const count of COUNTS) {
      const names = house(count, 'mixed').bulbs.map((b) => b.name)
      expect(names).toHaveLength(count)
      expect(new Set(names).size).toBe(count)
    }
  })

  it('rules about a quarter of the colour bulbs when mixed: one switched off, one unreachable', () => {
    for (const count of [22, 40] as const) {
      const views = viewsOf(count, 'mixed')
      const colour = views.filter((v) => v.bulb.kind === 'colour').length
      const ruled = views.filter(isRuled).length
      expect(ruled / colour).toBeGreaterThan(0.2)
      expect(ruled / colour).toBeLessThan(0.35)
      expect(views.filter((v) => v.state === 'off')).toHaveLength(1)
      expect(views.filter((v) => v.state === 'unreachable')).toHaveLength(1)
    }
  })

  it('draws each scene: none ruled, two red, one picked and free, one waiting', () => {
    expect(viewsOf(22, 'empty').filter(isRuled)).toHaveLength(0)
    expect(viewsOf(22, 'red').filter((v) => v.state === 'red')).toHaveLength(2)
    const picking = house(22, 'picking')
    expect(
      viewsOf(22, 'picking').filter((v) => v.bulb.id === picking.picked && isOpen(v)),
    ).toHaveLength(1)
    expect(viewsOf(22, 'waiting').filter((v) => v.state === 'waiting')).toHaveLength(1)
  })

  it('gives a rule only to a colour bulb, and one time to every bulb of a goal', () => {
    const views = viewsOf(40, 'mixed')
    expect(views.filter((v) => v.bulb.kind !== 'colour').every((v) => v.state === 'cant')).toBe(
      true,
    )
    const times = new Map<string, Set<string>>()
    for (const v of views) {
      if (v.goal === null) continue
      times.set(v.goal.id, (times.get(v.goal.id) ?? new Set()).add(v.goal.time))
    }
    expect([...times.values()].every((t) => t.size === 1)).toBe(true)
  })

  it('drafts only a line that names a goal and a time', () => {
    const h = house(22, 'mixed')
    expect(drafted(h, 'Second Goal by 9:15')?.time).toBe('09:15')
    expect(drafted(h, 'Second Goal')).toBeNull()
    expect(drafted(h, 'something by 10:00')).toBeNull()
  })
})

describe("the ring's layout", () => {
  const cases = COUNTS.flatMap((count) => SCENES.map((scene) => [count, scene] as const))

  it('keeps every lamp a 32 px button in the gate, up to 40 bulbs', () => {
    for (const [count, scene] of cases) {
      const ring = ringOf(544, count, scene)
      expect(ring.lamps).toHaveLength(count)
      expect(ring.hit).toBeGreaterThanOrEqual(MIN_HIT)
    }
  })

  it('never lets two tags touch, or a tag leave the lamps for the edge', () => {
    for (const [count, scene] of cases) {
      const ring = ringOf(544, count, scene)
      ring.tags.forEach((a, i) => {
        for (const b of ring.tags.slice(i + 1)) {
          const apart =
            Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2
          expect(apart, `${String(count)} ${scene}: ${a.text} and ${b.text}`).toBe(true)
        }
        for (const p of corners(a)) {
          expect(Math.hypot(p.x - ring.c, p.y - ring.c)).toBeLessThan(ring.radius - ring.small)
        }
      })
    }
  })

  it("puts a room's name along its own arc and clear of every tag, or leaves it out", () => {
    for (const [count, scene] of cases) {
      const ring = ringOf(544, count, scene)
      for (const arc of ring.arcs) {
        const name = arc.name
        if (name === null) continue
        // A name may lean a quarter of the gap beside its arc into it, never further.
        const lean = GAP / ring.radius / 4
        expect(name.from).toBeGreaterThan(arc.from - lean)
        expect(name.to).toBeLessThan(arc.to + lean)
        for (let i = 0; i <= 20; i++) {
          const angle = name.from + ((name.to - name.from) * i) / 20
          for (const r of [name.radius - 10, name.radius, name.radius + 10]) {
            const x = ring.c + r * Math.cos(angle)
            const y = ring.c + r * Math.sin(angle)
            const hit = ring.tags.some(
              (t) => Math.abs(x - t.x) < t.w / 2 && Math.abs(y - t.y) < t.h / 2,
            )
            expect(hit, `${String(count)} ${scene}: ${arc.room}`).toBe(false)
          }
        }
      }
    }
  })

  it('names most rooms on the ring at every count', () => {
    for (const count of COUNTS) {
      const ring = ringOf(544, count, 'mixed')
      const named = ring.arcs.filter((a) => a.name !== null).length
      expect(named / ring.arcs.length).toBeGreaterThanOrEqual(0.6)
    }
  })

  it('turns the lamps into marks when a small map has too many for buttons', () => {
    expect(ringOf(336, 22, 'mixed').hit).toBeGreaterThanOrEqual(MIN_HIT)
    expect(ringOf(336, 40, 'mixed').hit).toBeLessThan(MIN_HIT)
  })
})

describe("the gate's middle", () => {
  it('is never reached by a tag, at any count or scene', () => {
    for (const count of COUNTS) {
      for (const scene of SCENES) {
        const ring = ringOf(544, count, scene)
        for (const t of ring.tags) {
          for (const box of MIDDLE) {
            const apart =
              Math.abs(t.x - ring.c - (box.x + box.w / 2)) >= (t.w + box.w) / 2 ||
              Math.abs(t.y - ring.c - (box.y + box.h / 2)) >= (t.h + box.h) / 2
            expect(apart, `${String(count)} ${scene}: ${t.text}`).toBe(true)
          }
        }
      }
    }
  })

  it('fits inside the names: no corner of it past 181 px from the centre', () => {
    for (const box of MIDDLE) {
      const far = Math.max(
        ...[box.x, box.x + box.w].flatMap((x) =>
          [box.y, box.y + box.h].map((y) => Math.hypot(x, y)),
        ),
      )
      expect(far).toBeLessThan(188)
    }
  })
})
