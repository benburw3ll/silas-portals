// Chat photos: an action whose output has a top-level `chatPhoto` (the SDK's ChatPhoto, such as
// ring.snapshot's doorbell photo) gets the photo sent to the chat the assistant is answering.
// Claude gets the rest of the result, with the bytes replaced by a note: sent, or why not ("no
// chat" for the hub's "Try it"). Logs carry the outcome and size, never the bytes or caption.
import {
  CHAT_PHOTO_FIELD,
  CHAT_PHOTO_NOTES,
  ChatPhoto,
  MAX_ALERT_PHOTO_BYTES,
  type ChatPhotoNote,
  type CommandPhoto,
} from '@silas/sdk'
import { mayHaveLanded } from '../telegram/send.ts'

/** Sends a photo, with an optional plain-text caption, to the chat being answered. */
export type PhotoSender = (photo: CommandPhoto, caption: string | undefined) => Promise<void>

export interface HandedOver {
  /** The output as Claude gets it: the photo replaced by a note. */
  output: unknown
  /** What happened to the photo; null when the output has none. */
  photo: ChatPhotoNote | null
  /** The photo's size, for the log. */
  bytes: number
  /** Why the send failed, for the log. */
  error?: unknown
}

/** Sends an output's chat photo, if it has one, and gives the output with the note in its place. */
export async function handOverChatPhoto(
  output: unknown,
  send: PhotoSender | null,
): Promise<HandedOver> {
  if (typeof output !== 'object' || output === null || Array.isArray(output)) {
    return { output, photo: null, bytes: 0 }
  }
  const fields = output as Record<string, unknown>
  const raw = fields[CHAT_PHOTO_FIELD]
  if (raw === undefined || raw === null) return { output, photo: null, bytes: 0 }
  const done = (photo: ChatPhotoNote, bytes = 0, error?: unknown): HandedOver => ({
    // Spread keeps the field where it was; only its value changes.
    output: { ...fields, [CHAT_PHOTO_FIELD]: CHAT_PHOTO_NOTES[photo] },
    photo,
    bytes,
    ...(error === undefined ? {} : { error }),
  })
  const parsed = ChatPhoto.safeParse(raw)
  if (!parsed.success) return done('invalid')
  const data = new Uint8Array(Buffer.from(parsed.data.data, 'base64'))
  if (data.length === 0) return done('invalid')
  if (data.length > MAX_ALERT_PHOTO_BYTES) return done('too-big', data.length)
  if (send === null) return done('no-chat', data.length)
  try {
    await send({ mediaType: parsed.data.type, data }, parsed.data.caption)
    return done('sent', data.length)
  } catch (err) {
    // A send that may have landed must not read as a refusal: Claude would take another (#194).
    return done(mayHaveLanded(err) ? 'unsure' : 'failed', data.length, err)
  }
}
