// Photos an action hands to the owner's chat, such as ring.snapshot's doorbell photo or a few
// products to choose between. An action whose output has a top-level `chatPhoto` field of this
// shape, or a `chatPhotos` field of one to five of them, gets the photos sent to the chat the
// assistant is answering (several as one album, in order); Claude sees the rest of the result,
// with the bytes replaced by a note per photo that it was sent (or why not). Outside a chat (HTTP
// callers, the widget) it's plain data.
import { z } from 'zod'

/** The output field the assistant looks for: one photo. */
export const CHAT_PHOTO_FIELD = 'chatPhoto'

/** The output field for several photos at once, sent as one album: products to choose from. */
export const CHAT_PHOTOS_FIELD = 'chatPhotos'

export type ChatPhotoField = typeof CHAT_PHOTO_FIELD | typeof CHAT_PHOTOS_FIELD

/** The most photos one result hands to the chat. */
export const MAX_CHAT_PHOTOS = 5

/** Telegram allows 1,024; a caption names the photo, it doesn't describe it. */
export const MAX_CHAT_PHOTO_CAPTION = 200

export const ChatPhoto = z.object({
  type: z.enum(['image/jpeg', 'image/png']),
  /** The photo, base64 without a `data:` prefix; at most 10 MB once decoded. */
  data: z.base64(),
  /** Plain text under the photo in the chat, such as the camera and the time. */
  caption: z.string().max(MAX_CHAT_PHOTO_CAPTION).optional(),
})
export type ChatPhoto = z.infer<typeof ChatPhoto>

/** One to five photos, shown in the chat as one album in this order, each with its caption. */
export const ChatPhotos = z.array(ChatPhoto).min(1).max(MAX_CHAT_PHOTOS)
export type ChatPhotos = z.infer<typeof ChatPhotos>

/** What Claude sees in place of a photo. */
export const CHAT_PHOTO_NOTES = {
  sent: 'sent to the chat',
  'no-chat': 'not sent: no chat',
  invalid: 'not sent: not a JPEG or PNG photo',
  'too-big': 'not sent: over 10 MB',
  'too-many': 'not sent: more than five photos in one result',
  both: 'not sent: chatPhoto and chatPhotos in one result',
  failed: 'not sent: Telegram refused it',
  unsure: 'may be in the chat: Telegram did not confirm it, so do not send it again',
} as const
export type ChatPhotoNote = keyof typeof CHAT_PHOTO_NOTES

/** How an output's photo fields read before anything is sent. */
export type ChatPhotoPick =
  /** Neither field (or only nulls): the output goes on as it is. */
  | { kind: 'none' }
  /** The fields can't be sent as they are: each becomes this note, and nothing is sent. */
  | { kind: 'refused'; note: 'invalid' | 'too-many' | 'both'; fields: readonly ChatPhotoField[] }
  /** The photos in order, each null when it isn't a ChatPhoto. */
  | { kind: 'photos'; field: ChatPhotoField; photos: readonly (ChatPhoto | null)[] }

const parsed = (raw: unknown): ChatPhoto | null => {
  const photo = ChatPhoto.safeParse(raw)
  return photo.success ? photo.data : null
}

/**
 * Reads an output's `chatPhoto` or `chatPhotos`. Both at once, or more than five, are refused
 * whole, so the result says so instead of sending part of what the action meant.
 */
export function pickChatPhotos(output: unknown): ChatPhotoPick {
  if (typeof output !== 'object' || output === null || Array.isArray(output)) {
    return { kind: 'none' }
  }
  const fields = output as Record<string, unknown>
  const one = fields[CHAT_PHOTO_FIELD] ?? null
  const many = fields[CHAT_PHOTOS_FIELD] ?? null
  if (one === null && many === null) return { kind: 'none' }
  if (one !== null && many !== null) {
    return { kind: 'refused', note: 'both', fields: [CHAT_PHOTO_FIELD, CHAT_PHOTOS_FIELD] }
  }
  if (one !== null) return { kind: 'photos', field: CHAT_PHOTO_FIELD, photos: [parsed(one)] }
  if (!Array.isArray(many) || many.length === 0) {
    return { kind: 'refused', note: 'invalid', fields: [CHAT_PHOTOS_FIELD] }
  }
  if (many.length > MAX_CHAT_PHOTOS) {
    return { kind: 'refused', note: 'too-many', fields: [CHAT_PHOTOS_FIELD] }
  }
  return { kind: 'photos', field: CHAT_PHOTOS_FIELD, photos: many.map(parsed) }
}
