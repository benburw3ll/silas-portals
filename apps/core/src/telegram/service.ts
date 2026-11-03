// Core's Telegram bot (ADR-0011): the one getUpdates poller for its token, once it is switched on.
// Updates are handled one at a time in arrival order, off the polling loop, so a slow answer never
// stalls the next poll. Only one chat is answered. A 409 means another poller holds the token
// (v0.1, until its cutover): core backs off, then stops in a "conflict" state rather than fight it.
import type { Logger } from '../log.ts'
import {
  TelegramError,
  TelegramNotConfigured,
  type TelegramClient,
  type TgUpdate,
} from './client.ts'
import type { TelegramDispatch } from './dispatch.ts'
import { sendReply } from './format.ts'
import type { TelegramMode, TelegramStore } from './store.ts'

/** Long-poll length, as v0.1 uses. */
export const POLL_TIMEOUT_SEC = 50
/** Waits after 409 conflicts before core gives up the poll: 5, 10, 20 and 40 seconds. */
export const CONFLICT_BACKOFF_MS = [5_000, 10_000, 20_000, 40_000] as const
/** Wait after any other failed poll, as v0.1 does. */
export const ERROR_BACKOFF_MS = 5_000

export const TELEGRAM_STATES = [
  'off',
  'starting',
  'polling',
  'blocked',
  'no-token',
  'conflict',
  'error',
  'stopped',
] as const
export type TelegramRunState = (typeof TELEGRAM_STATES)[number]

export interface TelegramStatus {
  state: TelegramRunState
  /** Why core isn't polling, when it isn't. */
  reason: string | null
  lastUpdateAt: string | null
  lastErrorCode: number | null
}

/** What GET /v1/telegram shows. Never the token or the chat's id. */
export interface TelegramView extends TelegramStatus {
  mode: TelegramMode
  chatSet: boolean
  bot: TelegramBot
}

/** Which bot core uses (live or dev), and whether through the real API or the fake. */
export interface TelegramBot {
  key: 'live' | 'dev'
  client: 'telegram' | 'fake'
}

