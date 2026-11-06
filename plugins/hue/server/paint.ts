// hue.paint's maths, with no AI (#138): a colour as "#rrggbb" becomes the CIE xy a light can
// show, and a white temperature in kelvin becomes mireds in its range. sRGB is gamma-decoded,
// then turned into XYZ with Philips' wide-gamut D65 matrix, the inverse of the one the widget
// shows colours with (xyRgb in ../colour.ts). A point the light can't show moves to the closest
// point of its gamut triangle, as the bridge itself would.
import type { BridgeLight } from './bridge.ts'
import { CT_RANGE } from './model.ts'

export type Xy = readonly [number, number]
/** A gamut's red, green and blue corners. */
export type Gamut = readonly [Xy, Xy, Xy]

/** Philips' gamuts by type; C is today's bulbs, and the fallback when a light doesn't say. */
export const GAMUTS: Readonly<Record<'A' | 'B' | 'C', Gamut>> = {
  A: [
    [0.704, 0.296],
    [0.2151, 0.7106],
    [0.138, 0.08],
  ],
  B: [
    [0.675, 0.322],
    [0.409, 0.518],
    [0.167, 0.04],
  ],
  C: [
    [0.6915, 0.3083],
    [0.17, 0.7],
    [0.1532, 0.0475],
  ],
}

/** The gamut a light reports, else the one its type names, else Gamut C. */
export function gamutOf(l: BridgeLight): Gamut {
  const control = l.capabilities?.control
  const [r, g, b] = control?.colorgamut ?? []
  if (r !== undefined && g !== undefined && b !== undefined) return [r, g, b]
  const type = control?.colorgamuttype
  return type === 'A' || type === 'B' ? GAMUTS[type] : GAMUTS.C
}

const linear = (c: number) => (c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92)

/** "#rrggbb" as CIE xy, before any gamut. Black has no colour, so it gives D65 white. */
export function hexToXy(hex: string): Xy {
  const n = Number.parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => linear(v / 255)) as [
    number,
    number,
    number,
  ]
  const X = r * 0.664511 + g * 0.154324 + b * 0.162028
  const Y = r * 0.283881 + g * 0.668433 + b * 0.047685
  const Z = r * 0.000088 + g * 0.07231 + b * 0.986039
  const sum = X + Y + Z
  return sum === 0 ? [0.3127, 0.329] : [X / sum, Y / sum]
}

const cross = (o: Xy, a: Xy, b: Xy) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

/** The point of segment a–b closest to p. */
function closestOn(a: Xy, b: Xy, p: Xy): Xy {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const t = Math.max(
    0,
    Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)),
  )
  return [a[0] + t * dx, a[1] + t * dy]
}

/** p if the gamut holds it, else the closest point on its edge. */
export function clampToGamut(p: Xy, [r, g, b]: Gamut): Xy {
  const d1 = cross(r, g, p)
  const d2 = cross(g, b, p)
  const d3 = cross(b, r, p)
  const inside = (d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0)
  if (inside) return p
  const dist = (q: Xy) => (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2
  return [closestOn(r, g, p), closestOn(g, b, p), closestOn(b, r, p)].reduce((best, q) =>
    dist(q) < dist(best) ? q : best,
  )
}

/** xy as the bridge takes it: four decimals. */
const round4 = (v: number) => Math.round(v * 10_000) / 10_000

/** A colour as the xy this light can show. */
export function xyFor(hex: string, l: BridgeLight): [number, number] {
  const [x, y] = clampToGamut(hexToXy(hex), gamutOf(l))
  return [round4(x), round4(y)]
}

/** A white temperature as mireds (1,000,000 / K), within this light's range. */
export function miredsFor(kelvin: number, l: BridgeLight): number {
  const range = l.capabilities?.control?.ct ?? CT_RANGE
  return Math.max(range.min, Math.min(range.max, Math.round(1_000_000 / kelvin)))
}
