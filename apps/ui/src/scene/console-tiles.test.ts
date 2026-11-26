// The page's copy of the console's rule (#729): the same tiles and rows as the shell's
// `console::place_console` (layout.rs, its tests `nine_tiles_are_three_rows_…` and
// `a_work_area_too_short_for_four_rows_…`), on a window the size of the 2560 by 1440 landscape
// monitor's work area.
import { describe, expect, it } from 'vitest'
import { consoleRects } from './console.ts'

const rows = (slots: number, height = 1392) => {
  const c = consoleRects(2560, height, slots, true)
  return { c, ys: c.tiles.map((t) => t.y) }
}

describe('consoleRects', () => {
  it('draws nine tiles as three rows of three and twelve as four, as layout.rs does', () => {
    const nine = rows(9)
    expect(nine.ys).toEqual([552, 552, 552, 464, 464, 464, 376, 376, 376])
    expect(nine.c.tiles.map((t) => t.x)).toEqual([24, 320, 616, 24, 320, 616, 24, 320, 616])
    expect(nine.c.tiles.every((t) => t.width === 288 && t.height === 80)).toBe(true)
    expect(nine.c.body.height).toBe(632)
    const twelve = rows(12)
    expect(twelve.ys.slice(9)).toEqual([288, 288, 288])
    expect(twelve.c.body.height).toBe(632)
    // A thirteenth view is not drawn.
    expect(rows(13).c.tiles).toEqual(twelve.c.tiles)
  })

  it('widens a ragged top row to the console’s width, so no tile stands alone (ADR-0069)', () => {
    const four = rows(4)
    expect(four.c.tiles.slice(3)).toEqual([{ x: 24, y: 464, width: 880, height: 80 }])
    const five = rows(5)
    expect(five.c.tiles.slice(3).map((t) => [t.x, t.width])).toEqual([
      [24, 436],
      [468, 436],
    ])
    // Full rows keep three.
    expect(five.c.tiles.slice(0, 3).every((t) => t.width === 288)).toBe(true)
    expect(rows(1).c.tiles).toEqual([{ x: 24, y: 552, width: 880, height: 80 }])
    expect(rows(1).c.grown).toBe(false)
  })

  it('shrinks the body to its least before the top row goes on a short window', () => {
    const at = (height: number) => {
      const { c } = rows(12, height)
      return [c.tiles.length, c.body.height]
    }
    expect(at(1000)).toEqual([12, 1000 - 48 - 52 - 44 - 352])
    expect(at(856)).toEqual([12, 360])
    expect(at(855)).toEqual([9, 855 - 48 - 52 - 44 - 264])
    expect(at(652)).toEqual([3, 652 - 48 - 52 - 44 - 88])
  })

  it("puts the prompt at the foot, the console's width, with the panel 8 px above it (#974)", () => {
    for (const [slots, height] of [
      [0, 1392],
      [3, 700],
      [12, 1392],
    ] as const) {
      const { c } = rows(slots, height)
      expect(c.prompt).toEqual({ x: 24, y: height - 24 - 44, width: 880, height: 44 })
      const lowest = Math.max(...[c.panel, c.body, ...c.tiles].map((r) => r.y + r.height))
      expect(lowest).toBe(height - 24 - 44 - 8)
    }
    // Closed, the panel is the strip alone, still above the prompt.
    const closed = consoleRects(2560, 1392, 3, false)
    expect(closed.panel).toEqual({ x: 24, y: 1392 - 24 - 44 - 8 - 44, width: 880, height: 44 })
  })
})
