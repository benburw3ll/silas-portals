// The narrow slice of the Telegram Bot API core uses (ADR-0011), so tests and dev runs can swap in
// a fake and never reach Telegram. Updates come from outside, so they are checked with zod. The
// bot token is part of every URL, so URLs are never logged
// and the token is added to the scrubber.
import { z } from 'zod'
import { timedOut } from '../abort.ts'
import type { Scrubber } from '../secrets/scrubber.ts'
import { FileTooBig, readCapped } from './download.ts'
import type { SecretStore } from '../secrets/store.ts'

export const TELEGRAM_KEY_SECRETS = {
  live: 'telegram.bot-token',
  dev: 'telegram.dev-bot-token',
} as const

// Telegram adds fields and kinds over time, so parsing is lenient (#196): only an update's id and a
// message's id and chat must fit. Any other field that doesn't is read as missing, and a kind
// core doesn't know is still a message it answers.
const Chat = z.object({ id: z.number(), type: z.string().catch('') })
const From = z.object({ username: z.string().optional(), first_name: z.string().optional() })
const opt = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined)
/** A field whose content core doesn't read: only whether it is there. */
const present = opt(z.unknown())
/** A field core keeps only as `true`: whether it is there, its content dropped as it is read. */
const flag = opt(z.unknown().transform(() => true as const))

/**
 * The earlier message a reply quotes: its words are read, and its id says whether it is one of
 * Silas's own answers (#306).
 */
const Quoted = z.object({
  message_id: opt(z.number()),
  text: opt(z.string()),
  caption: opt(z.string()),
})

/** One size Telegram offers a photo in (#211); `file_size` may be missing. */
export const TgPhotoSize = z.object({
  file_id: z.string(),
  width: z.number(),
  height: z.number(),
  file_size: opt(z.number()),
})
export type TgPhotoSize = z.output<typeof TgPhotoSize>

/** A voice note (#212): its file, its length in seconds and, maybe, its type and size. */
export const TgVoice = z.object({
  file_id: z.string(),
  duration: opt(z.number()),
  mime_type: opt(z.string()),
  file_size: opt(z.number()),
})
export type TgVoice = z.output<typeof TgVoice>

/**
 * A video, video note, audio file or document (ADR-0078): what core reads to fetch it for the
 * portal that keeps files. Its name and type are the sender's app's word, never trusted.
 */
export const TgAttachment = z.object({
  file_id: z.string(),
  file_size: opt(z.number()),
  file_name: opt(z.string()),
  mime_type: opt(z.string()),
  width: opt(z.number()),
  height: opt(z.number()),
  /** A video note is square: its side is its `length`. */
  length: opt(z.number()),
  duration: opt(z.number()),
})
export type TgAttachment = z.output<typeof TgAttachment>

/**
 * A shared location. No portal reads one (places left Presence in ADR-0087, and Presence itself
 * is gone, ADR-0093): its fields go nowhere, never to a log, the journal or chat memory.
 */
export const TgLocation = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  /** How far off it may be, in metres. */
  horizontal_accuracy: opt(z.number().min(0)),
  /** Set on a live share, in seconds. */
  live_period: opt(z.number()),
})
export type TgLocation = z.output<typeof TgLocation>

