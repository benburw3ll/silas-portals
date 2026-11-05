// A photo an action hands to the owner's chat, such as ring.snapshot's doorbell photo. An action
// whose output has a top-level `chatPhoto` field of this shape gets the photo sent to the chat
// the assistant is answering; Claude sees the rest of the result, with the bytes replaced by a
// note that the photo was sent. Outside a chat (HTTP callers, the widget) it's plain data.
import { z } from 'zod'

/** The output field the assistant looks for. */
export const CHAT_PHOTO_FIELD = 'chatPhoto'

export const ChatPhoto = z.object({
  type: z.enum(['image/jpeg', 'image/png']),
  data: z.base64(),
})
export type ChatPhoto = z.infer<typeof ChatPhoto>
