// A stand-in for the Telegram Bot API, used by tests and by dev runs
// (SILAS_TELEGRAM_CLIENT=fake), so neither ever reaches Telegram. Tests push updates in
// and read every call back out; a poll waits until an update arrives or it is aborted.
import type {
  BotCommand,
  EditMessage,
  MessageDraft,
  SendMediaGroup,
  SendMessage,
  SendPhoto,
  TelegramClient,
  TgFile,
  TgUpdate,
} from './client.ts'
import { TelegramError } from './client.ts'
import { readCapped } from './download.ts'

/** A file the fake holds for getFile and downloadFile (#211). */
export interface FakeFile {
  data: Uint8Array
  /** What getFile says its size is: its real length when not given, or nothing with null. */
  reportedSize?: number | null
}

export type FakeCall =
  | { method: 'getUpdates'; offset: number }
  | { method: 'sendMessage'; body: SendMessage }
  | { method: 'sendChatAction'; chatId: number }
  | { method: 'answerCallbackQuery'; id: string }
  | { method: 'sendPhoto'; body: SendPhoto }
  | { method: 'sendMediaGroup'; body: SendMediaGroup }
  | { method: 'sendMessageDraft'; body: MessageDraft }
  | { method: 'editMessage'; body: EditMessage; caption: boolean }
  | { method: 'setMyName'; name: string }
  | { method: 'setMyDescription'; description: string }
  | { method: 'setMyShortDescription'; shortDescription: string }
  | { method: 'setMyCommands'; commands: BotCommand[] }
  | { method: 'getMe' }
  | { method: 'getFile'; fileId: string }
  | { method: 'downloadFile'; filePath: string; maxBytes: number }

export class FakeTelegramClient implements TelegramClient {
  /** Every call made, in order. */
  readonly calls: FakeCall[] = []
  /** Files by id, as the owner sent them (#211). */
  readonly files = new Map<string, FakeFile>()
  /**
   * Errors the next calls of a method fail with, one each, before working again. A call rejects
   * with it, as the real client's async calls do, never throws at once.
   */
  readonly failures = new Map<FakeCall['method'], TelegramError[]>()
  /**
   * An outage that lasts: asked on every call, before `failures`, and the call fails with what it
   * returns. A test sets it to fail a method until its own clock says the outage is over.
   */
  outage: ((method: FakeCall['method']) => Error | undefined) | null = null
  /** Refuse HTML messages, as Telegram does when the markup doesn't parse. */
  rejectHtml = false
  #queue: TgUpdate[] = []
  #wake: (() => void) | null = null
  #nextMessageId = 1

  /** Queues an update for the next poll. */
  push(update: TgUpdate): void {
    this.#queue.push(update)
    this.#wake?.()
  }

  /**
   * Makes the next `times` calls of `method` fail with Telegram's `code`, and with its
   * `retry_after` in seconds when one is given (a 429).
   */
  fail(
    method: FakeCall['method'],
    code: number,
    description: string,
    times = 1,
    retryAfter: number | null = null,
  ): void {
    const list = this.failures.get(method) ?? []
    for (let i = 0; i < times; i++) {
      list.push(new TelegramError(method, code, description, retryAfter))
    }
    this.failures.set(method, list)
  }

  /** The messages sent, in order: every try, including those that failed. */
  get sent(): SendMessage[] {
    return this.calls.flatMap((c) => (c.method === 'sendMessage' ? [c.body] : []))
  }

  /** The messages that went through, in order: what the chat shows. */
  readonly delivered: SendMessage[] = []

