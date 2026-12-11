// Telegram messages, as v0.1's bot sends them: the assistant's light Markdown turned into
// Telegram's HTML, long texts split under Telegram's 4,096-character limit with the buttons on
// the last part, a photo with the text as its caption, and a resend as plain text when Telegram
// can't parse the HTML. Each message is tried as send.ts says (#194).
import { ALERT_PHOTO_TYPES, MAX_ALERT_PHOTO_BYTES, type CommandPhoto } from '@silas/sdk'
import type { SentNote } from '../assistant/notes.ts'
import type { Logger } from '../log.ts'
import type { Button, SendMessage, SendPhoto, TelegramClient } from './client.ts'
import { TelegramError } from './client.ts'
import { mayHaveLanded, sendFailure, trySend, type TryOptions } from './send.ts'
import { head } from '../text.ts'

/** Below Telegram's 4,096, as in v0.1, so escaping can't push a part over. */
export const PART_CHARS = 3900

/** Button data of core's and plugins' commands starts with this, then the command. */
export const CORE_CALLBACK = 'wb:'

/** Button data of core's alerts (ADR-0015): "wa:<alert row>:<button>". */
export const ALERT_CALLBACK = 'wa:'

/** Telegram's limit for a photo's caption, counted on the text it shows. */
export const CAPTION_CHARS = 1024

/** A reply: HTML text, and buttons under it; with a photo, the text is its caption. */
export interface Reply {
  text: string
  buttons?: Button[][]
  photo?: CommandPhoto
  /** What the owner's conversation keeps of it once it's sent (#208); nothing when absent. */
  note?: SentNote
  /**
   * A claimed photo's caption asked Silas something (#1120): the door runs one assistant turn with
   * the photo and the owner's own caption after this reply. Never sent itself.
   */
  ask?: true
}

export const esc = (s: string): string =>
  s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c)

/**
 * The assistant's Markdown as Telegram HTML: bullets, **bold** and `code`, as v0.1 does it, and
 * [links](https://…) to a web address, so the owner taps words, not raw Markdown. An address may
 * hold pairs of brackets one deep ("…/Zorb_(unit)"); any other bracket ends it.
 */
export const md2html = (s: string): string =>
  esc(s)
    .replace(/\[([^\]\n]+)\]\((https?:\/\/(?:[^\s()"]|\([^\s()"]*\))+)\)/g, '<a href="$2">$1</a>')
    .replace(/^[ \t]*[-*] /gm, '• ')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')

/** Telegram HTML as plain text, for the resend when the HTML is refused. */
export const plain = (html: string): string =>
  html
    // A link keeps its address, which is all a plain resend can give.
    .replace(/<a href="([^"]*)">([^<]*)<\/a>/g, '$2 ($1)')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

export { head }

/** The longest of esc()'s entities, "&amp;". */
const ENTITY_CHARS = 5

/**
 * Where to cut a piece of Telegram HTML so its end holds no half of an entity ("&am") or of a tag
 * ('<a href="…'): before the "&" or the "<" that starts it. Telegram shows half an entity as it
 * is and refuses half a tag, and the plain resend can't strip one. The piece's whole length when
 * its end is clean, or when the cut would leave nothing.
 */
function cleanCut(piece: string): number {
  let cut = piece.length
  const amp = piece.lastIndexOf('&')
  if (amp > piece.length - ENTITY_CHARS && !piece.includes(';', amp)) cut = amp
  const tag = piece.lastIndexOf('<', cut - 1)
  if (tag >= 0 && !piece.slice(tag, cut).includes('>')) cut = tag
  return cut > 0 ? cut : piece.length
}

/** An opening or closing HTML tag. Telegram's tags have no self-closing form. */
const TAG = /<(\/?)([a-z][a-z0-9-]*)(?:\s[^>]*)?>/gi

/** Opening tags at the very end of a piece. */
const TRAILING_OPENERS = /(?:<[a-z][^>]*>)+$/i

/** The tags `html` leaves open at its end, outermost first, each as it was written. */
function openTags(html: string): { name: string; tag: string }[] {
  const open: { name: string; tag: string }[] = []
  for (const [tag, close, name = ''] of html.matchAll(TAG)) {
    const lower = name.toLowerCase()
    if (close === '') open.push({ name: lower, tag })
    else {
      const at = open.findLastIndex((t) => t.name === lower)
      if (at >= 0) open.splice(at)
    }
  }
  return open
}

/** How far back from a cut a piece may end early, at a space, so no word is split. */
const WORD_ROOM = 200

/**
 * `whole`, the start of `rest`, ended after its last space when it would otherwise end inside a
 * word that goes on in `rest`, and that space is near its end; else `whole` as it is.
 */
