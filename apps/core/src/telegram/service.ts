// Core's Telegram bot (ADR-0011): the one getUpdates poller for its token, once it is switched on.
// Updates are handled off the polling loop, so a slow answer never stalls the next poll. Only one
// chat is answered, captured by a private /start with a one-time code that lives in this
// process's memory (#297), and everything it sends gets an answer (#196): a photo goes to a
// portal or Silas (#211), a kind Silas can't read yet or an edit gets one line, and a failed
// update a plain reply.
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
//
// A restart loses no update and runs none twice (#202). Each update is noted in the journal
// before the offset moves past it, and marked when its lane starts it and when it ends; its action
// calls are noted as they run (the host's watch). After a start, updates that never began go
// through the lanes again, in order, ahead of new ones. One a stop or crash cut off midway, if it
// could act (words or a press), is never run again: the owner is told what it was and what ran,
// with Run again. A stop stops polling first, lets a running task finish for STOP_FINISH_MS, then
// cuts it short and gives it STOP_TELL_MS to say so; what is still running then is reported at
// the next start. Nothing waiting starts once core is stopping.
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomInt, timingSafeEqual } from 'node:crypto'
import { sleep } from '../abort.ts'
import type { CallEnd, CallWatcher, WatchedCall } from '../plugins/host.ts'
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
import type { AlbumClaim, Rerun, TelegramDispatch } from './dispatch.ts'
import type { TelegramJournal, Unfinished } from './journal.ts'
import { keptLine, ownLocationOf, type TelegramLocations } from './location.ts'
import { deliver, esc, type Reply } from './format.ts'
import {
  EDITED_LINE,
  FAILED_LINE,
  notTypedOf,
  kindOf,
  quotedIdOf,
  quotedOf,
  unreadLine,
  wordsOf,
} from './kinds.ts'
import { ALBUM_LINE, ALBUM_LOST_LINE, sentPhotoOf, type SentPhoto } from './photos.ts'
import { sentFileOf } from './files.ts'
import { sentVoiceOf } from './voice.ts'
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
/**
 * At a stop, how long a running task may take to finish, then how long it has to tell the owner
 * it was cut short. Together well below the 5 seconds the shell gives core to stop.
 */
export const STOP_FINISH_MS = 2_000
export const STOP_TELL_MS = 1_000
/** How many albums core remembers (#211, #678), and how many it remembers it forgot. */
const ALBUMS_KEPT = 50

/** An album seen lately (#678), in memory only. */
interface Album {
  /** What became of its first photo: undefined until it ran, null when no portal claimed it. */
  claim: AlbumClaim | null | undefined
  /** Its photos waiting in the turn lane: while any are, a claimed photo's reply is held. */
  queued: number
  /** The reply held for the album's one reply, and how many of its photos couldn't be read. */
  held: Reply | null
  missed: number
  /** Whether the owner got ALBUM_LINE (an album no portal claimed). */
  told: boolean
}
/** How often done journal rows are pruned while core runs. */
const PRUNE_EVERY_MS = 60 * 60_000
/**
 * The pairing code (#297): 6 characters from 32 that can't be misread (no 0, O, 1 or I), so
 * 2^30 codes against 5 tries; it lasts 5 minutes and captures one chat.
 */
export const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const PAIR_LENGTH = 6
export const PAIR_MS = 5 * 60_000
export const PAIR_TRIES = 5
/** The one answer to a /start without the live code, whatever was wrong with it. */
export const PRIVATE_LINE = 'This bot is private.'
/** A /start (to this bot by name or not), with whatever follows. */
const START = /^\/start(?:@\w+)?(?:\s|$)/
/** A /start with a code and nothing else. */
const PAIR_START = /^\/start(?:@\w+)?\s+([A-Za-z0-9]{6})\s*$/

/** No code is made for a home whose chat is already set (409 on the route). */
export class PairingRefused extends Error {
  override name = 'PairingRefused'
  readonly code = 'chat_set'
  constructor() {
    super('A chat is already set; there is nothing to pair.')
  }
}

