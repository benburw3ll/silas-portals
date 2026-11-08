import { describe, expect, it } from 'vitest'
import { inside, intersects, MONITORS, placeScene, workArea, type Rect } from './geometry.ts'

const DEFAULTS = { gate: 620, cap: 1.11, slots: 3, orbs: 6 }
const landscape = workArea(MONITORS.landscape, 1)
const portrait = workArea(MONITORS.portrait, 1.5)
const xy = (r: Rect) => [r.x, r.y, r.width, r.height]

describe('the scene placement rule', () => {
  it('draws the designer’s slot rail on both monitors', () => {
    expect(placeScene({ ...DEFAULTS, workArea: landscape }).slots.map(xy)).toEqual([
      [48, 40, 356, 120],
      [420, 40, 356, 120],
      [792, 40, 356, 120],
    ])
    expect(placeScene({ ...DEFAULTS, workArea: portrait }).slots.map(xy)).toEqual([
      [24, 24, 432, 124],
      [472, 24, 432, 124],
      [920, 24, 432, 124],
    ])
  })

  it('puts the focus view 40 px right of the orb zone on landscape, above it on portrait', () => {
    const l = placeScene({ ...DEFAULTS, workArea: landscape })
    expect(l.focusSide).toBe('right')
    expect(l.focus.x).toBe(l.zone.x + l.zone.width + 40)
    expect([l.focus.width, l.focus.height, l.focus.y + l.focus.height]).toEqual([720, 644, 1312])
    const p = placeScene({ ...DEFAULTS, workArea: portrait })
    expect(p.focusSide).toBe('above')
    expect([p.focus.width, p.focus.height]).toEqual([800, 672])
    expect(p.zone.y - (p.focus.y + p.focus.height)).toBeGreaterThanOrEqual(24)
  })

  it('puts the focus view right exactly when zone right + 40 + its width + 24 fits', () => {
    const at = (width: number) => placeScene({ ...DEFAULTS, workArea: { ...landscape, width } })
    const edge = at(2560).zone.x + at(2560).zone.width + 40 + 720 + 24
    expect(at(Math.ceil(edge)).focusSide).toBe('right')
    expect(at(Math.ceil(edge) - 1).focusSide).toBe('above')
  })

  it('keeps the gate at its drawn size, bottom left, with the orbs outside the grown ring', () => {
    const s = placeScene({ ...DEFAULTS, workArea: landscape })
    expect(s.gate.width).toBe(620)
    expect(s.gate.y + s.gate.height).toBe(landscape.height - 24)
    expect(s.zone.x).toBe(24)
    const r = s.entered.width / 2
    for (const orb of s.orbs) {
      const gap = Math.hypot(orb.x + 36 - (s.entered.x + r), orb.y + 36 - (s.entered.y + r))
      expect(gap).toBeGreaterThanOrEqual(r + 36)
    }
  })

  for (const [name, mon] of Object.entries(MONITORS)) {
    for (const scale of [1, 1.25, 1.5]) {
      for (const bar of ['bottom', 'top', 'left', 'right'] as const) {
        it(`fits ${name} at ${String(scale * 100)}% with the taskbar ${bar}`, () => {
          const wa = workArea(mon, scale, bar)
          for (const slots of [0, 3, 5]) {
            const s = placeScene({ ...DEFAULTS, slots, workArea: wa })
            const all = [s.zone, s.focus, ...s.slots]
            for (const r of all) expect(inside(r, wa)).toBe(true)
            if (s.focusSide === 'above') {
              expect(s.zone.y - (s.focus.y + s.focus.height)).toBeGreaterThanOrEqual(24)
            }
            all.forEach((a, i) => {
              all.slice(i + 1).forEach((b) => {
                expect(intersects(a, b)).toBe(false)
              })
            })
          }
        })
      }
    }
  }
})