function atWordEnd(whole: string, rest: string): string {
  if (whole.length >= rest.length || /\s$/.test(whole) || /\s/.test(rest.charAt(whole.length))) {
    return whole
  }
  const space = whole.search(/\s\S*$/)
  return space > 0 && space > whole.length - WORD_ROOM ? whole.slice(0, space + 1) : whole
}

/**
 * The next piece of `rest`, at most PART_CHARS with the closing tags it needs: ended at a word's
 * end when one is near, cut clean (see cleanCut), with any opening tags at its very end left for
 * the next piece. Shorter while the tags it leaves open don't fit after it.
 */
function nextPiece(rest: string): { piece: string; open: { name: string; tag: string }[] } {
  for (let room = PART_CHARS; room > 0;) {
    const whole = atWordEnd(head(rest, room), rest)
    const clean = whole.slice(0, cleanCut(whole))
    const bare = clean.replace(TRAILING_OPENERS, '')
    const piece = bare === '' ? clean : bare
    const open = openTags(piece)
    const closing = open.reduce((n, t) => n + t.name.length + 3, 0)
    if (piece.length + closing <= PART_CHARS) return { piece, open }
    room = Math.min(room - 1, PART_CHARS - closing)
  }
  return { piece: rest, open: [] }
}

/**
 * A line cut into pieces of at most PART_CHARS UTF-16 units, never between an emoji's halves nor
 * inside an HTML entity or tag. A tag open at a cut is closed at the piece's end and opened again
 * at the next one's start, so each piece is valid HTML on its own (Telegram refuses one that
 * isn't) and a link's plain resend keeps its address.
 */
function cutLine(line: string): string[] {
  const pieces: string[] = []
  let rest = line
  while (rest.length > PART_CHARS) {
    const { piece, open } = nextPiece(rest)
    const next = open.map((t) => t.tag).join('') + rest.slice(piece.length)
    if (piece.length < rest.length && next.length < rest.length) {
      const closing = open.map((t) => `</${t.name}>`).reverse()
      pieces.push(piece + closing.join(''))
      rest = next
    } else {
      // Tags too long to open again with room to spare: cut as it falls, so the line still ends.
      const whole = head(rest, PART_CHARS)
      const cut = whole.slice(0, cleanCut(whole))
      pieces.push(cut)
      rest = rest.slice(cut.length)
    }
  }
  pieces.push(rest)
  return pieces
}

/** Splits on line breaks into parts of at most PART_CHARS, cutting longer lines. */
export function split(text: string): string[] {
  const lines = (text === '' ? '…' : text).split('\n').flatMap(cutLine)
  const parts = ['']
  for (const line of lines) {
    const i = parts.length - 1
    const last = parts[i] ?? ''
    if (last !== '' && last.length + 1 + line.length > PART_CHARS) parts.push(line)
    else parts[i] = last === '' ? line : `${last}\n${line}`
  }
  return parts.map((p) => (p === '' ? '…' : p))
}

export interface SendOptions extends TryOptions {
  /** Delivered without a sound (Telegram's `disable_notification`). */
  silent?: boolean
  /** Hears the id of each text message of the reply as it is sent (#306: Silas's own answers). */
  onSent?: (messageId: number) => void
}

/** Telegram refused the HTML, so the same words go again as plain text. */
export const refusedHtml = (err: unknown): boolean =>
  err instanceof TelegramError && /parse entities/i.test(err.message)

/**
 * Sends a reply to a chat, in parts, with its buttons on the last one. A photo goes first: with
 * the text as its caption and the buttons under it when the text fits Telegram's caption, else
 * on its own, followed by the text. Each message is tried as send.ts says, and the first that
 * still fails ends the reply with its error: the parts before it stay sent. Answers the id of
 * the last message sent, the one the buttons are on (#148 edits it later).
 */