/** Why core's stop aborts: the words the assistant quotes to the owner. */
const CORE_STOPPING = 'core is stopping'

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
  /** While a pairing code is live, when it expires: never the code itself. */
  pairing: { expires: string } | null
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
  /** Where each update and how far it got is noted (#202). */
  journal: TelegramJournal
  /** The host whose action calls are noted against the update that made them. */
  host?: { watch(watcher: CallWatcher): () => void } | null
  /**
   * Hands the owner's own shared location to the presence portal (#509); without it, a location
   * gets today's line.
   */
  locations?: TelegramLocations | null
  log: Logger
  now?: () => Date
  /** Tests shorten the waits. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /** A turn's deadline; the assistant's `turnSeconds` when not given (tests shorten it). */
  turnMs?: () => number
  /** TURN_GRACE_MS unless given (tests shorten it). */
  graceMs?: number
  /** STOP_FINISH_MS and STOP_TELL_MS unless given (tests shorten them). */
  stopMs?: { finish: number; tell: number }
}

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
  readonly #journal: TelegramJournal
  readonly #locations: TelegramLocations | null
  readonly #host: { watch(watcher: CallWatcher): () => void } | null
  readonly #stopMs: { finish: number; tell: number }
  /** Ends the polling loop: the first thing a stop does. */
  readonly #polling = new AbortController()
  /** Cuts running tasks short: a stop's last resort. */
  readonly #stopping = new AbortController()
  /** Set once a stop begins: nothing waiting starts after it. */
  #closing = false
  /** The update whose task is running here, so its action calls are noted against it. */
  readonly #current = new AsyncLocalStorage<number>()
  #unwatch: (() => void) | null = null
  #prunedAt = 0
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
  /** Albums seen lately (#211, #678), oldest first. */
  readonly #albums = new Map<string, Album>()
  /** Albums core let go of (past ALBUMS_KEPT, or lost in a restart): their photos aren't read. */
  readonly #forgotten = new Set<string>()
  /** The live pairing code (#297): in this process's memory only, never stored or logged. */
  #pairing: { code: string; expires: Date; refusals: number } | null = null
  /** Refusals while no code was live, for the log's count. */
  #refused = 0

  constructor(deps: TelegramServiceDeps) {
    this.#bot = deps.bot
    this.#client = deps.client
    this.#store = deps.store
    this.#dispatch = deps.dispatch
    this.#log = deps.log.child({ component: 'telegram' })
    this.#now = deps.now ?? (() => new Date())
    // A failed poll's wait leaves no listener on the poller's signal (#193's backoff runs for
    // as long as the cause lasts).
    this.#sleep = deps.sleep ?? sleep
    this.#turnMs = deps.turnMs ?? (() => this.#dispatch.turnMs())
    this.#graceMs = deps.graceMs ?? TURN_GRACE_MS
    this.#journal = deps.journal
    this.#locations = deps.locations ?? null
    this.#host = deps.host ?? null
    this.#stopMs = deps.stopMs ?? { finish: STOP_FINISH_MS, tell: STOP_TELL_MS }
  }

  status(): TelegramStatus {
    return { ...this.#status }
  }

  async view(): Promise<TelegramView> {
    const { mode, chatId } = await this.#store.get()
    const p = this.#pairing
    const live = chatId === null && p !== null && p.expires.getTime() > this.#now().getTime()
    return {
      mode,
      chatSet: chatId !== null,
      bot: this.#bot,
      pairing: live ? { expires: p.expires.toISOString() } : null,
      ...this.status(),
    }
  }

  /**
   * Makes the one-time code a private /start must carry to capture the chat (#297), replacing
   * any before it. Refused once a chat is set. The code is in the answer and nowhere else.
   */
  async pair(): Promise<{ code: string; expires: string }> {
    const { chatId } = await this.#store.get()
    if (chatId !== null) throw new PairingRefused()
    let code = ''
    for (let i = 0; i < PAIR_LENGTH; i++) {
      code += PAIR_ALPHABET.charAt(randomInt(0, PAIR_ALPHABET.length))
    }
    const expires = new Date(this.#now().getTime() + PAIR_MS)
    this.#pairing = { code, expires, refusals: 0 }
    this.#log.info('Telegram pairing code made')
    return { code, expires: expires.toISOString() }
  }

  /** Starts polling if Telegram is switched on. Never throws. */
  async start(): Promise<void> {
    await this.#dispatch.prune()
    await this.#prune()
    const { mode, chatId } = await this.#store.get()
    this.#owner = chatId
    if (mode !== 'on') {
      this.#set('off', null)
      return
    }
    this.#set('starting', null)
    this.#unwatch = this.#host?.watch((call) => this.#noteCall(call)) ?? null
    // What the last run left goes first, so the lanes keep the order the owner sent things in.
    await this.#recover()
    this.#loop = this.#poll()
  }

  /**
   * Stops polling, lets a running task finish within STOP_FINISH_MS, then cuts it short and gives
   * it STOP_TELL_MS to tell the owner. Never waits longer: what still runs then is reported at the
   * next start. Updates still waiting stay in the journal for it.
   */
  async stop(): Promise<void> {
    this.#closing = true
    this.#polling.abort(new Error(CORE_STOPPING))
    await this.#loop
    if (!(await this.#idleWithin(this.#stopMs.finish))) {
      this.#stopping.abort(new Error(CORE_STOPPING))
      if (!(await this.#idleWithin(this.#stopMs.tell))) {
        this.#log.warn({}, 'a Telegram update still ran at the stop; the next start reports it')
      }
    }
    this.#unwatch?.()
    this.#unwatch = null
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

  /** Whether every lane went idle within `ms`. */
  async #idleWithin(ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false)
      }, ms)
    })
    const idle = await Promise.race([this.idle().then(() => true as const), late])
    clearTimeout(timer)
    return idle
  }

  #isStopping(): boolean {
    return this.#polling.signal.aborted
  }

  #set(state: TelegramRunState, reason: string | null): void {
    const stateSince =
      state === this.#status.state ? this.#status.stateSince : this.#now().toISOString()
    this.#status = { ...this.#status, state, reason, stateSince }
  }

  async #poll(): Promise<void> {
    const signal = this.#polling.signal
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
        // Noted before they are taken in and the offset moves past them (#202). Should the offset
        // not be saved, Telegram sends them again, and one already noted isn't taken twice: it
        // is answered here, or after a crash by the next start.
        // Only the owner's: nothing of a stranger's is written down, nor a pairing /start. Those
        // go straight in, to be ignored or to capture the chat.
        const owners = updates.filter((u) => this.#ownersOrCapture(u))
        const fresh = await this.#journal.receive(owners, backlog, this.#now())
        for (const u of updates) {
          // Moved on first: an update that can't be taken in is skipped, not tried forever.
          offset = Math.max(offset, u.update_id + 1)
          if (fresh.has(u.update_id) || !owners.includes(u)) await this.#take(u, backlog)
        }
        if (updates.length > 0) {
          this.#status.lastUpdateAt = this.#now().toISOString()
          await this.#store.update({ offset })
        }
        if (ended - this.#prunedAt > PRUNE_EVERY_MS) await this.#prune()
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
  async #take(u: TgUpdate, backlog: boolean, recovered = false): Promise<void> {
    const kind = updateKind(u)
    try {
      // An update that queues nothing, or fails here, is done at once in the journal.
      if (!(await this.#receive(u, kind, backlog, recovered))) await this.#finish(u.update_id)
    } catch (err) {
      // The error only: whose update it was isn't known yet, so not even its kind.
      this.#log.error({ err }, 'a Telegram update failed')
      await this.#finish(u.update_id)
      // Only to the chat last seen as the owner's: never a stranger.
      const chat = chatOf(u)
      if (chat !== undefined && chat === this.#owner)
        this.#enqueue('free', chat, kind, () => this.#sorry(chat))
    }
  }

  /**
   * Whether `text` carries the live pairing code, which it then spends. Anything else is a
   * refusal, counted and logged with the count only; the fifth wrong code in a code's life
   * spends it.
   */
  #spendPairing(text: string): boolean {
    let p = this.#pairing
    if (p !== null && p.expires.getTime() <= this.#now().getTime()) {
      this.#pairing = null
      p = null
    }
    const given = PAIR_START.exec(text)?.[1]?.toUpperCase()
    if (p !== null && given !== undefined) {
      const a = Buffer.from(given)
      const b = Buffer.from(p.code)
      if (a.length === b.length && timingSafeEqual(a, b)) {
        this.#pairing = null
        return true
      }
    }
    let refusals: number
    // Only a guess (a /start with a code) uses up the code's tries: a bare /start, such as
    // Telegram's own Start button, gets the same line but can't spend the owner's code.
    if (p === null || given === undefined) refusals = ++this.#refused
    else {
      refusals = ++p.refusals
      if (refusals >= PAIR_TRIES) this.#pairing = null
    }
    // The count only: never the chat, the text or the code.
    this.#log.info({ refusals }, 'refused a Telegram pairing')
    if (p !== null && this.#pairing === null) this.#log.info('Telegram pairing code spent')
    return false
  }

  /**
   * Checks the chat, captures it on a private /start with the live pairing code (#297), and
   * queues the update's answer;
   * answers whether it queued one. `backlog`: a press in it was made while core was away.
   * `recovered`: taken in again after a start; its press was answered when it first came.
   */
  async #receive(
    u: TgUpdate,
    kind: string,
    backlog: boolean,
    recovered: boolean,
  ): Promise<boolean> {
    const m = u.message
    const q = u.callback_query
    const chat = chatOf(u)
    const id = u.update_id
    if (chat === undefined) {
      this.#log.info('skipped a Telegram update with no chat')
      return false
    }
    let { chatId } = await this.#store.get()
    this.#owner = chatId
    if (chatId === null && m?.chat.type === 'private' && START.test(m.text ?? '')) {
      // Only the live code captures the chat (#297); every other /start gets the same one line.
      if (!this.#spendPairing(m.text ?? '')) {
        this.#line(chat, kind, { text: PRIVATE_LINE })
        return false
      }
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
      return false
    }
    if (m !== undefined) {
      const photo = sentPhotoOf(m)
      if (photo !== undefined) {
        // An album comes as one message per photo, each its own task in the turn lane (#678).
        const group = m.media_group_id
        if (group !== undefined) {
          const album = this.#albums.get(group)
          if (album === undefined && (recovered || this.#forgotten.has(group))) {
            // Its first photo's outcome went with the memory: not fetched as a first photo, and
            // done at once in the journal. Its later photos, new or taken in again, are the same.
            this.#forget(group)
            this.#log.info('a photo of an album core no longer knows')
            this.#line(chat, kind, { text: ALBUM_LOST_LINE })
            return false
          }
          if (album !== undefined) {
            album.queued++
            const later = (signal: AbortSignal) => this.#albumPhoto(chat, photo, album, signal)
            this.#enqueue('turn', chat, kind, later, 0, id)
            return true
          }
          const first: Album = { claim: undefined, queued: 1, held: null, missed: 0, told: false }
          this.#albums.set(group, first)
          if (this.#albums.size > ALBUMS_KEPT) {
            const oldest = this.#albums.keys().next().value
            if (oldest !== undefined) this.#forget(oldest)
          }
          // It may run a turn, so it waits its turn, and late is decided when it gets there.
          this.#enqueue(
            'turn',
            chat,
            kind,
            (signal) => {
              first.queued--
              return this.#dispatch.photo(chat, photo, signal, this.#lateOf(m.date), {
                // A first that outlived its turn, once ALBUM_LINE went out, claims nothing more.
                outcome: (claim) => {
                  first.claim = first.told ? null : claim
                },
                // Never held once core stops: the photos behind it won't start to send it.
                hold: (reply) => {
                  if (first.queued === 0 || first.told || this.#closing) return false
                  first.held = reply
                  return true
                },
              })
            },
            0,
            id,
          )
          return true
        }
        // It may run a turn, so it waits its turn, and late is decided when it gets there.
        this.#enqueue(
          'turn',
          chat,
          kind,
          (signal) => this.#dispatch.photo(chat, photo, signal, this.#lateOf(m.date)),
          0,
          id,
        )
        return true
      }
      const voice = sentVoiceOf(m)
      if (voice !== undefined) {
        // It may run a turn, and its download, text and answer share the turn's deadline (#212).
        this.#enqueue(
          'turn',
          chat,
          kind,
          (signal) => this.#dispatch.voice(chat, voice, signal, this.#lateOf(m.date)),
          0,
          id,
        )
        return true
      }
      const file = this.#dispatch.keepsFiles() ? sentFileOf(m) : undefined
      if (file !== undefined) {
        // A video or file, while a portal keeps them (ADR-0078): fetched and kept, one line back.
        // It runs no turn, so it waits on none.
        this.#enqueue(
          'free',
          chat,
          kind,
          (signal) => this.#dispatch.file(chat, file, signal),
          0,
          id,
        )
        return true
      }
      const own = this.#locations === null ? undefined : ownLocationOf(m, this.#now())
      if (own !== undefined && this.#locations !== null) {
        // The owner's own location (#509): handed to the presence portal, and one line back.
        // A live share's updates come as edits, below, and get none.
        const locations = this.#locations
        this.#enqueue(
          'free',
          chat,
          kind,
          async (signal) => {
            const handed = await locations.hand(own, signal)
            const text = handed.kept ? keptLine(own.live, handed.atPlace) : unreadLine(kindOf(m))
            await deliver(this.#client, chat, { text }, this.#log)
          },
          0,
          id,
        )
        return true
      }
      const words = wordsOf(m)
      if (words !== undefined) {
        // A caption is the message's text (a photo's goes with it, above). A forwarded one, or
        // one an inline bot wrote, is someone else's words (#306): only Silas reads them, in a
        // turn of its own.
        const quoted = quotedOf(m)
        const from = notTypedOf(m) ? 'forward' : 'text'
        const lane = from === 'forward' || this.#dispatch.needsTurn(words) ? 'turn' : 'free'
        this.#enqueue(
          lane,
          chat,
          kind,
          // Late or not is decided when its lane gets to it, not when it arrived.
          (signal) =>
            this.#dispatch.message(
              chat,
              words,
              signal,
              from,
              quoted,
              this.#lateOf(m.date),
              // Whether the reply is to one of Silas's own answers is the dispatch's to say (#306).
              quotedIdOf(m),
            ),
          from === 'forward' ? 0 : this.#dispatch.limitMs(words),
          id,
        )
      } else {
        this.#log.info({ kind }, 'a Telegram message Silas cannot read yet')
        this.#line(chat, kind, { text: unreadLine(kindOf(m)) }, id)
      }
      return true
    } else if (u.edited_message !== undefined) {
      // Edits aren't run again: the owner sends the message anew. Only an edit of words gets the
      // line: a live location arrives as an edit every few seconds, and those get none.
      const edited = u.edited_message
      const moved = this.#locations === null ? undefined : ownLocationOf(edited, this.#now())
      if (moved !== undefined && this.#locations !== null) {
        // A live share's update (#509): handed on, with no reply.
        const locations = this.#locations
        this.#enqueue(
          'free',
          chat,
          kind,
          async (signal) => {
            await locations.hand(moved, signal)
          },
          0,
          id,
        )
        return true
      }
      const of = kindOf(edited)
      this.#log.info({ kind, of }, 'an edited Telegram message, not run')
      if (wordsOf(edited) === undefined) return false
      this.#line(chat, kind, { text: EDITED_LINE }, id)
      return true
    } else if (q !== undefined) {
      const { data = '' } = q
      // Answered now, not when its lane gets to it, so the button stops spinning at once. Only
      // the spinner: what the button asks for runs once, below.
      if (!recovered) {
        this.#client.answerCallbackQuery(q.id).catch((err: unknown) => {
          this.#log.warn({ err }, 'could not answer a Telegram button press')
        })
      }
      const lane = this.#dispatch.buttonNeedsTurn(data) ? 'turn' : 'free'
      this.#enqueue(
        lane,
        chat,
        kind,
        (signal) => this.#dispatch.callback(chat, u, data, signal, backlog),
        this.#dispatch.buttonLimitMs(data),
        id,
      )
      return true
    }
    return false
  }

  /**
   * A later photo of an album (#678), in its turn. Its first claimed: fetched and run on the same
   * command and argument, and its reply held while another photo of the album waits behind it;
   * the last sends the album's one reply. Otherwise only the portals that keep photos get it
   * (ADR-0041), and ALBUM_LINE goes once per album.
   */
  async #albumPhoto(
    chat: number,
    photo: SentPhoto,
    album: Album,
    signal: AbortSignal,
  ): Promise<void> {
    album.queued--
    const claim = album.claim
    // Unknown still means its first outlived its deadline: no portal is sure, so none is assumed.
    if (claim === undefined || claim === null) {
      await this.#dispatch.keepOnly(photo, signal)
      if (album.told) return
      album.told = true
      await deliver(this.#client, chat, { text: ALBUM_LINE }, this.#log)
      return
    }
    const reply = await this.#dispatch.albumPhoto(photo, claim, signal)
    if (reply === null) album.missed++
    else album.held = reply
    if (album.queued > 0 && !this.#closing) return
    const { held, missed } = album
    album.held = null
    album.missed = 0
    this.#log.info({ missed }, 'answered a Telegram album')
    await this.#dispatch.albumReply(chat, held, missed)
  }

  /** Lets an album go: a photo of it that comes later isn't read. */
  #forget(group: string): void {
    this.#albums.delete(group)
    this.#forgotten.delete(group)
    this.#forgotten.add(group)
    if (this.#forgotten.size > ALBUMS_KEPT) {
      const oldest = this.#forgotten.values().next().value
      if (oldest !== undefined) this.#forgotten.delete(oldest)
    }
  }

  /** Whether a message sent at `date` (Unix seconds) is late now; one with no date isn't. */
  #lateOf(date: number | undefined): Late | null {
    if (date === undefined) return null
    const sentAt = new Date(date * 1000)
    const ageMs = this.#now().getTime() - sentAt.getTime()
    return ageMs > OLD_MESSAGE_MS ? { sentAt, ageMs } : null
  }

  /** Queues one line of core's own in the free lane; `id` when it is an update's answer. */
  #line(chat: number, kind: string, reply: Reply, id: number | null = null): void {
    this.#enqueue(
      'free',
      chat,
      kind,
      async () => {
        await deliver(this.#client, chat, reply, this.#log)
      },
      0,
      id,
    )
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
   *
   * `id`: the update this task answers (#202). Once core is stopping it doesn't start, so the
   * next start takes it in again. Otherwise it is `running` in the journal from its start, its
   * action calls are noted against it, and it is `done` once it ended, however it ended.
   */
  #enqueue(
    lane: Lane,
    chat: number,
    kind: string,
    task: (signal: AbortSignal) => Promise<void>,
    limitMs = 0,
    id: number | null = null,
  ): void {
    const run = async (): Promise<void> => {
      if (id !== null) {
        if (this.#closing) return
        await this.#journal.start(id).catch((err: unknown) => {
          // Answering it matters more than noting it.
          this.#log.error({ id, err }, 'could not note a Telegram update as started')
        })
      }
      const deadline = this.#deadlineMs()
      const ms = lane === 'turn' ? deadline : Math.max(deadline, limitMs)
      const signal =
        lane === 'turn'
          ? AbortSignal.any([this.#stopping.signal, AbortSignal.timeout(deadline)])
          : this.#stopping.signal
      const done = (async () => {
        try {
          await (id === null ? task(signal) : this.#current.run(id, () => task(signal)))
        } catch (err) {
          this.#log.error({ kind, err }, 'a Telegram update failed')
          // A send that failed after its tries isn't followed by another send here.
          if (!(err instanceof TelegramError)) await this.#sorry(chat)
        }
        if (id !== null) await this.#finish(id)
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

  /**
   * What the last run left (#202). Updates that never began are taken in again, in order. One cut
   * off midway that could act (words or a press) is reported in the turn lane, never run again;
   * one that only got a line of core's (a sticker, an edit) is answered again. Never throws.
   */
  async #recover(): Promise<void> {
    let rows: Unfinished[]
    let chatId: number | null
    try {
      rows = await this.#journal.unfinished()
      chatId = (await this.#store.get()).chatId
    } catch (err) {
      this.#log.error({ err }, 'could not read the Telegram journal')
      return
    }
    if (rows.length === 0) return
    const now = this.#now().getTime()
    let again = 0
    let cut = 0
    let dropped = 0
    for (const row of rows) {
      const u = row.update
      // Something of it ran, even if its start wasn't noted: cut off, not new.
      const began = row.state === 'running' || row.ran.length > 0
      const rerun = u === null || !began ? null : rerunOf(u)
      if (u !== null && rerun === null) {
        // A press is late unless it came in under 5 minutes ago, and not while core was away.
        const backlog = row.backlog || now - row.received.getTime() > OLD_MESSAGE_MS
        again++
        await this.#take(u, backlog, true)
        continue
      }
      const chat = u === null ? undefined : chatOf(u)
      if (u === null || rerun === null || chat === undefined || chat !== chatId) {
        // Its payload is gone or unreadable, or it isn't the owner's chat (any more).
        dropped++
        await this.#finish(row.id)
        continue
      }
      cut++
      // Its album's outcome went with the memory: the rest of it, new or not, isn't read (#678).
      const group = u.message?.media_group_id
      if (group !== undefined) this.#forget(group)
      this.#enqueue(
        'turn',
        chat,
        updateKind(u),
        () => this.#dispatch.cutOff(chat, rerun, row.ran, row.id),
        0,
        row.id,
      )
    }
    const fields = { again, cutOff: cut, dropped }
    if (dropped > 0) this.#log.warn(fields, 'dropped Telegram updates it could not take in again')
    this.#log.info(fields, 'took in Telegram updates from before the start')
  }

  /**
   * Whether an update is the owner's chat's (as last read): the only ones the journal keeps.
   * While none is captured, nothing is kept, not even a /start: its text may hold the pairing
   * code, which never reaches the database (#297). A capture a crash cut off is sent again.
   */
  #ownersOrCapture(u: TgUpdate): boolean {
    const chat = chatOf(u)
    if (chat === undefined || this.#owner === null) return false
    return chat === this.#owner
  }

  /** Notes an action call against the update whose task makes it, if any (the host's watch). */
  async #noteCall(call: WatchedCall): Promise<CallEnd | null> {
    const id = this.#current.getStore()
    if (id === undefined) return null
    const at = await this.#journal.callStarted(id, {
      tool: call.action,
      label: call.label,
      writes: call.writes,
    })
    if (at === null) return null
    return (outcome) => this.#journal.callEnded(id, at, outcome)
  }

  /** Marks an update done in the journal. Never throws. */
  async #finish(id: number): Promise<void> {
    try {
      await this.#journal.finish(id)
    } catch (err) {
      this.#log.error({ id, err }, 'could not note a Telegram update as done')
    }
  }

  /** Drops old done rows from the journal. Never throws. */
  async #prune(): Promise<void> {
    const now = this.#now()
    this.#prunedAt = now.getTime()
    try {
      const gone = await this.#journal.prune(now)
      if (gone > 0) this.#log.info({ gone }, 'pruned the Telegram journal')
    } catch (err) {
      this.#log.warn({ err }, 'could not prune the Telegram journal')
    }
  }

  /** The plain reply for an update whose handling failed. Never throws. */
  async #sorry(chat: number): Promise<void> {
    await deliver(this.#client, chat, { text: FAILED_LINE }, this.#log)
  }
}

