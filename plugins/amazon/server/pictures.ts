// Product pictures (ADR-0051): a small copy of each product's picture, fetched once per ASIN from
// Amazon's own picture host by core's own fetch (public files: no session, no cookie) and kept
// through ctx.blobs, so the body never loads anything from Amazon. A failure leaves the picture
// out; the next read tries again. Logs hold counts only, never an address or a product.
import {
  IMAGE_BLOB_TYPES,
  MAX_CHAT_PHOTO_CAPTION,
  MAX_CHAT_PHOTOS,
  type ChatPhoto,
  type PluginContext,
} from '@silas/sdk'
import { pictureUrl } from './cart.ts'
import { cutText } from './pages.ts'

/** How a picture is fetched: the global fetch, or a test's stand-in. */
export type FetchPicture = (url: string, init: RequestInit) => Promise<Response>

/** The most one picture may be: a 96 px picture is a few KB. */
export const MAX_PICTURE_BYTES = 256 * 1024
/** The most pictures one read fetches, so a long Buy Again page costs a few seconds at most. */
export const PICTURES_PER_READ = 24
const PICTURE_TIMEOUT_MS = 10_000

/** The body, read until it passes MAX_PICTURE_BYTES (then null, and the rest is never read). */
async function readCapped(res: Response): Promise<Uint8Array | null> {
  if (res.body === null) return null
  const reader: ReadableStreamDefaultReader<Uint8Array> = res.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_PICTURE_BYTES) {
      await reader.cancel()
      return null
    }
    parts.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

async function fetchOne(fetchPicture: FetchPicture, src: string, ctx: PluginContext) {
  const url = pictureUrl(src)
  if (url === null) return null
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(PICTURE_TIMEOUT_MS)])
  const res = await fetchPicture(url, { signal, redirect: 'error' })
  if (!res.ok) return null
  const length = Number(res.headers.get('content-length') ?? '0')
  if (length > MAX_PICTURE_BYTES) return null
  const bytes = await readCapped(res)
  if (bytes === null || bytes.length === 0) return null
  const blob = await ctx.blobs.put(bytes, { types: IMAGE_BLOB_TYPES })
  return blob.id
}

/**
 * Keeps a picture for each ASIN that has none yet (`known` holds the ones that have), at most
 * PICTURES_PER_READ at a time. Answers the blob ids it kept, by ASIN.
 */
export async function keepPictures(
  ctx: PluginContext,
  fetchPicture: FetchPicture,
  wanted: readonly { asin: string; src: string | null }[],
  known: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const kept = new Map<string, string>()
  let failed = 0
  for (const { asin, src } of wanted) {
    if (kept.size + failed >= PICTURES_PER_READ) break
    if (src === null || known.has(asin) || kept.has(asin)) continue
    try {
      const id = await fetchOne(fetchPicture, src, ctx)
      if (id === null) failed += 1
      else kept.set(asin, id)
    } catch {
      failed += 1
    }
  }
  if (kept.size + failed > 0) ctx.log.info({ kept: kept.size, failed }, 'pictures kept')
  return kept
}

/**
 * Kept pictures for the owner's chat (#1040), in order, each with its caption, at most
 * MAX_CHAT_PHOTOS: the bytes come from the portal's own blobs, never from a fetched address. A
 * picture that is gone, or isn't a JPEG or a PNG (the chat's two kinds), is left out.
 */
export async function chatPhotosOf(
  ctx: PluginContext,
  wanted: readonly { image: string | null; caption: string }[],
): Promise<ChatPhoto[]> {
  const out: ChatPhoto[] = []
  for (const { image, caption } of wanted) {
    if (out.length >= MAX_CHAT_PHOTOS) break
    if (image === null) continue
    const blob = await ctx.blobs.get(image).catch(() => null)
    if (blob === null || (blob.type !== 'image/jpeg' && blob.type !== 'image/png')) continue
    out.push({
      type: blob.type,
      data: Buffer.from(blob.data).toString('base64'),
      caption: cutText(caption, MAX_CHAT_PHOTO_CAPTION),
    })
  }
  return out
}
