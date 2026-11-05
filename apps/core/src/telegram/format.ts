// Telegram messages, as v0.1's bot sends them: the assistant's light Markdown turned into
// Telegram's HTML, long texts split under Telegram's 4,096-character limit with the buttons on
// the last part, and a resend as plain text when Telegram can't parse the HTML.
import type { Button, TelegramClient } from './client.ts'
import { TelegramError } from './client.ts'

/** Below Telegram's 4,096, as in v0.1, so escaping can't push a part over. */
export const PART_CHARS = 3900

/** Button data core owns starts with this; anything else is v0.1's. */
export const CORE_CALLBACK = 'wb:'

/** Button data of core's alerts (ADR-0015): "wa:<alert row>:<button>". */
export const ALERT_CALLBACK = 'wa:'

/** A reply: HTML text, and buttons under it. */
export interface Reply {
  text: string
  buttons?: Button[][]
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

/** Sends a reply to a chat, in parts, with its buttons on the last one. */
export async function sendReply(client: TelegramClient, chat: number, reply: Reply): Promise<void> {
  const parts = split(reply.text)
  const keyboard =
    reply.buttons === undefined || reply.buttons.length === 0
      ? undefined
      : { inline_keyboard: reply.buttons }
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
