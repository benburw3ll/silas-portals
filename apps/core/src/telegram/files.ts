// Videos and other files the owner sends the bot (ADR-0078). When a portal keeps files (Files,
// FILE_KEEPERS), core fetches each one under MAX_FILE_BYTES, the most Telegram hands a bot, and
// hands it to that portal, which keeps it and says the one line back. No AI and no portal claim
// ever sees one, and core never opens it: its name and type are the sender's app's word, kept
// only to show and to save it under. With no portal keeping files, nothing is fetched and the
// message goes on as before (its caption to Silas, or the line for a kind Silas can't read).
// Logs carry kinds, sizes and outcomes, never a name, a caption or bytes.
import type { IncomingFile } from '@silas/sdk'
import type { TgAttachment, TgMessage } from './client.ts'

/** Telegram hands a bot no file over 20 MB (getFile refuses it): the most core asks for. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024

export const FILE_TOO_BIG_LINE =
  "That file is over 20 MB, the most Telegram hands a bot, so I couldn't keep it. Copy it to the PC another way."
export const FILE_FAILED_LINE =
  "⚠️ I couldn't get that file from Telegram. Send it again to try once more."

/** The longest name a file is kept under, in characters. */
const MAX_NAME_CHARS = 120

/** A video or file message as core reads it, before anything is fetched. No bytes. */
export interface SentFile {
  kind: IncomingFile['kind']
  file: TgAttachment
  caption: string
}

/**
 * The message's video or file, or undefined when it is neither (or doesn't read as one). A GIF
 * (`animation`) also carries a document, so it is left alone, as a voice note is.
 */
export function sentFileOf(m: TgMessage): SentFile | undefined {
  if (m.animation !== undefined) return undefined
  const caption = (m.caption ?? '').trim()
  const video = m.video ?? m.video_note
  if (video !== undefined)
    return video === null ? undefined : { kind: 'video', file: video, caption }
  const file = m.document ?? m.audio
  if (file === undefined || file === null) return undefined
  return { kind: 'file', file, caption }
}

/**
 * A name safe to show and to save under: the last part of what the app gave, with no path, no
 * control characters, none of Windows' reserved ones and no invisible direction marks (a
 * right-to-left override would show a ".exe" named backwards as a PDF), cut to MAX_NAME_CHARS. "" when
 * nothing is left.
 */
export function safeFileName(name: string | undefined): string {
  if (name === undefined) return ''
  const last = name.split(/[\\/]/).pop() ?? ''
  const clean = last
    // eslint-disable-next-line no-control-regex -- control characters are what this removes
    .replace(/[\u0000-\u001f\u007f<>:"|?*\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
  return Array.from(clean).slice(0, MAX_NAME_CHARS).join('')
}

/** The file as a keeper gets it, once its bytes are fetched. */
export function incomingFile(sent: SentFile, data: Uint8Array): IncomingFile {
  const f = sent.file
  const side = f.length ?? 0
  return {
    kind: sent.kind,
    data,
    name: safeFileName(f.file_name),
    mediaType: f.mime_type ?? '',
    width: Math.max(0, Math.round(f.width ?? side)),
    height: Math.max(0, Math.round(f.height ?? side)),
    seconds: Math.max(0, Math.round(f.duration ?? 0)),
    caption: sent.caption,
  }
}
