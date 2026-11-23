// What kind of message the owner sent, and the one line core sends for a kind Silas can't read yet
// (#196). Core writes these lines itself, with no AI. Logs carry the kind, never the content.
import type { TgMessage } from './client.ts'

/** The kinds core tells apart, first match wins: an animation also carries a document, a venue a location. */
const KINDS = [
  'photo',
  'animation',
  'video',
  'video_note',
  'voice',
  'audio',
  'sticker',
  'venue',
  'location',
  'contact',
  'poll',
  'dice',
  'document',
] as const

export type MessageKind = (typeof KINDS)[number] | 'text' | 'other'

/** How the line names each kind Silas can't read yet. */
const NOUNS: Record<Exclude<MessageKind, 'text'>, string> = {
  photo: 'photos',
  animation: 'GIFs',
  video: 'videos',
  video_note: 'video notes',
  voice: 'voice notes',
  audio: 'audio files',
  sticker: 'stickers',
  venue: 'places',
  location: 'locations',
  contact: 'contacts',
  poll: 'polls',
  dice: 'dice',
  document: 'files',
  other: 'that kind of message',
}

/** Kinds Telegram lets the owner add a caption to; core reads the caption as text. */
const CAPTIONED = new Set<MessageKind>(['photo', 'animation', 'video', 'audio', 'document'])

/** The longest quoted text a reply carries to Silas, in characters. */
export const QUOTE_CHARS = 400

export const EDITED_LINE =
  "I don't act on edited messages. Send it again as a new message and I'll answer that."

export const FAILED_LINE =
  "⚠️ Something went wrong with that message. The details are in core's log."

export function kindOf(m: TgMessage): MessageKind {
  for (const kind of KINDS) if (m[kind] !== undefined) return kind
  return m.text === undefined ? 'other' : 'text'
}

/**
 * A forwarded message: someone else's words, never the owner's own (#306, as ADR-0036 has it for
 * a location). Any of the fields Telegram marks a forward with counts, whoever sent the original
 * and whether or not they hide their name.
 */
export const forwardedOf = (m: TgMessage): boolean =>
  m.forward_origin !== undefined ||
  m.forward_date !== undefined ||
  m.forward_from !== undefined ||
  m.forward_from_chat !== undefined ||
  m.forward_from_message_id !== undefined ||
  m.forward_sender_name !== undefined ||
  m.forward_signature !== undefined ||
  m.is_automatic_forward !== undefined

/**
 * A message whose words the owner didn't type (#306): a forwarded one, or one sent through an
 * inline bot (`via_bot`), whose text that bot wrote. Never a command, a claim or a finding, and
 * its turn is an outside one.
 */
export const notTypedOf = (m: TgMessage): boolean => forwardedOf(m) || m.via_bot !== undefined

/** The message's words: its text, or a file's caption. */
export const wordsOf = (m: TgMessage): string | undefined => m.text ?? m.caption

/** The one line for a message Silas can't read yet: what it is, and what works instead. */
export function unreadLine(kind: MessageKind): string {
  const noun = kind === 'text' ? NOUNS.other : NOUNS[kind]
  const instead = CAPTIONED.has(kind)
    ? "Add a caption, or type it out, and I'll answer that."
    : "Type it out as text and I'll answer that."
  return `I can't read ${noun} yet. ${instead}`
}

/** The id of the message a reply quotes, when Telegram gave one (#306). */
export const quotedIdOf = (m: TgMessage): number | undefined => m.reply_to_message?.message_id

/** The words of the message a reply quotes, trimmed, or undefined when it has none. */
export function quotedOf(m: TgMessage): string | undefined {
  const words = (m.reply_to_message?.text ?? m.reply_to_message?.caption)?.trim()
  if (words === undefined || words === '') return undefined
  // Cut by code points, so an emoji on the boundary is never split in half.
  const points = Array.from(words)
  return points.length <= QUOTE_CHARS
    ? words
    : `${points.slice(0, QUOTE_CHARS).join('').trimEnd()}…`
}