  /** The error a call of `method` fails with now, if any. */
  #failure(method: FakeCall['method']): Error | undefined {
    return this.outage?.(method) ?? this.failures.get(method)?.shift()
  }

  async getUpdates(offset: number, timeoutSec: number, signal: AbortSignal): Promise<TgUpdate[]> {
    this.calls.push({ method: 'getUpdates', offset })
    const failed = this.#failure('getUpdates')
    if (failed !== undefined) throw failed
    signal.throwIfAborted()
    // A poll with no timeout takes only what is waiting, as Telegram's does.
    while (timeoutSec > 0 && !this.#queue.some((u) => u.update_id >= offset)) {
      await new Promise<void>((resolve, reject) => {
        this.#wake = resolve
        signal.addEventListener(
          'abort',
          () => {
            reject(signal.reason as Error)
          },
          { once: true },
        )
      })
      this.#wake = null
    }
    const ready = this.#queue.filter((u) => u.update_id >= offset)
    this.#queue = []
    return ready
  }

  sendMessage(body: SendMessage): Promise<{ message_id: number }> {
    this.calls.push({ method: 'sendMessage', body })
    const failed = this.#failure('sendMessage')
    if (failed !== undefined) return Promise.reject(failed)
    if (this.rejectHtml && body.parse_mode === 'HTML') {
      return Promise.reject(
        new TelegramError('sendMessage', 400, "Bad Request: can't parse entities: unclosed tag"),
      )
    }
    this.delivered.push(body)
    return Promise.resolve({ message_id: this.#nextMessageId++ })
  }

  sendChatAction(chatId: number): Promise<void> {
    this.calls.push({ method: 'sendChatAction', chatId })
    return Promise.resolve()
  }

  answerCallbackQuery(id: string): Promise<void> {
    this.calls.push({ method: 'answerCallbackQuery', id })
    return Promise.resolve()
  }

  sendPhoto(body: SendPhoto): Promise<{ message_id: number }> {
    this.calls.push({ method: 'sendPhoto', body })
    const failed = this.#failure('sendPhoto')
    if (failed !== undefined) return Promise.reject(failed)
    return Promise.resolve({ message_id: this.#nextMessageId++ })
  }

  /** An album: one message per photo, as Telegram answers it. */
  sendMediaGroup(body: SendMediaGroup): Promise<{ message_id: number }[]> {
    this.calls.push({ method: 'sendMediaGroup', body })
    const failed = this.#failure('sendMediaGroup')
    if (failed !== undefined) return Promise.reject(failed)
    return Promise.resolve(body.photos.map(() => ({ message_id: this.#nextMessageId++ })))
  }

  sendMessageDraft(body: MessageDraft): Promise<void> {
    this.calls.push({ method: 'sendMessageDraft', body })
    const failed = this.#failure('sendMessageDraft')
    if (failed !== undefined) return Promise.reject(failed)
    if (this.rejectHtml && body.parse_mode === 'HTML') {
      return Promise.reject(
        new TelegramError('sendMessageDraft', 400, "Bad Request: can't parse entities"),
      )
    }
    return Promise.resolve()
  }

  /** The drafts tried, in order, including those that failed (#210). */
  get drafts(): MessageDraft[] {
    return this.calls.flatMap((c) => (c.method === 'sendMessageDraft' ? [c.body] : []))
  }

  editMessage(body: EditMessage, caption: boolean): Promise<void> {
    this.calls.push({ method: 'editMessage', body, caption })
    const failed = this.#failure('editMessage')
    if (failed !== undefined) return Promise.reject(failed)
    return Promise.resolve()
  }

  setMyName(name: string): Promise<void> {
    this.calls.push({ method: 'setMyName', name })
    const failed = this.#failure('setMyName')
    if (failed !== undefined) return Promise.reject(failed)
    return Promise.resolve()
  }

  setMyDescription(description: string): Promise<void> {
    this.calls.push({ method: 'setMyDescription', description })
    const failed = this.#failure('setMyDescription')
    if (failed !== undefined) return Promise.reject(failed)
    return Promise.resolve()
  }

  setMyShortDescription(shortDescription: string): Promise<void> {
    this.calls.push({ method: 'setMyShortDescription', shortDescription })
    const failed = this.#failure('setMyShortDescription')
    if (failed !== undefined) return Promise.reject(failed)
    return Promise.resolve()
  }

  setMyCommands(commands: BotCommand[]): Promise<void> {
    this.calls.push({ method: 'setMyCommands', commands })
    const failed = this.#failure('setMyCommands')
    if (failed !== undefined) return Promise.reject(failed)
    return Promise.resolve()
  }

  getMe(signal: AbortSignal): Promise<{ username: string | null }> {
    this.calls.push({ method: 'getMe' })
    const failed = this.#failure('getMe')
    if (failed !== undefined) return Promise.reject(failed)
    signal.throwIfAborted()
    return Promise.resolve({ username: 'fake_test_bot' })
  }

  getFile(fileId: string, signal: AbortSignal): Promise<TgFile> {
    this.calls.push({ method: 'getFile', fileId })
    const failed = this.#failure('getFile')
    if (failed !== undefined) return Promise.reject(failed)
    signal.throwIfAborted()
    const file = this.files.get(fileId)
    if (file === undefined) {
      return Promise.reject(new TelegramError('getFile', 400, 'Bad Request: invalid file_id'))
    }
    const size = file.reportedSize === undefined ? file.data.length : file.reportedSize
    return Promise.resolve({ fileSize: size, filePath: `files/${fileId}` })
  }

  /** Streams the file in small chunks, so the cap is enforced while reading, as for real. */
  async downloadFile(filePath: string, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
    this.calls.push({ method: 'downloadFile', filePath, maxBytes })
    const failed = this.#failure('downloadFile')
    if (failed !== undefined) throw failed
    signal.throwIfAborted()
    const id = /^files\/(.+)$/.exec(filePath)?.[1] ?? ''
    const file = this.files.get(id)
    if (file === undefined) throw new TelegramError('downloadFile', 404, 'HTTP 404')
    const { data } = file
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < data.length; at += 1024) controller.enqueue(data.slice(at, at + 1024))
        controller.close()
      },
    })
    return await readCapped(body, maxBytes)
  }
}
