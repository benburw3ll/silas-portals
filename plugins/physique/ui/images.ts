// Photos as the widget sends them: the original's bytes, plus a copy at most 1024 px on its
// long side (what Claude is sent, as in v0.1) and a thumbnail, both JPEG, made with a canvas so
// core needs no image library. Where the browser can't decode a file (or there's no canvas, as
// in tests), only the original goes, and core sends that.
import { AI_IMAGE_EDGE } from '../contract.ts'

const THUMB_EDGE = 160

export interface Upload {
  original: string
  view?: string
  thumb?: string
  fileName?: string
}

/** Base64 of bytes, in chunks so a large photo doesn't overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

async function shrink(bitmap: ImageBitmap, edge: number, quality: number): Promise<string> {
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
  const w = Math.max(1, Math.round(bitmap.width * scale))
  const h = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = new OffscreenCanvas(w, h)
  const g = canvas.getContext('2d')
  if (g === null) throw new Error('no 2d canvas')
  g.imageSmoothingQuality = 'high'
  g.drawImage(bitmap, 0, 0, w, h)
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality })
  return toBase64(new Uint8Array(await blob.arrayBuffer()))
}

export async function prepare(file: File): Promise<Upload> {
  const upload: Upload = {
    original: toBase64(new Uint8Array(await file.arrayBuffer())),
    fileName: file.name,
  }
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
    return upload
  }
  try {
    const bitmap = await createImageBitmap(file)
    try {
      upload.view = await shrink(bitmap, AI_IMAGE_EDGE, 0.85)
      upload.thumb = await shrink(bitmap, THUMB_EDGE, 0.8)
    } finally {
      bitmap.close()
    }
  } catch {
    // Not decodable here: the original alone.
  }
  return upload
}

/** The images among pasted or chosen files. */
export const imagesOf = (list: FileList | readonly File[] | null): File[] =>
  [...(list ?? [])].filter((f) => f.type.startsWith('image/'))
