// Two photos side by side as one JPEG: the before-and-after picture. Core has no image library
// (ADR-0016), so this decodes and encodes with jpeg-js, pure JavaScript, and does the little
// drawing itself: scale both to one height, turn a phone's sideways photo upright by its EXIF
// orientation, and write each photo's day in its corner. JPEG only: every photo from a door is
// one, and so is every copy the widget makes; another format answers null and nothing is sent.
import jpeg from 'jpeg-js'

/** Pixels as RGBA, row by row. */
export interface Bitmap {
  width: number
  height: number
  data: Uint8Array
}

/** Each photo is scaled to this height at most; the widget's copies are 1024 px on their long side. */
export const STITCH_HEIGHT = 1024
/** The picture is never wider than this, however wide its two photos are. */
export const STITCH_MAX_WIDTH = 4096
/** The dark strip between the two photos, in pixels. */
export const STITCH_GAP = 8
const QUALITY = 88
/** A photo over this many megapixels isn't decoded: jpeg-js would need over a gigabyte. */
const MAX_MEGAPIXELS = 64
const DARK = [17, 17, 17] as const

const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8

/**
 * A JPEG's EXIF orientation, 1 to 8; 1 (upright) when it has none. A phone keeps a portrait photo
 * sideways with a 6 or an 8 here, and jpeg-js decodes the pixels as stored.
 */
export function exifOrientation(b: Uint8Array): number {
  if (!isJpeg(b)) return 1
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let at = 2
  while (at + 4 <= b.length && b[at] === 0xff) {
    const marker = b[at + 1] ?? 0
    // Start of scan: the image data begins, and no EXIF comes after it.
    if (marker === 0xda) return 1
    const size = view.getUint16(at + 2)
    const body = at + 4
    // APP1 holding "Exif\0\0", then a TIFF header.
    if (marker === 0xe1 && body + 14 <= b.length && view.getUint32(body) === 0x45786966) {
      const tiff = body + 6
      const little = view.getUint16(tiff) === 0x4949
      const ifd = tiff + view.getUint32(tiff + 4, little)
      if (ifd + 2 > b.length) return 1
      const entries = view.getUint16(ifd, little)
      for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12
        if (entry + 12 > b.length) return 1
        if (view.getUint16(entry, little) === 0x0112) {
          const value = view.getUint16(entry + 8, little)
          return value >= 1 && value <= 8 ? value : 1
        }
      }
      return 1
    }
    at = body + size - 2
  }
  return 1
}

/** A bitmap scaled to `width` by `height`: each pixel the average of the pixels it covers. */
export function resize(src: Bitmap, width: number, height: number): Bitmap {
  const out = new Uint8Array(width * height * 4)
  const sx = src.width / width
  const sy = src.height / height
  for (let y = 0; y < height; y++) {
    const y0 = Math.min(src.height - 1, Math.floor(y * sy))
    const y1 = Math.max(y0 + 1, Math.min(src.height, Math.ceil((y + 1) * sy)))
    for (let x = 0; x < width; x++) {
      const x0 = Math.min(src.width - 1, Math.floor(x * sx))
      const x1 = Math.max(x0 + 1, Math.min(src.width, Math.ceil((x + 1) * sx)))
      let r = 0
      let g = 0
      let b = 0
      for (let v = y0; v < y1; v++) {
        let i = (v * src.width + x0) * 4
        for (let u = x0; u < x1; u++, i += 4) {
          r += src.data[i] ?? 0
          g += src.data[i + 1] ?? 0
          b += src.data[i + 2] ?? 0
        }
      }
      const n = (y1 - y0) * (x1 - x0)
      const o = (y * width + x) * 4
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
      out[o + 3] = 255
    }
  }
  return { width, height, data: out }
}

/** A bitmap turned upright from EXIF `orientation` (1 to 8); 5 to 8 swap its width and height. */
export function upright(src: Bitmap, orientation: number): Bitmap {
  if (orientation < 2 || orientation > 8) return src
  const { width: w, height: h } = src
  const swap = orientation >= 5
  const width = swap ? h : w
  const height = swap ? w : h
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let u = x
      let v = y
      if (orientation === 2) u = w - 1 - x
      else if (orientation === 3) [u, v] = [w - 1 - x, h - 1 - y]
      else if (orientation === 4) v = h - 1 - y
      else if (orientation === 5) [u, v] = [y, x]
      else if (orientation === 6) [u, v] = [y, h - 1 - x]
      else if (orientation === 7) [u, v] = [w - 1 - y, h - 1 - x]
      else [u, v] = [w - 1 - y, x]
      const i = (v * w + u) * 4
      const o = (y * width + x) * 4
      out[o] = src.data[i] ?? 0
      out[o + 1] = src.data[i + 1] ?? 0
      out[o + 2] = src.data[i + 2] ?? 0
      out[o + 3] = 255
    }
  }
  return { width, height, data: out }
}

/** A JPEG's pixels as stored, or null when the bytes aren't a JPEG jpeg-js can read. */
function decode(bytes: Uint8Array): Bitmap | null {
  if (!isJpeg(bytes)) return null
  try {
    const img = jpeg.decode(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      tolerantDecoding: true,
      maxResolutionInMP: MAX_MEGAPIXELS,
      maxMemoryUsageInMB: 1024,
    })
    return img.width > 0 && img.height > 0 ? img : null
  } catch {
    return null
  }
}

