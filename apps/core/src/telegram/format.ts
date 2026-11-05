// Telegram messages, as v0.1's bot sends them: the assistant's light Markdown turned into
// Telegram's HTML, long texts split under Telegram's 4,096-character limit with the buttons on
// the last part, a photo with the text as its caption, and a resend as plain text when Telegram
// can't parse the HTML.
import { ALERT_PHOTO_TYPES, MAX_ALERT_PHOTO_BYTES, type CommandPhoto } from '@widgetbutler/sdk'
import type { Button, TelegramClient } from './client.ts'
import { TelegramError } from './client.ts'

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
}

export const esc = (s: string): string =>
  s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c)

/** The assistant's Markdown as Telegram HTML: bullets, **bold** and `code`, as v0.1 does it. */
export const md2html = (s: string): string =>
  esc(s)
    .replace(/^\s*[-*] /gm, '• ')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')

/** Telegram HTML as plain text, for the resend when the HTML is refused. */
export const plain = (html: string): string =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

/** Splits on line breaks into parts of at most PART_CHARS, cutting longer lines. */
export function split(text: string): string[] {
  const lines = (text === '' ? '…' : text)
    .split('\n')
    .flatMap((line) => line.match(new RegExp(`[\\s\\S]{1,${String(PART_CHARS)}}`, 'g')) ?? [''])
  const parts = ['']
  for (const line of lines) {
    const i = parts.length - 1
    const last = parts[i] ?? ''
    if (last !== '' && last.length + 1 + line.length > PART_CHARS) parts.push(line)
    else parts[i] = last === '' ? line : `${last}\n${line}`
  }
  return parts.map((p) => (p === '' ? '…' : p))
}

/**
 * Sends a reply to a chat, in parts, with its buttons on the last one. A photo goes first: with
 * the text as its caption and the buttons under it when the text fits Telegram's caption, else
 * on its own, followed by the text.
 */
export async function sendReply(client: TelegramClient, chat: number, reply: Reply): Promise<void> {
  const keyboard =
    reply.buttons === undefined || reply.buttons.length === 0
      ? undefined
      : { inline_keyboard: reply.buttons }
  if (reply.photo !== undefined) {
    if (!(ALERT_PHOTO_TYPES as readonly string[]).includes(reply.photo.mediaType)) {
      throw new Error('a reply photo must be a JPEG or PNG')
    }
    if (reply.photo.data.length > MAX_ALERT_PHOTO_BYTES) {
      throw new Error('a reply photo must be at most 10 MB')
    }
    const base = { chat_id: chat, photo: reply.photo }
    if (plain(reply.text).length > CAPTION_CHARS) {
      await client.sendPhoto({ ...base, caption: '' })
    } else {
      const captioned = { ...base, ...(keyboard === undefined ? {} : { reply_markup: keyboard }) }
      try {
        await client.sendPhoto({ ...captioned, caption: reply.text, parse_mode: 'HTML' })
      } catch (err) {
        if (!(err instanceof TelegramError && /parse entities/i.test(err.message))) throw err
        await client.sendPhoto({ ...captioned, caption: plain(reply.text) })
      }
      return
    }
  }
  const parts = split(reply.text)
  for (const [i, text] of parts.entries()) {
    const base = {
      chat_id: chat,
      disable_web_page_preview: true,
      ...(i === parts.length - 1 && keyboard !== undefined ? { reply_markup: keyboard } : {}),
    }
    try {
      await client.sendMessage({ ...base, text, parse_mode: 'HTML' })
    } catch (err) {
      if (!(err instanceof TelegramError && /parse entities/i.test(err.message))) throw err
      await client.sendMessage({ ...base, text: plain(text) })
    }
  }
}
