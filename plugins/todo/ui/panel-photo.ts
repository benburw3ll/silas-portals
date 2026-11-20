// A photo as todo.fromPhoto takes it: downsized in the browser with a canvas to at most 1568 px on
// its long side (as much as Claude looks at), JPEG at 0.85, base64 with no data: prefix. Where
// the browser can't decode it or has no canvas (as in tests), the original goes as it is, if it
// is small enough and of a type Claude reads.
import { MAX_PHOTO_BYTES, PHOTO_TYPES } from '../contract.ts'

export const PHOTO_EDGE = 1568
const QUALITY = 0.85

export type PhotoType = (typeof PHOTO_TYPES)[number]
export type PreparedPhoto =
  { ok: true; image: string; mediaType: PhotoType } | { ok: false; error: string }

/** Base64 of bytes, in chunks so a large photo doesn't overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

const isPhotoType = (type: string): type is PhotoType =>
  (PHOTO_TYPES as readonly string[]).includes(type)

const bytesOf = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer())

async function downsize(blob: Blob): Promise<Uint8Array | null> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null
  try {
    const bitmap = await createImageBitmap(blob)
    try {
      const scale = Math.min(1, PHOTO_EDGE / Math.max(bitmap.width, bitmap.height))
      const w = Math.max(1, Math.round(bitmap.width * scale))
      const h = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = new OffscreenCanvas(w, h)
      const g = canvas.getContext('2d')
      if (g === null) return null
      g.imageSmoothingQuality = 'high'
      g.drawImage(bitmap, 0, 0, w, h)
      const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY })
      return await bytesOf(out)
    } finally {
      bitmap.close()
    }
  } catch {
    // Not decodable here: the original, if it can go as it is.
    return null
  }
}

/** The photo ready to send, or why it can't go. */
export async function preparePhoto(blob: Blob): Promise<PreparedPhoto> {
  const small = await downsize(blob)
  if (small !== null) return { ok: true, image: toBase64(small), mediaType: 'image/jpeg' }
  if (!isPhotoType(blob.type)) {
    return { ok: false, error: "That photo's type can't be read here. Try a JPEG or PNG." }
  }
  if (blob.size > MAX_PHOTO_BYTES) {
    return { ok: false, error: 'That photo is too big to send. Try a smaller one.' }
  }
  return { ok: true, image: toBase64(await bytesOf(blob)), mediaType: blob.type }
}

/** The first image among pasted or chosen files. */
export const firstImage = (files: FileList | readonly File[] | null): File | null =>
  [...(files ?? [])].find((f) => f.type.startsWith('image/')) ?? null