/** The digits and marks a day is written with, 5 by 7 dots each, a row per string. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '/': ['00001', '00001', '00010', '00100', '01000', '10000', '10000'],
}
const GLYPH_W = 5
const GLYPH_H = 7

/**
 * Writes `text` (digits, "-" and "/"; anything else is a space) in white on a dark plate, in the
 * bottom-left corner of the `width`-wide area that starts at `left`.
 */
function label(canvas: Bitmap, left: number, width: number, text: string): void {
  const chars = Array.from({ length: text.length }, (_, i) => text.charAt(i))
  if (chars.length === 0) return
  // Dots a 1024 px photo shows at 3 px each, and never wider than the photo.
  const fit = Math.floor(width / (chars.length * (GLYPH_W + 1) + 4))
  const dot = Math.min(Math.max(1, Math.round(canvas.height / 340)), fit)
  if (dot < 1) return
  const pad = dot * 2
  const plateW = chars.length * (GLYPH_W + 1) * dot - dot + pad * 2
  const plateH = GLYPH_H * dot + pad * 2
  const x0 = left + dot
  const y0 = canvas.height - plateH - dot
  if (y0 < 0) return
  const put = (x: number, y: number, r: number, g: number, b: number, alpha: number) => {
    const i = (y * canvas.width + x) * 4
    canvas.data[i] = (canvas.data[i] ?? 0) * (1 - alpha) + r * alpha
    canvas.data[i + 1] = (canvas.data[i + 1] ?? 0) * (1 - alpha) + g * alpha
    canvas.data[i + 2] = (canvas.data[i + 2] ?? 0) * (1 - alpha) + b * alpha
  }
  for (let y = 0; y < plateH; y++) {
    for (let x = 0; x < plateW; x++) put(x0 + x, y0 + y, DARK[0], DARK[1], DARK[2], 0.7)
  }
  for (const [n, ch] of chars.entries()) {
    const rows = GLYPHS[ch]
    if (rows === undefined) continue
    const gx = x0 + pad + n * (GLYPH_W + 1) * dot
    for (const [ry, row] of rows.entries()) {
      for (let rx = 0; rx < GLYPH_W; rx++) {
        if (row[rx] !== '1') continue
        for (let dy = 0; dy < dot; dy++) {
          for (let dx = 0; dx < dot; dx++) {
            put(gx + rx * dot + dx, y0 + pad + ry * dot + dy, 255, 255, 255, 1)
          }
        }
      }
    }
  }
}

export interface StitchLabels {
  /** Written in the left photo's corner, such as its day, "2026-03-05". */
  before: string
  after: string
}

/**
 * `before` on the left and `after` on the right, both upright and at one height, as one JPEG;
 * null when either isn't a JPEG that can be read.
 */
export function sideBySide(
  before: Uint8Array,
  after: Uint8Array,
  labels?: StitchLabels,
): Uint8Array | null {
  const sides = [before, after].map((bytes) => {
    const raw = decode(bytes)
    if (raw === null) return null
    const orientation = exifOrientation(bytes)
    const swap = orientation >= 5
    return {
      raw,
      orientation,
      width: swap ? raw.height : raw.width,
      height: swap ? raw.width : raw.height,
    }
  })
  const [left, right] = sides
  if (left === null || left === undefined || right === null || right === undefined) return null
  let height = Math.min(STITCH_HEIGHT, Math.max(left.height, right.height))
  const widthAt = (s: { width: number; height: number }, h: number) =>
    Math.max(1, Math.round((s.width * h) / s.height))
  const total = widthAt(left, height) + STITCH_GAP + widthAt(right, height)
  if (total > STITCH_MAX_WIDTH) {
    height = Math.max(
      1,
      Math.floor((height * (STITCH_MAX_WIDTH - STITCH_GAP)) / (total - STITCH_GAP)),
    )
  }
  // Scaled as stored, then turned: the turn works on the small picture.
  const scaled = [left, right].map((s) => {
    const w = widthAt(s, height)
    const swap = s.orientation >= 5
    return upright(resize(s.raw, swap ? height : w, swap ? w : height), s.orientation)
  })
  const [a, b] = scaled
  if (a === undefined || b === undefined) return null
  const width = a.width + STITCH_GAP + b.width
  const canvas: Bitmap = { width, height, data: new Uint8Array(width * height * 4) }
  for (let i = 0; i < canvas.data.length; i += 4) {
    canvas.data[i] = DARK[0]
    canvas.data[i + 1] = DARK[1]
    canvas.data[i + 2] = DARK[2]
    canvas.data[i + 3] = 255
  }
  for (const [part, x0] of [
    [a, 0],
    [b, a.width + STITCH_GAP],
  ] as const) {
    for (let y = 0; y < height; y++) {
      const row = part.data.subarray(y * part.width * 4, (y + 1) * part.width * 4)
      canvas.data.set(row, (y * width + x0) * 4)
    }
  }
  if (labels !== undefined) {
    label(canvas, 0, a.width, labels.before)
    label(canvas, a.width + STITCH_GAP, b.width, labels.after)
  }
  return new Uint8Array(jpeg.encode(canvas, QUALITY).data)
}