export async function sendReply(
  client: TelegramClient,
  chat: number,
  reply: Reply,
  opts: SendOptions = {},
): Promise<number> {
  const keyboard =
    reply.buttons === undefined || reply.buttons.length === 0
      ? undefined
      : { inline_keyboard: reply.buttons }
  const quiet = opts.silent === true ? { disable_notification: true } : {}
  if (reply.photo !== undefined) {
    if (!(ALERT_PHOTO_TYPES as readonly string[]).includes(reply.photo.mediaType)) {
      throw new Error('a reply photo must be a JPEG or PNG')
    }
    if (reply.photo.data.length > MAX_ALERT_PHOTO_BYTES) {
      throw new Error('a reply photo must be at most 10 MB')
    }
    const base = { chat_id: chat, photo: reply.photo, ...quiet }
    const photo = (body: SendPhoto) =>
      trySend('photo', (signal) => client.sendPhoto(body, signal), opts)
    if (plain(reply.text).length > CAPTION_CHARS) {
      await photo({ ...base, caption: '' })
    } else {
      const captioned = { ...base, ...(keyboard === undefined ? {} : { reply_markup: keyboard }) }
      try {
        return (await photo({ ...captioned, caption: reply.text, parse_mode: 'HTML' })).message_id
      } catch (err) {
        if (!refusedHtml(err)) throw err
        return (await photo({ ...captioned, caption: plain(reply.text) })).message_id
      }
    }
  }
  const message = (body: SendMessage) =>
    trySend('message', (signal) => client.sendMessage(body, signal), opts)
  const parts = split(reply.text)
  let last = 0
  for (const [i, text] of parts.entries()) {
    const base = {
      chat_id: chat,
      disable_web_page_preview: true,
      ...quiet,
      ...(i === parts.length - 1 && keyboard !== undefined ? { reply_markup: keyboard } : {}),
    }
    try {
      last = (await message({ ...base, text, parse_mode: 'HTML' })).message_id
    } catch (err) {
      if (!refusedHtml(err)) throw err
      last = (await message({ ...base, text: plain(text) })).message_id
    }
    opts.onSent?.(last)
  }
  return last
}

/** One photo of an album, with its caption as plain text. */
export interface AlbumPhoto {
  photo: CommandPhoto
  caption?: string | undefined
}

/** Telegram's smallest and largest album. */
export const ALBUM_PHOTOS = { min: 2, max: 10 } as const

/**
 * Sends photos as one album (#1035), in order, each with its plain-text caption. Tried as
 * send.ts says, as one photo is; it lands whole or not at all, and throws the last try's error.
 */
export async function sendPhotoAlbum(
  client: TelegramClient,
  chat: number,
  photos: readonly AlbumPhoto[],
  opts: SendOptions = {},
): Promise<number[]> {
  if (photos.length < ALBUM_PHOTOS.min || photos.length > ALBUM_PHOTOS.max) {
    throw new Error('an album has 2 to 10 photos')
  }
  for (const { photo } of photos) {
    if (!(ALERT_PHOTO_TYPES as readonly string[]).includes(photo.mediaType)) {
      throw new Error('an album photo must be a JPEG or PNG')
    }
    if (photo.data.length > MAX_ALERT_PHOTO_BYTES) {
      throw new Error('an album photo must be at most 10 MB')
    }
  }
  const body = {
    chat_id: chat,
    photos: photos.map((p) => ({ photo: p.photo, caption: head(p.caption ?? '', CAPTION_CHARS) })),
    ...(opts.silent === true ? { disable_notification: true } : {}),
  }
  const sent = await trySend('photo', (signal) => client.sendMediaGroup(body, signal), opts)
  return sent.map((m) => m.message_id)
}

/** How a send ended: whole, surely not at all, or maybe (in part, or with no clear answer). */
export type Landed = 'yes' | 'no' | 'maybe'

/** Whether a reply goes as one message, so a failure that can't have landed left nothing. */
const oneSend = (reply: Reply): boolean =>
  reply.photo === undefined
    ? split(reply.text).length === 1
    : plain(reply.text).length <= CAPTION_CHARS

/** Sends a reply and never throws, as deliverReply does; true when it went out whole. */
export async function deliver(
  client: TelegramClient,
  chat: number,
  reply: Reply,
  log: Logger,
  opts: SendOptions = {},
): Promise<boolean> {
  return (await deliverReply(client, chat, reply, log, opts)) === 'yes'
}

/**
 * Sends a reply and never throws. One that still can't be sent is logged by its kind and size,
 * never its words. Returns whether it reached the chat.
 */
export async function deliverReply(
  client: TelegramClient,
  chat: number,
  reply: Reply,
  log: Logger,
  opts: SendOptions = {},
): Promise<Landed> {
  try {
    await sendReply(client, chat, reply, opts)
    return 'yes'
  } catch (err) {
    log.warn(
      {
        kind: reply.photo === undefined ? 'text' : 'photo',
        chars: reply.text.length,
        parts: split(reply.text).length,
        buttons: reply.buttons?.flat().length ?? 0,
        ...(reply.photo === undefined ? {} : { photoBytes: reply.photo.data.length }),
        ...sendFailure(err),
      },
      'a Telegram reply could not be sent',
    )
    return !mayHaveLanded(err) && oneSend(reply) ? 'no' : 'maybe'
  }
}
