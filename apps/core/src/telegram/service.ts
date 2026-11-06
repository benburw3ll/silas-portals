// Core's Telegram bot (ADR-0011): the one getUpdates poller for its token, once it is switched on.
// Updates are handled off the polling loop, so a slow answer never stalls the next poll. Only one
// chat is answered, and everything it sends gets an answer (#196): a kind Silas can't read yet or
// an edit gets one line, and a failed update a plain reply.
//
// Two lanes, each in arrival order (#194). Messages that may run an assistant turn, or change its
// chat memory, take the turn lane, one at a time, under a deadline (the assistant's
// `turnSeconds`): past it, the turn is cancelled and the owner told what already ran. Everything
// else takes the free lane, so /help, a plugin's command or an alert's button is answered while a
// slow turn runs. A plugin command there may call AI too (reserved against the caps up front),
// but it is no assistant turn and keeps no chat memory, and it runs under its own time limit,
// not the deadline. A button press is answered when it arrives, so it stops spinning, and what it
// asks for then runs once in its lane. Should a task still hang, its lane moves on anyway.
//
// The poller never gives up (#193). A failed poll is tried again after a wait that grows to a
// minute, and the state names the cause until a poll works again: `conflict` (a 409: another
// poller holds the token), `unauthorized` (Telegram refused the token), `no-token`,
// `rate-limited` (a 429, waiting as long as Telegram asks) or `error` (anything else).
//
// Nothing old acts unasked (#86). A message is late when its `date` is more than 5 minutes before
// its lane gets to it. A press carries no time, so presses are late when they waited for core:
// those in a catch-up poll, which takes only what is already waiting (no long poll), and is made
// at start, and again whenever no poll has come back for over 5 minutes; and those in a poll that
// took over 5 minutes, which the machine slept through.
import { LIMITS } from '../assistant/settings.ts'
import type { Logger } from '../log.ts'
import {
  MAX_RETRY_AFTER_MS,
  TELEGRAM_KEY_SECRETS,
  TelegramError,
  TelegramNotConfigured,
  type TelegramClient,
  type TgUpdate,
} from './client.ts'
import type { TelegramDispatch } from './dispatch.ts'
import { deliver, esc, type Reply } from './format.ts'
import { EDITED_LINE, FAILED_LINE, kindOf, quotedOf, unreadLine, wordsOf } from './kinds.ts'
import { SEND_BUDGET_MS } from './send.ts'
import type { TelegramMode, TelegramStore } from './store.ts'
import type { Late } from './dispatch.ts'
import { OLD_MESSAGE_MS } from '../time.ts'

export { MAX_RETRY_AFTER_MS }

/** Long-poll length in seconds. */
export const POLL_TIMEOUT_SEC = 50
/** The most updates one poll returns (Telegram's default limit): a full one may have more behind. */
export const POLL_PAGE = 100
/** Waits after failed polls in a row: 5, 10, 20 and 40 seconds, then RETRY_CEILING_MS each time. */
export const RETRY_BACKOFF_MS = [5_000, 10_000, 20_000, 40_000] as const
/** The longest wait core picks by itself: about once a minute, for as long as it takes. */
export const RETRY_CEILING_MS = 60_000
/** A refused or missing token doesn't mend itself: core looks again once a minute. */
export const TOKEN_RETRY_MS = 60_000
/**
 * How long past its deadline a task may take before its lane moves on without it: time for the
 * deadline's reply to go out, with its retries.
 */
export const TURN_GRACE_MS = SEND_BUDGET_MS

