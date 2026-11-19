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
    expect(nine.ys).toEqual([604, 604, 604, 516, 516, 516, 428, 428, 428])
    expect(nine.c.tiles.map((t) => t.x)).toEqual([24, 320, 616, 24, 320, 616, 24, 320, 616])
    expect(nine.c.tiles.every((t) => t.width === 288 && t.height === 80)).toBe(true)
    expect(nine.c.body.height).toBe(632)
    const twelve = rows(12)
    expect(twelve.ys.slice(9)).toEqual([340, 340, 340])
    expect(twelve.c.body.height).toBe(632)
    // A thirteenth view is not drawn.
    expect(rows(13).c.tiles).toEqual(twelve.c.tiles)
  })

  it('shrinks the body to its least before the top row goes on a short window', () => {
    const at = (height: number) => {
      const { c } = rows(12, height)
      return [c.tiles.length, c.body.height]
    }
    expect(at(1000)).toEqual([12, 1000 - 48 - 44 - 352])
    expect(at(804)).toEqual([12, 360])
    expect(at(803)).toEqual([9, 803 - 48 - 44 - 264])
    expect(at(600)).toEqual([3, 600 - 48 - 44 - 88])
  })
})
