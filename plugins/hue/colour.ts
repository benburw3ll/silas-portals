// Shared by the server and the widget (no Node, no server code).
// A light's state as the colour the widget paints it, ported from v0.1's widget (XyRgb, CtRgb,
// HsRgb and StColor in hue-widget.ps1): CIE xy through the Hue gamut matrix with sRGB gamma,
// colour temperature by Tanner Helland's fit, and hue/saturation as plain HSV.

export interface LightColourState {
  colormode?: string | undefined
  xy?: readonly number[] | undefined
  ct?: number | undefined
  hue?: number | undefined
  sat?: number | undefined
}

type Rgb = readonly [number, number, number]

/** A warm white, for lights that report no colour (v0.1's fallback). */
const WARM: Rgb = [255, 214, 160]

const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
const hex = ([r, g, b]: Rgb) =>
  `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, '0')).join('')}`
const gamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

export function xyRgb(x: number, y: number): Rgb {
  const cy = y <= 0 ? 0.0001 : y
  const vY = 1
  const vX = x / cy
  const vZ = (1 - x - cy) / cy
  let r = Math.max(0, vX * 1.656492 - vY * 0.354851 - vZ * 0.255038)
  let g = Math.max(0, -vX * 0.707196 + vY * 1.655397 + vZ * 0.036152)
  let b = Math.max(0, vX * 0.051713 - vY * 0.121364 + vZ * 1.01153)
  const m = Math.max(r, g, b)
  if (m > 0) {
    r /= m
    g /= m
    b /= m
  }
  return [255 * gamma(r), 255 * gamma(g), 255 * gamma(b)]
}

export function ctRgb(ct: number): Rgb {
  const t = 1e6 / Math.max(153, ct) / 100
  const r = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04
  return [r, g, b]
}

export function hsRgb(hue: number, sat: number): Rgb {
  const deg = (hue / 65535) * 360
  const ch = sat / 254
  const x = ch * (1 - Math.abs(((deg / 60) % 2) - 1))
  const m = 1 - ch
  const sector = Math.floor(deg / 60) % 6
  const p: Rgb =
    sector === 0
      ? [ch, x, 0]
      : sector === 1
        ? [x, ch, 0]
        : sector === 2
          ? [0, ch, x]
          : sector === 3
            ? [0, x, ch]
            : sector === 4
              ? [x, 0, ch]
              : [ch, 0, x]
  return [255 * (p[0] + m), 255 * (p[1] + m), 255 * (p[2] + m)]
}

/** The colour a light (or a scene's light state) shows, by its colour mode first. */
export function stateHex(st: LightColourState): string {
  const [x, y] = st.xy ?? []
  const hasXy = x !== undefined && y !== undefined
  const hasCt = st.ct !== undefined && st.ct > 0
  if (st.colormode === 'xy' && hasXy) return hex(xyRgb(x, y))
  if (st.colormode === 'ct' && hasCt) return hex(ctRgb(st.ct ?? 0))
  if (st.colormode === 'hs') return hex(hsRgb(st.hue ?? 0, st.sat ?? 0))
  if (hasXy) return hex(xyRgb(x, y))
  if (hasCt) return hex(ctRgb(st.ct ?? 0))
  return hex(WARM)
}