export const TgMessage = z.object({
  message_id: z.number(),
  chat: Chat,
  from: opt(From),
  /** Unix seconds when it was sent. */
  date: opt(z.number()),
  /** Unix seconds of the last edit, on an edited message. */
  edit_date: opt(z.number()),
  text: opt(z.string()),
  /** A photo's, a document's or another file's words; core reads it as the message's text. */
  caption: opt(z.string()),
  /** The message this one replies to. */
  reply_to_message: opt(Quoted),
  /**
   * Present when the message is a photo, in every size Telegram offers it; its text is then the
   * caption. A size that doesn't fit is null, so one odd size can't hide the photo.
   */
  photo: opt(z.array(TgPhotoSize.nullable().catch(null))),
  /** Set on each photo of an album; they share it. */
  media_group_id: opt(z.string()),
  // Kinds Silas can't read yet (kinds.ts names them); only their presence is kept in mind.
  animation: present,
  /** An audio file, kept as a file when a portal keeps files (ADR-0078); null when it doesn't read as one. */
  audio: opt(TgAttachment.nullable().catch(null)),
  contact: present,
  dice: present,
  /** A file, kept when a portal keeps files (ADR-0078); null when it doesn't read as one. */
  document: opt(TgAttachment.nullable().catch(null)),
  /** A location (#509); null when it doesn't read as one, so it is still known to be there. */
  location: opt(TgLocation.nullable().catch(null)),
  poll: present,
  sticker: present,
  /** A venue: a place someone picked, not where the owner is; its fields are never kept. */
  venue: flag,
  /**
   * A forwarded message: someone else's, so never the owner's own location (ADR-0036) or words
   * (#306). `forward_origin` is there for every kind of sender, a hidden one too; the others are
   * the fields older versions of the Bot API sent. Any one of them means forwarded (kinds.ts).
   */
  forward_origin: flag,
  forward_date: flag,
  forward_from: flag,
  forward_from_chat: flag,
  forward_from_message_id: flag,
  forward_sender_name: flag,
  forward_signature: flag,
  is_automatic_forward: flag,
  /** Sent through an inline bot: a result someone picked, not the owner's own location. */
  via_bot: flag,
  /** A video, kept when a portal keeps files (ADR-0078); null when it doesn't read as one. */
  video: opt(TgAttachment.nullable().catch(null)),
  video_note: opt(TgAttachment.nullable().catch(null)),
  /** A voice note (#212); null when it doesn't read as one, so it is still known to be there. */
  voice: opt(TgVoice.nullable().catch(null)),
})
export type TgMessage = z.output<typeof TgMessage>

export const TgUpdate = z.object({
  update_id: z.number(),
  message: opt(TgMessage),
  /** A message the owner edited after sending it (#196). */
  edited_message: opt(TgMessage),
  callback_query: opt(
    z.object({
      id: z.string(),
      data: opt(z.string()),
      message: opt(TgMessage),
    }),
  ),
})
export type TgUpdate = z.output<typeof TgUpdate>

/**
 * getUpdates' result as updates. One that doesn't fit at all is kept as its bare id, so the poller
 * still moves its offset past it and Telegram doesn't send it again at once.
 */
export function parseUpdates(result: unknown): TgUpdate[] {
  return (Array.isArray(result) ? result : []).flatMap((u) => {
    const update = TgUpdate.safeParse(u)
    if (update.success) return [update.data]
    const bare = z.object({ update_id: z.number() }).safeParse(u)
    return bare.success ? [{ update_id: bare.data.update_id }] : []
  })
}

export interface Button {
  text: string
  /** At most 64 bytes, as Telegram allows. */
  callback_data: string
}

export interface SendMessage {
  chat_id: number
  text: string
  parse_mode?: 'HTML'
  reply_markup?: { inline_keyboard: Button[][] }
  disable_web_page_preview?: boolean
  /** Delivered without a sound (#194): news the owner needn't hear at once. */
  disable_notification?: boolean
}

export interface SendPhoto {
  chat_id: number
  photo: { mediaType: 'image/jpeg' | 'image/png'; data: Uint8Array }
  /** At most 1,024 characters. */
  caption: string
  parse_mode?: 'HTML'
  reply_markup?: { inline_keyboard: Button[][] }
  disable_notification?: boolean
}

/** Two to ten photos shown as one album, in this order (`sendMediaGroup`, #1035). */
export interface SendMediaGroup {
  chat_id: number
  /** Each with its own caption, plain text of at most 1,024 characters; an album has no buttons. */
  photos: { photo: SendPhoto['photo']; caption: string }[]
  disable_notification?: boolean
}

/**
 * A preview of a message still being written (#210): Telegram shows it in a private chat for
 * about 30 seconds and drops it once the bot sends a message. It is never kept.
 */
export interface MessageDraft {
  chat_id: number
  /** Not zero. A draft with the same id replaces the one before it, animated. */
  draft_id: number
  /** At most 4,096 characters once parsed. */
  text: string
  parse_mode?: 'HTML'
}