/** The lanes updates are answered in: turns one at a time, the rest beside them. */
type Lane = 'turn' | 'free'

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
  /** A turn's deadline; the assistant's `turnSeconds` when not given (tests shorten it). */
  turnMs?: () => number
  /** TURN_GRACE_MS unless given (tests shorten it). */
  graceMs?: number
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
  readonly #turnMs: () => number
  readonly #graceMs: number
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
  readonly #lanes: Record<Lane, Promise<void>> = {
    turn: Promise.resolve(),
    free: Promise.resolve(),
  }
  #loop: Promise<void> = Promise.resolve()
  /** The owner's chat as last read from the store, so a failed update is answered only there. */
  #owner: number | null = null
  /** When a poll last came back without an error (core's clock, ms); null until one has. */
  #lastOk: number | null = null
  /** The next poll takes only what is waiting, and its presses are late (#86). */
  #catchingUp = true

  constructor(deps: TelegramServiceDeps) {
    this.#bot = deps.bot
    this.#client = deps.client
    this.#store = deps.store
    this.#dispatch = deps.dispatch
    this.#log = deps.log.child({ component: 'telegram' })
    this.#now = deps.now ?? (() => new Date())
    this.#sleep = deps.sleep ?? realSleep
    this.#turnMs = deps.turnMs ?? (() => this.#dispatch.turnMs())
    this.#graceMs = deps.graceMs ?? TURN_GRACE_MS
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
    await this.#dispatch.prune()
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
    await this.idle()
    this.#status.retryAt = null
    if (this.#status.state === 'polling' || this.#status.state === 'starting') {
      this.#set('stopped', null)
    }
  }

  /** True once the poll after start that takes the waiting updates has come back (#86). */
  caughtUp(): boolean {
    return this.#lastOk !== null && !this.#catchingUp
  }

  /** Resolves once every update received so far has been handled (for tests). */
  async idle(): Promise<void> {
    await Promise.all([this.#lanes.turn, this.#lanes.free])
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
        const started = this.#now().getTime()
        // After a start, or no answer for over 5 minutes, take only what waited: its presses
        // were made while core was away. A full page may have more behind it.
        if (this.#lastOk === null || started - this.#lastOk > OLD_MESSAGE_MS)
          this.#catchingUp = true
        const catchUp = this.#catchingUp
        const updates = await this.#client.getUpdates(
          offset,
          catchUp ? 0 : POLL_TIMEOUT_SEC,
          signal,
        )
        const ended = this.#now().getTime()
        this.#worked()
        this.#lastOk = ended
        this.#catchingUp = catchUp && updates.length >= POLL_PAGE
        // A long poll can't take 5 minutes unless the machine slept through it.
        const backlog = catchUp || ended - started > OLD_MESSAGE_MS
        for (const u of updates) {
          // Moved on first: an update that can't be taken in is skipped, not tried forever.
          offset = Math.max(offset, u.update_id + 1)
          await this.#take(u, backlog)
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
  async #take(u: TgUpdate, backlog: boolean): Promise<void> {
    const kind = updateKind(u)
    try {
      await this.#receive(u, kind, backlog)
    } catch (err) {
      // The error only: whose update it was isn't known yet, so not even its kind.
      this.#log.error({ err }, 'a Telegram update failed')
      // Only to the chat last seen as the owner's: never a stranger.
      const chat = chatOf(u)
      if (chat !== undefined && chat === this.#owner)
        this.#enqueue('free', chat, kind, () => this.#sorry(chat))
    }
  }

  /**
   * Checks the chat, captures it on a first private /start, and queues the update's answer.
   * `backlog`: a press in it was made while core was away.
   */
  async #receive(u: TgUpdate, kind: string, backlog: boolean): Promise<void> {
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
      this.#line(chat, kind, {
        text: `${esc(this.#dispatch.assistantName())} here, online ✅ This chat is now the only one I answer.`,
      })
    }
    if (chat !== chatId) {
      // Not the id: it identifies a person. Nor the kind or content: nothing of a stranger's.
      this.#log.info('ignored a Telegram update from another chat')
      return
    }
    if (m !== undefined) {
      const words = wordsOf(m)
      if (words !== undefined) {
        // A caption is the message's text; the file itself waits for #211.
        const quoted = quotedOf(m)
        const lane = this.#dispatch.needsTurn(words) ? 'turn' : 'free'
        this.#enqueue(
          lane,
          chat,
          kind,
          // Late or not is decided when its lane gets to it, not when it arrived.
          (signal) =>
            this.#dispatch.message(chat, words, signal, 'text', quoted, this.#lateOf(m.date)),
          this.#dispatch.limitMs(words),
        )
      } else {
        this.#log.info({ kind }, 'a Telegram message Silas cannot read yet')
        this.#line(chat, kind, { text: unreadLine(kindOf(m)) })
      }
    } else if (u.edited_message !== undefined) {
      // Edits aren't run again: the owner sends the message anew. Only an edit of words gets the
      // line: a live location arrives as an edit every few seconds, and those get none.
      const edited = u.edited_message
      const of = kindOf(edited)
      this.#log.info({ kind, of }, 'an edited Telegram message, not run')
      if (wordsOf(edited) !== undefined) this.#line(chat, kind, { text: EDITED_LINE })
    } else if (q !== undefined) {
      const { id, data = '' } = q
      // Answered now, not when its lane gets to it, so the button stops spinning at once. Only
      // the spinner: what the button asks for runs once, below.
      this.#client.answerCallbackQuery(id).catch((err: unknown) => {
        this.#log.warn({ err }, 'could not answer a Telegram button press')
      })
      const lane = this.#dispatch.buttonNeedsTurn(data) ? 'turn' : 'free'
      this.#enqueue(
        lane,
        chat,
        kind,
        (signal) => this.#dispatch.callback(chat, u, data, signal, backlog),
        this.#dispatch.buttonLimitMs(data),
      )
    }
  }

  /** Whether a message sent at `date` (Unix seconds) is late now; one with no date isn't. */
  #lateOf(date: number | undefined): Late | null {
    if (date === undefined) return null
    const sentAt = new Date(date * 1000)
    const ageMs = this.#now().getTime() - sentAt.getTime()
    return ageMs > OLD_MESSAGE_MS ? { sentAt, ageMs } : null
  }

  /** Queues one line of core's own in the free lane. */
  #line(chat: number, kind: string, reply: Reply): void {
    this.#enqueue('free', chat, kind, async () => {
      await deliver(this.#client, chat, reply, this.#log)
    })
  }

  /** The turn's deadline: the setting, or its default should reading it fail. */
  #deadlineMs(): number {
    try {
      const ms = this.#turnMs()
      if (Number.isFinite(ms) && ms > 0) return ms
    } catch (err) {
      this.#log.warn({ err }, 'could not read the turn deadline; using the default')
    }
    return LIMITS.turnSeconds.default * 1000
  }

  /**
   * Queues an update's answer in its lane; one that throws still gets one plain reply. A turn's
   * signal ends at its deadline or when core stops. A free task's ends only when core stops: it
   * runs under its own limit (`limitMs`, a plugin command's or an alert button's), which the
   * deadline must not cut short. Nothing a task does can stop its lane: once the longer of the
   * deadline and its own limit has passed, plus TURN_GRACE_MS, the lane goes on without it.
   */
  #enqueue(
    lane: Lane,
    chat: number,
    kind: string,
    task: (signal: AbortSignal) => Promise<void>,
    limitMs = 0,
  ): void {
    const run = async (): Promise<void> => {
      const deadline = this.#deadlineMs()
      const ms = lane === 'turn' ? deadline : Math.max(deadline, limitMs)
      const signal =
        lane === 'turn'
          ? AbortSignal.any([this.#stopping.signal, AbortSignal.timeout(deadline)])
          : this.#stopping.signal
      const done = (async () => {
        try {
          await task(signal)
        } catch (err) {
          this.#log.error({ kind, err }, 'a Telegram update failed')
          // A send that failed after its tries isn't followed by another send here.
          if (!(err instanceof TelegramError)) await this.#sorry(chat)
        }
      })()
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => {
          resolve('late')
        }, ms + this.#graceMs)
      })
      const ended = await Promise.race([done.then(() => 'done' as const), late])
      clearTimeout(timer)
      if (ended === 'late') {
        this.#log.warn(
          { kind, lane, ms },
          'a Telegram update outlived its deadline; its lane goes on',
        )
      }
    }
    // A lane is a promise chain: one rejection would skip every task after it, so none gets out.
    this.#lanes[lane] = this.#lanes[lane].then(run).catch((err: unknown) => {
      this.#log.error({ kind, lane, err }, 'a Telegram lane task failed')
    })
  }

  /** The plain reply for an update whose handling failed. Never throws. */
  async #sorry(chat: number): Promise<void> {
    await deliver(this.#client, chat, { text: FAILED_LINE }, this.#log)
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