export interface TelegramServiceDeps {
  bot: TelegramBot
  client: TelegramClient
  store: TelegramStore
  dispatch: TelegramDispatch
  log: Logger
  /**
   * Checked before the first poll: a reason core must not poll (v0.1 still polls the same bot),
   * or null when it may.
   */
  interlock: () => Promise<string | null>
  now?: () => Date
  /** Tests shorten the waits. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

const realSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })

export class TelegramService {
  readonly #bot: TelegramBot
  readonly #client: TelegramClient
  readonly #store: TelegramStore
  readonly #dispatch: TelegramDispatch
  readonly #log: Logger
  readonly #interlock: () => Promise<string | null>
  readonly #now: () => Date
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>
  readonly #stopping = new AbortController()
  #status: TelegramStatus = { state: 'off', reason: null, lastUpdateAt: null, lastErrorCode: null }
  #queue: Promise<void> = Promise.resolve()
  #loop: Promise<void> = Promise.resolve()

  constructor(deps: TelegramServiceDeps) {
    this.#bot = deps.bot
    this.#client = deps.client
    this.#store = deps.store
    this.#dispatch = deps.dispatch
    this.#log = deps.log.child({ component: 'telegram' })
    this.#interlock = deps.interlock
    this.#now = deps.now ?? (() => new Date())
    this.#sleep = deps.sleep ?? realSleep
  }

  status(): TelegramStatus {
    return { ...this.#status }
  }

  async view(): Promise<TelegramView> {
    const { mode, chatId } = await this.#store.get()
    return { mode, chatSet: chatId !== null, bot: this.#bot, ...this.status() }
  }

  /** Starts polling if Telegram is switched on and nothing blocks it. Never throws. */
  async start(): Promise<void> {
    const { mode } = await this.#store.get()
    if (mode !== 'on') {
      this.#set('off', null)
      return
    }
    this.#set('starting', null)
    const blocked = await this.#interlock().catch(
      (err: unknown) => `the check failed: ${String(err)}`,
    )
    if (blocked !== null) {
      this.#set('blocked', blocked)
      this.#log.warn({ reason: blocked }, 'Telegram is on, but core may not poll')
      return
    }
    this.#loop = this.#poll()
  }

  /** Stops polling and waits for the update being handled. */
  async stop(): Promise<void> {
    this.#stopping.abort(new Error('core is stopping'))
    await this.#loop
    await this.#queue
    if (this.#status.state === 'polling' || this.#status.state === 'starting') {
      this.#set('stopped', null)
    }
  }

  /** Resolves once every update received so far has been handled (for tests). */
  idle(): Promise<void> {
    return this.#queue
  }

  #isStopping(): boolean {
    return this.#stopping.signal.aborted
  }

  #set(state: TelegramRunState, reason: string | null): void {
    this.#status = { ...this.#status, state, reason }
  }

  async #poll(): Promise<void> {
    const signal = this.#stopping.signal
    let { offset } = await this.#store.get()
    let conflicts = 0
    this.#set('polling', null)
    this.#log.info('polling Telegram')
    while (!signal.aborted) {
      let updates: TgUpdate[]
      try {
        updates = await this.#client.getUpdates(offset, POLL_TIMEOUT_SEC, signal)
      } catch (err) {
        // The poll may have ended because core is stopping.
        if (this.#isStopping()) break
        if (err instanceof TelegramNotConfigured) {
          this.#set('no-token', err.message)
          this.#log.warn('no Telegram bot token is stored, so core stopped polling')
          return
        }
        const code = err instanceof TelegramError ? err.code : null
        this.#status.lastErrorCode = code
        if (code === 409) {
          const wait = CONFLICT_BACKOFF_MS[conflicts]
          conflicts++
          if (wait === undefined) {
            this.#set('conflict', 'another poller is using this bot token')
            this.#log.error('another poller holds the Telegram token, so core stopped polling')
            return
          }
          this.#log.warn({ conflicts, waitMs: wait }, 'Telegram poll conflict; backing off')
          await this.#sleep(wait, signal)
          continue
        }
        this.#set('error', `polling failed${code === null ? '' : ` (${String(code)})`}`)
        this.#log.warn({ err, code }, 'Telegram poll failed; retrying')
        await this.#sleep(ERROR_BACKOFF_MS, signal)
        continue
      }
      conflicts = 0
      this.#set('polling', null)
      for (const u of updates) {
        offset = Math.max(offset, u.update_id + 1)
        await this.#receive(u)
      }
      if (updates.length > 0) {
        this.#status.lastUpdateAt = this.#now().toISOString()
        await this.#store.update({ offset })
      }
    }
  }

  /** Checks the chat, captures it on a first private /start, and queues the update. */
  async #receive(u: TgUpdate): Promise<void> {
    const m = u.message
    const q = u.callback_query
    const chat = m?.chat.id ?? q?.message?.chat.id
    if (chat === undefined) return
    let { chatId } = await this.#store.get()
    if (chatId === null && m?.chat.type === 'private' && (m.text ?? '').startsWith('/start')) {
      chatId = chat
      await this.#store.update({ chatId })
      this.#log.info('Telegram chat captured')
      this.#enqueue(() =>
        sendReply(this.#client, chat, {
          text: 'WidgetButler is online ✅ This chat is now the only one allowed to control it.',
        }),
      )
    }
    if (chat !== chatId) {
      // Not the id: it identifies a person.
      this.#log.info('ignored a Telegram update from another chat')
      return
    }
    const signal = this.#stopping.signal
    if (m?.text !== undefined) {
      const text = m.text
      this.#enqueue(() => this.#dispatch.message(chat, u, text, signal))
    } else if (q !== undefined) {
      const { id, data = '' } = q
      this.#enqueue(() => this.#dispatch.callback(chat, u, id, data, signal))
    }
  }

  #enqueue(task: () => Promise<void>): void {
    this.#queue = this.#queue.then(task).catch((err: unknown) => {
      this.#log.error({ err }, 'a Telegram update failed')
    })
  }
}
