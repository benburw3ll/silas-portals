// The console's place with no shell (dev in a browser, the e2e): the shell's rule (layout.rs,
// `console::place_console`, #695) on a work area the size of the window, so the page draws the
// console where the shell would. The shell's own rects win whenever it sends them; with none, the
// page keeps its own open state and passes it here. The shell packs tiles of mixed widths
// (ADR-0069 decision 4); here they stay rows of three, and a ragged last row is widened to the
// console's width, so no row is ragged here either. It never grows: with no shell a body opens
// in a window of its own.
import type { ConsoleRects } from './rects.ts'

const PAD = 24
const PANEL_W = 880
export const STRIP_H = 44
/** The prompt's row under the panel, and the gap above it (layout.rs `PROMPT_H`, `PROMPT_GAP`, #974). */
export const PROMPT_H = 44
const PROMPT_GAP = 8
const BODY_H = 632
const BODY_MIN_H = 360
const RAIL_W = 224
const BORDER = 1
const TILE_H = 80
const TILE_GAP = 8
const PER_ROW = 3
/** Four rows of three, as the shell's `console::MAX_TILES` (ADR-0040). */
const MAX_TILES = 4 * PER_ROW

/** The console at the bottom left of a `width` by `height` window, with `slots` tiles. */
export function consoleRects(
  width: number,
  height: number,
  slots: number,
  open: boolean,
): ConsoleRects {
  const w = Math.max(0, Math.min(PANEL_W, width - 2 * PAD))
  const wanted = Math.min(slots, MAX_TILES)
  const room = (rows: number) =>
    height - 2 * PAD - PROMPT_H - PROMPT_GAP - STRIP_H - rows * (TILE_H + TILE_GAP)
  let rows = Math.ceil(wanted / PER_ROW)
  while (rows > 0 && room(rows) < BODY_MIN_H) rows--
  const shown = Math.min(wanted, rows * PER_ROW)
  const bodyH = Math.max(0, Math.min(BODY_H, room(rows)))
  // The prompt is the console's lowest part; the panel sits above it.
  const prompt = { x: PAD, y: height - PAD - PROMPT_H, width: w, height: PROMPT_H }
  const bottom = prompt.y - PROMPT_GAP
  const openPanel = { x: PAD, y: bottom - STRIP_H - bodyH, width: w, height: STRIP_H + bodyH }
  const strip = { ...openPanel, height: STRIP_H }
  const body = { ...openPanel, y: openPanel.y + STRIP_H, height: bodyH }
  const rail = { ...body, width: Math.min(RAIL_W, w) }
  const pane = {
    x: rail.x + rail.width,
    y: body.y,
    width: Math.max(0, body.x + body.width - BORDER - rail.x - rail.width),
    height: Math.max(0, bodyH - BORDER),
  }
  const panel = open ? openPanel : { ...openPanel, y: bottom - STRIP_H, height: STRIP_H }
  // The last row, the top one, shares the console's width among its tiles: none stands alone
  // in a ragged row.
  const lastRow = Math.ceil(shown / PER_ROW) - 1
  const tiles = Array.from({ length: shown }, (_, i) => {
    const row = Math.floor(i / PER_ROW)
    const inRow = row === lastRow ? shown - row * PER_ROW : PER_ROW
    const tileW = (w - (inRow - 1) * TILE_GAP) / inRow
    return {
      x: PAD + (i % PER_ROW) * (tileW + TILE_GAP),
      y: panel.y - (row + 1) * (TILE_H + TILE_GAP),
      width: tileW,
      height: TILE_H,
    }
  })
  return { panel, strip, body, rail, pane, tiles, prompt, open, grown: false }
}
