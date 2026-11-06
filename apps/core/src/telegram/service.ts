// Core's Telegram bot (ADR-0011): the one getUpdates poller for its token, once it is switched on.
// Updates are handled one at a time in arrival order, off the polling loop, so a slow answer never
// stalls the next poll. Only one chat is answered, and everything it sends gets an answer (#196):
// a kind Silas can't read yet or an edit gets one line, and a failed update a plain reply.
//
// The poller never gives up (#193). A failed poll is tried again after a wait that grows to a
// minute, and the state names the cause until a poll works again: `conflict` (a 409: another
// poller holds the token), `unauthorized` (Telegram refused the token), `no-token`,
// `rate-limited` (a 429, waiting as long as Telegram asks) or `error` (anything else).
import type { Logger } from '../log.ts'
import {
  TELEGRAM_KEY_SECRETS,
  TelegramError,
  TelegramNotConfigured,
  type TelegramClient,
  type TgUpdate,
} from './client.ts'
import type { TelegramDispatch } from './dispatch.ts'
import { esc, sendReply } from './format.ts'
import { EDITED_LINE, FAILED_LINE, kindOf, quotedOf, unreadLine, wordsOf } from './kinds.ts'
import type { TelegramMode, TelegramStore } from './store.ts'

/** Long-poll length in seconds. */
export const POLL_TIMEOUT_SEC = 50
/** Waits after failed polls in a row: 5, 10, 20 and 40 seconds, then RETRY_CEILING_MS each time. */
export const RETRY_BACKOFF_MS = [5_000, 10_000, 20_000, 40_000] as const
/** The longest wait core picks by itself: about once a minute, for as long as it takes. */
export const RETRY_CEILING_MS = 60_000
/** A refused or missing token doesn't mend itself: core looks again once a minute. */
export const TOKEN_RETRY_MS = 60_000
/** The longest wait core accepts from Telegram's `retry_after`, so a wild value can't park it. */
export const MAX_RETRY_AFTER_MS = 60 * 60_000

export const TELEGRAM_STATES = [
  'off',
  'starting',
  'polling',
  'no-token',
  'unauthorized',
  'conflict',
  'rate-limited',
  'error',
  'stopped',
] as const
export type TelegramRunState = (typeof TELEGRAM_STATES)[number]

