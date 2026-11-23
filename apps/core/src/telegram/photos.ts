// Photos the owner sends the bot (#211). Telegram offers each photo in several sizes; core fetches
// the largest one under MAX_PHOTO_BYTES (download.ts checks the cap before and while it reads),
// and tells what it got from the bytes. Nothing here keeps the photo: a portal that claims it may
// store it with ctx.blobs (ADR-0016), and Silas gets it as an image for one turn only, while chat
// memory keeps a short note ("[photo] <caption>"). Logs carry sizes and outcomes, never bytes.
//
// ADR-0022's grid: a photo is the `media` class, and Telegram carries `media` by default ("Yes,
// as today"). The owner's switch for it arrives with #112; until then photos are taken.
import { sniffImageType, type IncomingPhoto } from '@silas/sdk'
import { z } from 'zod'
import { TgPhotoSize, type TelegramClient, type TgMessage } from './client.ts'
import { fetchCapped } from './download.ts'
import { notTypedOf, quotedOf } from './kinds.ts'

/**
 * The largest photo core takes: base64 of it stays under the 5 MB Claude's API takes per image.
 * Telegram's largest size of a phone photo is usually well under 1 MB.
 */
export const MAX_PHOTO_BYTES = 3_500_000

export const PHOTO_TOO_BIG_LINE = `That photo is over ${(MAX_PHOTO_BYTES / 1e6).toFixed(1)} MB, too big for me to read. Send a smaller one.`
export const PHOTO_FAILED_LINE =
  "⚠️ I couldn't get that photo from Telegram. Send it again to try once more."
export const ALBUM_LINE =
  'I read one photo per message, so I took only the first of that album. Send the others on their own to have them read.'
/** A photo of an album core no longer knows (#678): after a restart, or long after its first. */
export const ALBUM_LOST_LINE =
  "I lost track of the album that photo came in, so I didn't read it. Send it again with the album's caption to have it read."

/** A photo message as core keeps it to answer, ask about (#86) or run again (#202): no bytes. */
export const SentPhoto = z.object({
  sizes: z.array(TgPhotoSize),
  caption: z.string(),
  quoted: z.string().optional(),
  /**
   * It was forwarded, or sent through an inline bot (#306): someone else's photo and caption,
   * so never a command, a claim or a finding, and its caption reaches Silas as outside text.
   */
  forwarded: z.literal(true).optional(),
})
export type SentPhoto = z.output<typeof SentPhoto>

/** A photo message's sizes, caption and quote; undefined when it isn't a photo. */
export function sentPhotoOf(m: TgMessage): SentPhoto | undefined {
  if (m.photo === undefined) return undefined
  const quoted = quotedOf(m)
  return {
    sizes: m.photo.filter((s) => s !== null),
    caption: (m.caption ?? '').trim(),
    ...(quoted === undefined ? {} : { quoted }),
    ...(notTypedOf(m) ? { forwarded: true as const } : {}),
  }
}

/** What chat memory keeps of a photo, and what Silas reads beside it. */
export const photoNote = (caption: string): string =>
  caption === '' ? '[photo]' : `[photo] ${caption}`

export type FetchedPhoto =
  | { ok: true; photo: Omit<IncomingPhoto, 'caption'> }
  | { ok: false; why: 'too-big' }
  | { ok: false; why: 'failed'; error: unknown }

/**
 * Fetches the largest size under `maxBytes`. A size over it by Telegram's word is skipped
 * unfetched; one that turns out over it while read gives way to the next smaller one. Throws
 * only an abort.
 */
export async function fetchPhoto(
  client: TelegramClient,
  sizes: readonly TgPhotoSize[],
  signal: AbortSignal,
  maxBytes = MAX_PHOTO_BYTES,
): Promise<FetchedPhoto> {
  if (sizes.length === 0) {
    return { ok: false, why: 'failed', error: new Error('the photo came with no size core reads') }
  }
  const candidates = [...sizes]
    .filter((s) => s.file_size === undefined || s.file_size <= maxBytes)
    .sort((a, b) => b.width * b.height - a.width * a.height)
  for (const size of candidates) {
    const got = await fetchCapped(client, size.file_id, size.file_size, maxBytes, signal)
    if (!got.ok && got.why === 'too-big') continue
    if (!got.ok) return got
    const mediaType = sniffImageType(got.data)
    if (mediaType === null) {
      return { ok: false, why: 'failed', error: new Error('the file is not an image core reads') }
    }
    return {
      ok: true,
      photo: { mediaType, data: got.data, width: size.width, height: size.height },
    }
  }
  return { ok: false, why: 'too-big' }
}
