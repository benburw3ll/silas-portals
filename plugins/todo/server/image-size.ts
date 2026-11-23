// A kept photo's width and height, read from its own header (ADR-0057): Telegram says them, the
// widget's photo doesn't. JPEG, PNG, GIF and WebP, the types ctx.blobs keeps as images. Pure: no
// database, no decoding of the picture itself.

export interface ImageSize {
  width: number
  height: number
}

const be16 = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0)
const le16 = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8)
const le24 = (b: Uint8Array, at: number) => le16(b, at) | ((b[at + 2] ?? 0) << 16)
const be32 = (b: Uint8Array, at: number) => be16(b, at) * 65_536 + be16(b, at + 2)
const ascii = (b: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...b.subarray(at, at + n))

/** A JPEG's size from its first start-of-frame marker. */
function jpegSize(b: Uint8Array): ImageSize | null {
  let at = 2
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null
    const marker = b[at + 1] ?? 0
    // Fill bytes, and the markers that carry no length.
    if (marker === 0xff) {
      at += 1
      continue
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2
      continue
    }
    // SOF0 to SOF15, but DHT (c4), JPG (c8) and DAC (cc) are not frames.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: be16(b, at + 5), width: be16(b, at + 7) }
    }
    at += 2 + be16(b, at + 2)
  }
  return null
}

function webpSize(b: Uint8Array): ImageSize | null {
  const chunk = ascii(b, 12, 4)
  if (chunk === 'VP8 ') return { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff }
  if (chunk === 'VP8L') {
    const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = b.subarray(21, 25)
    return {
      width: 1 + (((b1 & 0x3f) << 8) | b0),
      height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
    }
  }
  if (chunk === 'VP8X') return { width: 1 + le24(b, 24), height: 1 + le24(b, 27) }
  return null
}

/** The picture's size, or null when its header can't be read. */
export function imageSize(b: Uint8Array): ImageSize | null {
  let size: ImageSize | null = null
  if (b[0] === 0xff && b[1] === 0xd8) size = jpegSize(b)
  else if (ascii(b, 1, 3) === 'PNG' && ascii(b, 12, 4) === 'IHDR') {
    size = { width: be32(b, 16), height: be32(b, 20) }
  } else if (ascii(b, 0, 3) === 'GIF') size = { width: le16(b, 6), height: le16(b, 8) }
  else if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') size = webpSize(b)
  return size !== null && size.width >= 1 && size.height >= 1 ? size : null
}