/** New text for a message the bot sent; without reply_markup, its buttons go. */
export interface EditMessage {
  chat_id: number
  message_id: number
  text: string
  parse_mode?: 'HTML'
  /** New buttons (/rules' list after a switch, #290); without it, the buttons go. */
  reply_markup?: { inline_keyboard: Button[][] }
}

/** Telegram answered `ok: false` (or not at all as JSON); `code` is its error_code, such as 409. */
export class TelegramError extends Error {
  override name = 'TelegramError'
  readonly code: number
  /** Seconds Telegram asks to wait before the next call (`parameters.retry_after`, with a 429). */
  readonly retryAfter: number | null

  constructor(method: string, code: number, description: string, retryAfter: number | null = null) {
    super(`${method}: ${description}`)
    this.code = code
    this.retryAfter = retryAfter
  }
}

/**
 * A call that got no answer from Telegram (#194). `mayHaveLanded` is false only when core never
 * reached Telegram (no connection, no name lookup), so the call surely did nothing; after a time
 * limit or a connection lost mid-way, it may have gone through.
 */
export class TelegramUnreachable extends Error {
  override name = 'TelegramUnreachable'
  readonly mayHaveLanded: boolean

  constructor(method: string, mayHaveLanded: boolean, cause: unknown) {
    super(`${method}: ${mayHaveLanded ? 'no answer from Telegram' : 'Telegram not reached'}`, {
      cause,
    })
    this.mayHaveLanded = mayHaveLanded
  }
}

/** Connection errors that show no connection was made, so nothing reached Telegram. */
const NOT_CONNECTED: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
])

const codeOf = (e: unknown): string | undefined =>
  typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string'
    ? e.code
    : undefined

/** True when fetch failed before a connection was made: its cause says so, or every address's. */
export function neverConnected(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined
  const own = codeOf(cause)
  if (own !== undefined) return NOT_CONNECTED.has(own)
  const each = cause instanceof AggregateError ? cause.errors.map(codeOf) : []
  return each.length > 0 && each.every((c) => c !== undefined && NOT_CONNECTED.has(c))
}

/** The longest wait core accepts from Telegram's `retry_after`, so a wild value can't park it. */
export const MAX_RETRY_AFTER_MS = 60 * 60_000

/** A call's time limit when its caller gives none. */
export const CALL_TIMEOUT_MS = 30_000

/** No bot token is stored for the key core is set to use. */
export class TelegramNotConfigured extends Error {
  override name = 'TelegramNotConfigured'
}

export interface TelegramClient {
  /** Long-polls for updates after `offset`; resolves with an empty list when the poll times out. */
  getUpdates(offset: number, timeoutSec: number, signal: AbortSignal): Promise<TgUpdate[]>
  /** `signal` ends the call: send.ts gives each try its time limit. */
  sendMessage(body: SendMessage, signal?: AbortSignal): Promise<{ message_id: number }>
  sendChatAction(chatId: number, action: 'typing'): Promise<void>
  answerCallbackQuery(id: string): Promise<void>
  sendPhoto(body: SendPhoto, signal?: AbortSignal): Promise<{ message_id: number }>
  /** Sends an album: one message per photo, all or none. */
  sendMediaGroup(body: SendMediaGroup, signal?: AbortSignal): Promise<{ message_id: number }[]>
  /** Shows a draft of a message being written (Bot API 9.3, every bot since 9.5). */
  sendMessageDraft(body: MessageDraft, signal?: AbortSignal): Promise<void>
  /** Replaces a text message's text, or a photo's caption with `caption`. */
  editMessage(body: EditMessage, caption: boolean): Promise<void>
  /** The bot's profile (`cli telegram profile`): its name, descriptions and command menu. */
  setMyName(name: string): Promise<void>
  setMyDescription(description: string): Promise<void>
  setMyShortDescription(shortDescription: string): Promise<void>
  setMyCommands(commands: BotCommand[]): Promise<void>
  /** Checks the token (`cli doctor` with no core running): the bot's username, nothing more. */
  getMe(signal: AbortSignal): Promise<{ username: string | null }>
  /** A file the owner sent (#211): its size, if Telegram says, and the path to download it by. */
  getFile(fileId: string, signal: AbortSignal): Promise<TgFile>
  /**
   * Downloads a file by getFile's path, held in memory. Throws FileTooBig (download.ts) once it is
   * over `maxBytes`, by its length or as read. Its errors never carry the URL: it holds the token.
   */
  downloadFile(filePath: string, maxBytes: number, signal: AbortSignal): Promise<Uint8Array>
}