export interface TelegramStatus {
  /**
   * `polling` while polls work. After a failed poll the state is the cause (`no-token`,
   * `unauthorized`, `conflict`, `rate-limited` or `error`) until a poll works again.
   */
  state: TelegramRunState
  /** Why core isn't polling, when it isn't. */
  reason: string | null
  lastUpdateAt: string | null
  lastErrorCode: number | null
  /** When `state` last changed. */
  stateSince: string | null
  /** When a poll last came back from Telegram without an error, with or without updates. */
  lastPollAt: string | null
  /** Polls that failed in a row; 0 once one works. */
  failures: number
  /** When core polls next, while it waits after a failed poll. */
  retryAt: string | null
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
  readonly #now: () => Date
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>
  readonly #stopping = new AbortController()
  #status: TelegramStatus = {
    state: 'off',
    reason: null,
    lastUpdateAt: null,
    lastErrorCode: null,
    stateSince: null,
    lastPollAt: null,
    failures: 0,
    retryAt: null,
  }
  #queue: Promise<void> = Promise.resolve()
  #loop: Promise<void> = Promise.resolve()
  /** The owner's chat as last read from the store, so a failed update is answered only there. */
  #owner: number | null = null

  constructor(deps: TelegramServiceDeps) {
    this.#bot = deps.bot
    this.#client = deps.client
    this.#store = deps.store
    this.#dispatch = deps.dispatch
    this.#log = deps.log.child({ component: 'telegram' })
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

  /** Starts polling if Telegram is switched on. Never throws. */
  async start(): Promise<void> {
    const { mode } = await this.#store.get()
    if (mode !== 'on') {
      this.#set('off', null)
      return
    }
    this.#set('starting', null)
    this.#loop = this.#poll()
  }

  /** Stops polling and waits for the update being handled. */
  async stop(): Promise<void> {
    this.#stopping.abort(new Error('core is stopping'))
    await this.#loop
    await this.#queue
    this.#status.retryAt = null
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
    const stateSince =
      state === this.#status.state ? this.#status.stateSince : this.#now().toISOString()
    this.#status = { ...this.#status, state, reason, stateSince }
  }

  async #poll(): Promise<void> {
    const signal = this.#stopping.signal
    let offset: number | null = null
    this.#set('polling', null)
    this.#log.info('polling Telegram')
    while (!signal.aborted) {
      // Nothing in here ends the loop but a stop: whatever goes wrong, with Telegram or while
      // taking an update in, core waits and polls again.
      try {
        offset ??= (await this.#store.get()).offset
        const updates = await this.#client.getUpdates(offset, POLL_TIMEOUT_SEC, signal)
        this.#worked()
        for (const u of updates) {
          // Moved on first: an update that can't be taken in is skipped, not tried forever.
          offset = Math.max(offset, u.update_id + 1)
          await this.#take(u)
        }
        if (updates.length > 0) {
          this.#status.lastUpdateAt = this.#now().toISOString()
          await this.#store.update({ offset })
        }
      } catch (err) {
        // The poll may have ended because core is stopping.
        if (this.#isStopping()) break
        await this.#sleep(this.#failed(err), signal)
        this.#status.retryAt = null
      }
    }
  }

  /**
   * Notes a failed poll, so the state names its cause, and returns how long to wait before the
   * next one. The token is read again on every poll, so a new one stored with `cli secrets set`
   * is picked up by the next try. One log line when the cause changes, not one per try.
   */
  #failed(err: unknown): number {
    const failures = this.#status.failures + 1
    const backoff = RETRY_BACKOFF_MS[failures - 1] ?? RETRY_CEILING_MS
    const code = err instanceof TelegramError ? err.code : null
    let state: TelegramRunState
    let reason: string
    let wait: number = backoff
    if (err instanceof TelegramNotConfigured) {
      state = 'no-token'
      reason = err.message
      wait = TOKEN_RETRY_MS
    } else if (code === 409) {
      state = 'conflict'
      reason = 'another poller is using this bot token'
    } else if (code === 401 || code === 404) {
      // 404 is Telegram's answer to a token that isn't one at all.
      state = 'unauthorized'
      reason = `Telegram refused the "${TELEGRAM_KEY_SECRETS[this.#bot.key]}" bot token (${String(code)})`
      wait = TOKEN_RETRY_MS
    } else if (code === 429) {
      state = 'rate-limited'
      reason = 'Telegram asked core to slow down (429)'
    } else {
      state = 'error'
      reason = `polling failed${code === null ? '' : ` (${String(code)})`}`
    }
    // Telegram's own wait wins over a shorter one of core's.
    if (err instanceof TelegramError && err.retryAfter !== null) {
      wait = Math.max(wait, Math.min(err.retryAfter * 1000, MAX_RETRY_AFTER_MS))
    }
    const fields = { state, code, failures, waitMs: wait }
    if (state === this.#status.state) this.#log.debug(fields, 'Telegram poll failed again')
    else this.#log.warn({ ...fields, reason, err }, 'Telegram poll failed; core keeps trying')
    this.#set(state, reason)
    this.#status.lastErrorCode = code
    this.#status.failures = failures
    this.#status.retryAt = new Date(this.#now().getTime() + wait).toISOString()
    return wait
  }

  /** Notes a poll that worked: back to `polling`, whatever went before. */
  #worked(): void {
    const { state, failures } = this.#status
    if (failures > 0) this.#log.info({ after: state, failures }, 'polling Telegram again')
    this.#set('polling', null)
    this.#status.failures = 0
    this.#status.lastPollAt = this.#now().toISOString()
  }

  /**
   * Takes one update in. Polling worked, so an update that fails here is that update's problem,
   * not a polling failure: the owner gets one plain reply and the poller carries on (#196).
   */
  async #take(u: TgUpdate): Promise<void> {
    const kind = updateKind(u)
    try {
      await this.#receive(u, kind)
    } catch (err) {
      // The error only: whose update it was isn't known yet, so not even its kind.
      this.#log.error({ err }, 'a Telegram update failed')
      // Only to the chat last seen as the owner's: never a stranger.
      const chat = chatOf(u)
      if (chat !== undefined && chat === this.#owner)
        this.#enqueue(chat, kind, () => this.#sorry(chat))
    }
  }

  /** Checks the chat, captures it on a first private /start, and queues the update's answer. */
  async #receive(u: TgUpdate, kind: string): Promise<void> {
    const m = u.message
    const q = u.callback_query
    const chat = chatOf(u)
    if (chat === undefined) {
      this.#log.info('skipped a Telegram update with no chat')
      return
    }
    let { chatId } = await this.#store.get()
    this.#owner = chatId
    if (chatId === null && m?.chat.type === 'private' && (m.text ?? '').startsWith('/start')) {
      chatId = chat
      await this.#store.update({ chatId })
      this.#owner = chatId
      this.#log.info('Telegram chat captured')
      this.#enqueue(chat, kind, () =>
        sendReply(this.#client, chat, {
          text: `${esc(this.#dispatch.assistantName())} here, online ✅ This chat is now the only one I answer.`,
        }),
      )
    }
    if (chat !== chatId) {
      // Not the id: it identifies a person. Nor the kind or content: nothing of a stranger's.
      this.#log.info('ignored a Telegram update from another chat')
      return
    }
    const signal = this.#stopping.signal
    if (m !== undefined) {
      const words = wordsOf(m)
      if (words !== undefined) {
        // A caption is the message's text; the file itself waits for #211.
        const quoted = quotedOf(m)
        this.#enqueue(chat, kind, () => this.#dispatch.message(chat, words, signal, 'text', quoted))
      } else {
        this.#log.info({ kind }, 'a Telegram message Silas cannot read yet')
        this.#enqueue(chat, kind, () =>
          sendReply(this.#client, chat, { text: unreadLine(kindOf(m)) }),
        )
      }
    } else if (u.edited_message !== undefined) {
      // Edits aren't run again: the owner sends the message anew. Only an edit of words gets the
      // line: a live location arrives as an edit every few seconds, and those get none.
      const edited = u.edited_message
      const of = kindOf(edited)
      this.#log.info({ kind, of }, 'an edited Telegram message, not run')
      if (wordsOf(edited) !== undefined) {
        this.#enqueue(chat, kind, () => sendReply(this.#client, chat, { text: EDITED_LINE }))
      }
    } else if (q !== undefined) {
      const { id, data = '' } = q
      this.#enqueue(chat, kind, () => this.#dispatch.callback(chat, u, id, data, signal))
    }
  }

  /** Queues an update's answer; one that throws still gets one plain reply. */
  #enqueue(chat: number, kind: string, task: () => Promise<void>): void {
    this.#queue = this.#queue.then(task).catch(async (err: unknown) => {
      this.#log.error({ kind, err }, 'a Telegram update failed')
      // A send that Telegram refused isn't followed by another send here (retries are #194's).
      if (!(err instanceof TelegramError)) await this.#sorry(chat)
    })
  }

  /** The plain reply for an update whose handling failed. Never throws. */
  async #sorry(chat: number): Promise<void> {
    await sendReply(this.#client, chat, { text: FAILED_LINE }).catch((err: unknown) => {
      this.#log.warn({ err }, 'could not send a Telegram error reply')
    })
  }
}

/** The chat an update came from, if it says. */
const chatOf = (u: TgUpdate): number | undefined =>
  (u.message ?? u.edited_message ?? u.callback_query?.message)?.chat.id

/** What an update is, for the log: a message's kind, `edit`, `button` or `unknown`. */
function updateKind(u: TgUpdate): string {
  if (u.message !== undefined) return kindOf(u.message)
  if (u.edited_message !== undefined) return 'edit'
  if (u.callback_query !== undefined) return 'button'
  return 'unknown'
}
