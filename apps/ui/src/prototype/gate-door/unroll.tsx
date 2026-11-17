// Unrolls a band of a round image layer (the ring, the field) into a straight strip on a canvas:
// the door's jambs are the ring's lower half laid straight, so the crown (the ring's own top
// half) runs into them without a seam and every pixel is still the owner's art. Done once per
// strip, at the image's own resolution; nothing here animates. Dev only.
import { useEffect, useRef, type CSSProperties } from 'react'

export interface Strip {
  src: string
  /** The band's radii, in the image's px from its centre (the image is square). */
  outer: number
  inner: number
  /** The radius whose arc keeps its length: one strip px along is one image px on that arc. */
  pitch: number
  /** How far the strip runs, in image px, from 9 o'clock (left) or 3 o'clock (right) downward. */
  length: number
  side: 'left' | 'right'
}

const images = new Map<string, Promise<ImageData>>()

function pixels(src: string): Promise<ImageData> {
  let found = images.get(src)
  if (found === undefined) {
    found = new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => {
        const c = document.createElement('canvas')
        c.width = img.naturalWidth
        c.height = img.naturalHeight
        const ctx = c.getContext('2d', { willReadFrequently: true })
        if (ctx === null) {
          reject(new Error('no 2d canvas'))
          return
        }
        ctx.drawImage(img, 0, 0)
        resolve(ctx.getImageData(0, 0, c.width, c.height))
      }
      img.onerror = () => {
        reject(new Error(`could not load ${src}`))
      }
      img.src = src
    })
    images.set(src, found)
  }
  return found
}

/** The strip's pixels: each one sampled (bilinear) from its place on the band. */
export function unroll(source: ImageData, strip: Strip): ImageData {
  const width = Math.round(strip.outer - strip.inner)
  const height = Math.round(strip.length)
  const out = new ImageData(width, height)
  const { data: from, width: sw, height: sh } = source
  const c = sw / 2
  for (let v = 0; v < height; v++) {
    const phi = (v + 0.5) / strip.pitch
    const cos = Math.cos(phi)
    const sin = Math.sin(phi)
    for (let u = 0; u < width; u++) {
      // u runs from the band's outside inward; on the right jamb the outside is the right edge.
      const r = strip.outer - u - 0.5
      const x = (strip.side === 'left' ? c - r * cos : c + r * cos) - 0.5
      const y = c + r * sin - 0.5
      const x0 = Math.floor(x)
      const y0 = Math.floor(y)
      const fx = x - x0
      const fy = y - y0
      const o = 4 * (v * width + (strip.side === 'left' ? u : width - 1 - u))
      for (let ch = 0; ch < 4; ch++) {
        const at = (px: number, py: number) =>
          px < 0 || py < 0 || px >= sw || py >= sh ? 0 : (from[4 * (py * sw + px) + ch] ?? 0)
        out.data[o + ch] =
          at(x0, y0) * (1 - fx) * (1 - fy) +
          at(x0 + 1, y0) * fx * (1 - fy) +
          at(x0, y0 + 1) * (1 - fx) * fy +
          at(x0 + 1, y0 + 1) * fx * fy
      }
    }
  }
  return out
}

/** A canvas holding the strip, drawn once the image has loaded; `onReady` either way. */
export function Unrolled({
  strip,
  className,
  style,
  onReady,
}: {
  strip: Strip
  className?: string | undefined
  style?: CSSProperties
  onReady?: () => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { src, outer, inner, pitch, length, side } = strip
  useEffect(() => {
    let live = true
    void pixels(src)
      .then((source) => {
        const canvas = ref.current
        if (!live || canvas === null) return
        const out = unroll(source, { src, outer, inner, pitch, length, side })
        canvas.width = out.width
        canvas.height = out.height
        canvas.getContext('2d')?.putImageData(out, 0, 0)
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) onReady?.()
      })
    return () => {
      live = false
    }
  }, [src, outer, inner, pitch, length, side, onReady])
  return <canvas ref={ref} className={className} style={style} aria-hidden="true" />
}
