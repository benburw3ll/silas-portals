// Chat photos: an action whose output has a top-level `chatPhoto` (the SDK's ChatPhoto, such as
// ring.snapshot's doorbell photo), or `chatPhotos` (one to five, such as products to choose
// between, #1035), gets them sent to the chat the assistant is answering: several as one album,
// in order, and one by one when Telegram refuses the album. Claude gets the rest of the result,
// with each photo's bytes replaced by a note: sent, or why not ("no chat" for the hub's "Try it").
// A send that may have landed is never tried again. The bytes come from the action only: nothing
// here fetches a picture. Logs carry the outcomes and sizes, never the bytes or captions.
import {
  CHAT_PHOTO_FIELD,
  CHAT_PHOTO_NOTES,
  MAX_ALERT_PHOTO_BYTES,
  pickChatPhotos,
  type ChatPhotoNote,
  type CommandPhoto,
} from '@silas/sdk'
import { mayHaveLanded } from '../telegram/send.ts'

/** Sends a photo, with an optional plain-text caption, to the chat being answered. */
export type PhotoSender = (photo: CommandPhoto, caption: string | undefined) => Promise<void>

/** One photo of an album, with its optional plain-text caption. */
export interface AlbumPhoto {
  photo: CommandPhoto
  caption: string | undefined
}

/** Sends two to five photos to the chat as one album, in order: all of them, or it throws. */
export type AlbumSender = (photos: readonly AlbumPhoto[]) => Promise<void>

export interface HandedOver {
  /** The output as Claude gets it: each photo replaced by a note. */
  output: unknown
  /** What happened to each photo, in order; empty when the output has none. */
  photos: ChatPhotoNote[]
  /** The photos' size together, for the log. */
  bytes: number
  /** How the album went, when one was tried: refused means the photos then went one by one. */
  album: 'sent' | 'refused' | 'unsure' | null
  /** Why a send failed (the first), for the log. */
  error?: unknown
}

interface Ready extends AlbumPhoto {
  /** Its place in the output's photos. */
  at: number
}

/**
 * Sends an output's chat photos, if it has any, and gives the output with the notes in their
 * place. `album` is tried for two or more; without it, or once it is refused, `send` takes
 * them one at a time.
 */
export async function handOverChatPhoto(
  output: unknown,
  send: PhotoSender | null,
  album: AlbumSender | null = null,
): Promise<HandedOver> {
  const pick = pickChatPhotos(output)
  if (pick.kind === 'none') return { output, photos: [], bytes: 0, album: null }
  // Spread keeps the fields where they were; only their values change.
  const fields = output as Record<string, unknown>
  if (pick.kind === 'refused') {
    const note = CHAT_PHOTO_NOTES[pick.note]
    return {
      output: { ...fields, ...Object.fromEntries(pick.fields.map((f) => [f, note])) },
      photos: [pick.note],
      bytes: 0,
      album: null,
    }
  }
  const notes: ChatPhotoNote[] = []
  const ready: Ready[] = []
  let bytes = 0
  for (const [at, p] of pick.photos.entries()) {
    const data = p === null ? new Uint8Array() : new Uint8Array(Buffer.from(p.data, 'base64'))
    bytes += data.length
    if (p === null || data.length === 0) notes.push('invalid')
    else if (data.length > MAX_ALERT_PHOTO_BYTES) notes.push('too-big')
    else {
      notes.push(send === null ? 'no-chat' : 'sent')
      ready.push({ at, photo: { mediaType: p.type, data }, caption: p.caption })
    }
  }
  let error: unknown
  let tried: HandedOver['album'] = null
  let single: Ready[] = send === null ? [] : ready
  if (send !== null && album !== null && ready.length > 1) {
    try {
      await album(ready.map(({ photo, caption }) => ({ photo, caption })))
      tried = 'sent'
      single = []
    } catch (err) {
      error = err
      // An album that may have landed must not go again, whole or one by one (#194).
      if (mayHaveLanded(err)) {
        tried = 'unsure'
        for (const r of ready) notes[r.at] = 'unsure'
        single = []
      } else {
        tried = 'refused'
      }
    }
  }
  for (const r of single) {
    try {
      await send?.(r.photo, r.caption)
    } catch (err) {
      error ??= err
      // A send that may have landed must not read as a refusal: Claude would take another (#194).
      notes[r.at] = mayHaveLanded(err) ? 'unsure' : 'failed'
    }
  }
  const value =
    pick.field === CHAT_PHOTO_FIELD
      ? CHAT_PHOTO_NOTES[notes[0] ?? 'invalid']
      : notes.map((n) => CHAT_PHOTO_NOTES[n])
  return {
    output: { ...fields, [pick.field]: value },
    photos: notes,
    bytes,
    album: tried,
    ...(error === undefined ? {} : { error }),
  }
}
