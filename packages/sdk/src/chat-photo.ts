// A photo an action hands to the owner's chat, such as ring.snapshot's doorbell photo. An action
// whose output has a top-level `chatPhoto` field of this shape gets the photo sent to the chat
// the assistant is answering; Claude sees the rest of the result, with the bytes replaced by a
// note that the photo was sent (or why not). Outside a chat (HTTP callers, the widget) it's plain
// data.
import { z } from 'zod'

/** The output field the assistant looks for. */
export const CHAT_PHOTO_FIELD = 'chatPhoto'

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

/** What Claude sees in place of the photo. */
export const CHAT_PHOTO_NOTES = {
  sent: 'sent to the chat',
  'no-chat': 'not sent: no chat',
  invalid: 'not sent: not a JPEG or PNG photo',
  'too-big': 'not sent: over 10 MB',
  failed: 'not sent: Telegram refused it',
  unsure: 'may be in the chat: Telegram did not confirm it, so do not send it again',
} as const
export type ChatPhotoNote = keyof typeof CHAT_PHOTO_NOTES