/** The chat an update came from, if it says. */
const chatOf = (u: TgUpdate): number | undefined =>
  (u.message ?? u.edited_message ?? u.callback_query?.message)?.chat.id

/**
 * What a cut-off update was, when it could have acted: a message's words, or a press. Null for
 * the rest, which only ever get a line of core's.
 */
function rerunOf(u: TgUpdate): Rerun | null {
  const m = u.message
  // A photo is run again from Telegram's copy: core never kept the bytes (#211). An album's
  // isn't, by itself (#678).
  const photo = m === undefined ? undefined : sentPhotoOf(m)
  if (photo !== undefined) {
    return m?.media_group_id === undefined
      ? { sentPhoto: photo }
      : { sentPhoto: photo, album: true }
  }
  // A voice note is never transcribed or run again by itself (#212), caption or not.
  if (m?.voice !== undefined) return { voice: true }
  const words = m === undefined ? undefined : wordsOf(m)
  if (m !== undefined && words !== undefined) {
    const quoted = quotedOf(m)
    return {
      text: words,
      ...(quoted === undefined ? {} : { quoted }),
      ...(notTypedOf(m) ? { forwarded: true as const } : {}),
    }
  }
  const q = u.callback_query
  if (q === undefined) return null
  return {
    data: q.data ?? '',
    messageId: q.message?.message_id ?? null,
    photo: q.message?.photo !== undefined,
  }
}

/** What an update is, for the log: a message's kind, `edit`, `button` or `unknown`. */
function updateKind(u: TgUpdate): string {
  if (u.message !== undefined) return kindOf(u.message)
  if (u.edited_message !== undefined) return 'edit'
  if (u.callback_query !== undefined) return 'button'
  return 'unknown'
}