/** getFile's answer: no path when Telegram won't hand the file to bots (over 20 MB). */
export interface TgFile {
  fileSize: number | null
  filePath: string | null
}

/** How long a file's download may take. */
export const DOWNLOAD_TIMEOUT_MS = 60_000

/** One entry of the bot's command menu: a name without the slash, and what it does. */
export interface BotCommand {
  command: string
  description: string
}

const API = 'https://api.telegram.org'

/** The real Bot API, with the token read from the secret store on each call. */
export function telegramClient(
  secrets: SecretStore,
  keyName: string,
  scrubber: Scrubber,
): TelegramClient {
  const tokenOf = async (): Promise<string> => {
    const token = await secrets.get(keyName)
    if (token === null) throw new TelegramNotConfigured(`No "${keyName}" bot token is stored.`)
    scrubber.add(token)
    return token
  }
  const call = async (method: string, body: unknown, signal?: AbortSignal): Promise<unknown> => {
    const token = await tokenOf()
    const limit = signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS)
    let res: Response
    try {
      res = await fetch(`${API}/bot${token}/${method}`, {
        method: 'POST',
        // A form (a photo) sets its own multipart content type.
        ...(body instanceof FormData
          ? { body }
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        signal: limit,
      })
    } catch (err) {
      // An abort that isn't a time limit (core stopping) goes on as it is.
      if (limit.aborted && !timedOut(limit)) throw err
      throw new TelegramUnreachable(method, !neverConnected(err), err)
    }
    const parsed = Reply.safeParse(await res.json().catch(() => null))
    if (!parsed.success) {
      // Not Telegram's JSON (a gateway's error page, say): only the header can ask for a wait.
      const header = Number(res.headers.get('retry-after') ?? '')
      const wait = Number.isFinite(header) && header > 0 ? header : null
      throw new TelegramError(method, res.status, `HTTP ${String(res.status)}`, wait)
    }
    const reply = parsed.data
    if (!reply.ok) {
      throw new TelegramError(
        method,
        reply.error_code ?? res.status,
        reply.description ?? 'failed',
        reply.parameters?.retry_after ?? null,
      )
    }
    return reply.result
  }
  return {
    async getUpdates(offset, timeoutSec, signal) {
      const result = await call(
        'getUpdates',
        {
          offset,
          timeout: timeoutSec,
          allowed_updates: ['message', 'edited_message', 'callback_query'],
        },
        // Telegram holds the request up to timeoutSec; allow a little more before giving up.
        AbortSignal.any([signal, AbortSignal.timeout((timeoutSec + 15) * 1000)]),
      )
      return parseUpdates(result)
    },
    async sendMessage(body, signal) {
      const sent = z
        .object({ message_id: z.number() })
        .safeParse(await call('sendMessage', body, signal))
      return { message_id: sent.success ? sent.data.message_id : 0 }
    },
    async sendChatAction(chatId, action) {
      await call('sendChatAction', { chat_id: chatId, action })
    },
    async answerCallbackQuery(id) {
      await call('answerCallbackQuery', { callback_query_id: id })
    },
    async sendPhoto(body, signal) {
      const form = new FormData()
      form.append('chat_id', String(body.chat_id))
      form.append('caption', body.caption)
      if (body.parse_mode !== undefined) form.append('parse_mode', body.parse_mode)
      if (body.disable_notification === true) form.append('disable_notification', 'true')
      if (body.reply_markup !== undefined) {
        form.append('reply_markup', JSON.stringify(body.reply_markup))
      }
      const name = body.photo.mediaType === 'image/png' ? 'photo.png' : 'photo.jpg'
      // A copy on its own ArrayBuffer, as Blob wants.
      const bytes = new Uint8Array(body.photo.data)
      form.append('photo', new Blob([bytes], { type: body.photo.mediaType }), name)
      const sent = z
        .object({ message_id: z.number() })
        .safeParse(await call('sendPhoto', form, signal))
      return { message_id: sent.success ? sent.data.message_id : 0 }
    },
    async sendMediaGroup(body, signal) {
      const form = new FormData()
      form.append('chat_id', String(body.chat_id))
      if (body.disable_notification === true) form.append('disable_notification', 'true')
      // Each photo is a part of the form, named in `media` by its place.
      const media = body.photos.map((p, i) => ({
        type: 'photo',
        media: `attach://photo${String(i)}`,
        ...(p.caption === '' ? {} : { caption: p.caption }),
      }))
      form.append('media', JSON.stringify(media))
      for (const [i, p] of body.photos.entries()) {
        const name = p.photo.mediaType === 'image/png' ? 'photo.png' : 'photo.jpg'
        const bytes = new Uint8Array(p.photo.data)
        form.append(`photo${String(i)}`, new Blob([bytes], { type: p.photo.mediaType }), name)
      }
      const sent = z
        .array(z.object({ message_id: z.number() }))
        .safeParse(await call('sendMediaGroup', form, signal))
      return sent.success ? sent.data.map((m) => ({ message_id: m.message_id })) : []
    },
    async sendMessageDraft(body, signal) {
      await call('sendMessageDraft', body, signal)
    },
    async editMessage(body, caption) {
      const { text, ...rest } = body
      await call(
        caption ? 'editMessageCaption' : 'editMessageText',
        caption ? { ...rest, caption: text } : body,
      )
    },
    async setMyName(name) {
      await call('setMyName', { name })
    },
    async setMyDescription(description) {
      await call('setMyDescription', { description })
    },
    async setMyShortDescription(shortDescription) {
      await call('setMyShortDescription', { short_description: shortDescription })
    },
    async setMyCommands(commands) {
      await call('setMyCommands', { commands })
    },
    async getMe(signal) {
      const me = z.object({ username: z.string() }).safeParse(await call('getMe', {}, signal))
      return { username: me.success ? me.data.username : null }
    },
    async getFile(fileId, signal) {
      const limit = AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)])
      const file = z
        .object({ file_size: opt(z.number()), file_path: opt(z.string()) })
        .safeParse(await call('getFile', { file_id: fileId }, limit))
      return {
        fileSize: file.success ? (file.data.file_size ?? null) : null,
        filePath: file.success ? (file.data.file_path ?? null) : null,
      }
    },
    async downloadFile(filePath, maxBytes, signal) {
      const token = await tokenOf()
      const limit = AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)])
      // The URL holds the token: nothing below may carry it, or the error fetch threw (whose
      // cause could name it), into an error, a log or the conversation.
      let res: Response
      try {
        res = await fetch(`${API}/file/bot${token}/${encodeURI(filePath)}`, { signal: limit })
      } catch (err) {
        if (signal.aborted) throw signal.reason
        const code = codeOf(err instanceof Error ? err.cause : undefined)
        throw new TelegramUnreachable(
          'downloadFile',
          true,
          code === undefined ? undefined : { code },
        )
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined)
        throw new TelegramError('downloadFile', res.status, `HTTP ${String(res.status)}`)
      }
      const length = Number(res.headers.get('content-length') ?? '')
      if (Number.isFinite(length) && length > maxBytes) {
        await res.body?.cancel().catch(() => undefined)
        throw new FileTooBig(maxBytes)
      }
      try {
        return await readCapped(res.body, maxBytes)
      } catch (err) {
        if (err instanceof FileTooBig) throw err
        if (signal.aborted) throw signal.reason
        throw new TelegramUnreachable('downloadFile', true, undefined)
      }
    },
  }
}

const Reply = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error_code: z.number().optional(),
  description: z.string().optional(),
  // With a 429: how long to wait. Anything unexpected here is dropped, not an error of its own.
  parameters: z
    .object({ retry_after: z.number().positive().optional().catch(undefined) })
    .optional()
    .catch(undefined),
})
