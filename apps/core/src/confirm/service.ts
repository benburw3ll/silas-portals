// Core asks before it acts (#86): a question in the chat with buttons, whose answer runs once, on
// the owner's press. Each kind (an old message's held tool calls, an old command) registers what
// its buttons do; the question's row keeps the kind's payload in the database, and the buttons
// carry only "wc:<id>:<button>". Like alerts' (ADR-0015), the message is edited on a press, so
// its buttons go. A press after its time (30 minutes unless the kind says) answers "That has
// expired." and does nothing. #143's `ask` autonomy and #148's proposals reuse it with kinds and
// buttons of their own.
//
// Logs hold ids, kinds, buttons and outcomes, never a payload.
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import {
  TelegramError,
  type Button,
  type TelegramClient,
  type TgMessage,
} from '../telegram/client.ts'
import { deliver, plain } from '../telegram/format.ts'
import { CONFIRM_TTL_MS, ConfirmStore } from './store.ts'

/** Button data of core's questions: "wc:<row id>:<button>". */
export const CONFIRM_CALLBACK = 'wc:'
/** The button every kind may have: it ends the question and runs nothing. */
export const CANCEL = 'cancel'
export const RUN = 'run'

export const EXPIRED_LINE = 'That has expired.'
export const CANCELLED_LINE = '✖ Cancelled. Nothing ran.'
export const REPLACED_LINE = 'That list has changed since. Use the buttons under the newest one.'

export interface ConfirmButton {
  /** Lowercase letters only: it goes into the button's data. */
  id: string
  text: string
}

export const RUN_OR_CANCEL: readonly ConfirmButton[] = [
  { id: RUN, text: '▶ Run' },
  { id: CANCEL, text: '✖ Cancel' },
]

/** An answer that leaves buttons under it: a message with several questions (#110). */
export interface AnswerWithButtons {
  html: string
  buttons: Button[][]
}

/**
 * What a kind does when one of its buttons (not Cancel) is pressed, once, on a row this press
 * claimed. Answers the HTML that replaces the question, with the buttons that stay, if any do.
 */
export type ConfirmHandler = (
  payload: unknown,
  button: string,
  /** `id`: the question's row (#1200: a plan's Save keeps its answer on the turns that joined it). */
  ctx: { chat: number; signal: AbortSignal; id?: number },
) => Promise<string | AnswerWithButtons>

interface Kind {
  handler: ConfirmHandler
  buttons: readonly ConfirmButton[]
  /** How long a press counts; CONFIRM_TTL_MS unless the kind says. */
  ttlMs: number
  /** How the hub shows a question of this kind; set only for kinds the hub may list and press. */
  describe: ((payload: unknown) => ConfirmDescription | Promise<ConfirmDescription>) | null
  /**
   * Whether a question of this kind is this chat's to press (ADR-0050: a plan belongs to one
   * chat). Asked before the row is claimed, so a press from another chat changes nothing.
   */
  mine: ((payload: unknown, chat: number) => boolean) | null
  /** Told of a Cancel press on a row it claimed (#515); never on an expired question. */
  cancelled: ((payload: unknown, chat: number, id: number) => Promise<unknown>) | null
  /** Whether a press made while core was away still counts, instead of being asked again. */
  late: boolean
  /** Whether its message holds other questions too: only its own answer may replace the text. */
  shared: boolean
}

/** A question as the hub lists it (#290): a title and its change in one line. */
export interface ConfirmDescription {
  title: string
  change: string
}

/** A pending question of a hub kind (#290). */
export interface PendingConfirm extends ConfirmDescription {
  id: number
  kind: string
  created: string
  expires: string
}

/** Why a hub press ran nothing (#290). */
export class ConfirmPressError extends Error {
  override name = 'ConfirmPressError'
  readonly code: 'unknown_confirm' | 'expired' | 'not_pending' | 'unknown_button'
  constructor(code: ConfirmPressError['code']) {
    super(code)
    this.code = code
  }
}

const PRESS = /^wc:(\d{1,12}):([a-z]{1,16})$/

export interface ConfirmDeps {
  db: Db
  client: TelegramClient
  log: Logger
  now?: () => Date
  /** The owner's Telegram chat, for a hub press's handler; 0 while none is known. */
  owner?: () => Promise<number | null>
}

export class ConfirmService {
  readonly #store: ConfirmStore
  readonly #client: TelegramClient
  readonly #log: Logger
  readonly #now: () => Date
  readonly #kinds = new Map<string, Kind>()
  readonly #owner: () => Promise<number | null>

  constructor(deps: ConfirmDeps) {
    this.#owner = deps.owner ?? (() => Promise.resolve(null))
    this.#store = new ConfirmStore(deps.db)
    this.#client = deps.client
    this.#log = deps.log.child({ component: 'confirm' })
    this.#now = deps.now ?? (() => new Date())
  }

  /**
   * Registers a kind: what its buttons are, what a press of one does, and how long a press
   * counts (30 minutes unless `ttlMs` says; a proposal's lasts its 7 days, #148).
   */
  on(
    kind: string,
    handler: ConfirmHandler,
    buttons: readonly ConfirmButton[] = RUN_OR_CANCEL,
    /**
     * `hub`: how the hub lists a question of this kind (#290). Only a kind that gives it can be
     * listed and pressed from the hub; the others (an old command's, held calls) can't.
     */
    opts: {
      ttlMs?: number
      hub?: (payload: unknown) => ConfirmDescription | Promise<ConfirmDescription>
      /**
       * Called after a Cancel press claimed a question of this kind (#515). A text it answers
       * replaces the question in place of CANCELLED_LINE (a plan whose first change already ran).
       */
      cancelled?: (payload: unknown, chat: number, id: number) => Promise<unknown>
      /**
       * Whether a question is this chat's to press; one that isn't is answered "That button no
       * longer works." before anything is claimed, Cancel too. Without it, any chat core answers.
       */
      mine?: (payload: unknown, chat: number) => boolean
      /**
       * A press made while core was away runs, instead of being asked again (#110): only for a
       * kind whose buttons do the same thing whenever they are pressed.
       */
      late?: boolean
      /**
       * Its message holds other questions too (#110), so a press that has expired or went wrong is
       * answered in a message of its own, and the questions stand.
       */
      shared?: boolean
    } = {},
  ) {
    this.#kinds.set(kind, {
      handler,
      buttons,
      ttlMs: opts.ttlMs ?? CONFIRM_TTL_MS,
      describe: opts.hub ?? null,
      cancelled: opts.cancelled ?? null,
      mine: opts.mine ?? null,
      late: opts.late === true,
      shared: opts.shared === true,
    })
  }

  /**
   * Stores a question of a registered kind and answers the buttons for the message that asks
   * it. The 30 minutes start now: the message goes out right after. `reuse`: the same question
   * still pending (same kind and payload) is asked again with its own buttons, not a second one.
   */
  async ask(
    kind: string,
    payload: unknown,
    /** `ttlMs`: this question's own time, in place of the kind's. */
    opts: { reuse?: boolean; ttlMs?: number } = {},
  ): Promise<Button[][]> {
    return (await this.question(kind, payload, opts)).buttons
  }

  /** As `ask`, with the question's id too (#290: a tool hands it to the door that asked). */
  async question(
    kind: string,
    payload: unknown,
    opts: { reuse?: boolean; ttlMs?: number } = {},
  ): Promise<{ id: number; buttons: Button[][] }> {
    const k = this.#kinds.get(kind)
    if (k === undefined) throw new Error(`no confirm kind "${kind}"`)
    const now = this.#now()
    const open = opts.reuse === true ? await this.#store.pending(kind, payload, now) : undefined
    if (open !== undefined) {
      this.#log.info({ id: open, kind }, 'asked the owner again')
      return { id: open, buttons: buttonsFor(open, k.buttons) }
    }
    await this.prune()
    const id = await this.#store.create(kind, payload, now, opts.ttlMs ?? k.ttlMs)
    this.#log.info({ id, kind }, 'asked the owner')
    return { id, buttons: buttonsFor(id, k.buttons) }
  }

  /**
   * The buttons of a registered kind for a row made elsewhere (ADR-0050: a plan's row, which the
   * plan engine stores and replaces), for the message that shows it.
   */
  buttons(kind: string, id: number, only?: readonly string[]): Button[][] {
    const k = this.#kinds.get(kind)
    if (k === undefined) throw new Error(`no confirm kind "${kind}"`)
    return buttonsFor(
      id,
      only === undefined ? k.buttons : k.buttons.filter((b) => only.includes(b.id)),
    )
  }

  /** Whether a row is `chat`'s to press: its kind says, and a kind that doesn't lets any chat. */
  #mine(kind: Kind | undefined, payload: string, chat: number): boolean {
    if (kind === undefined || kind.mine === null) return true
    try {
      return kind.mine(JSON.parse(payload) as unknown, chat)
    } catch {
      return false
    }
  }

  /** The pending questions the hub may list (#290): of kinds registered with `hub`. */
  async pendingForHub(): Promise<PendingConfirm[]> {
    const kinds = [...this.#kinds].filter(([, k]) => k.describe !== null).map(([name]) => name)
    const rows = await this.#store.pendingOf(kinds, this.#now())
    // Each described at once: a kind that reads the engine (an automation's change) waits alone.
    return await Promise.all(
      rows.map(async (r) => {
        const describe = this.#kinds.get(r.kind)?.describe
        let d: ConfirmDescription = { title: r.kind, change: '' }
        try {
          d = (await describe?.(JSON.parse(r.payload) as unknown)) ?? d
        } catch (err) {
          // One bad row never hides the others.
          this.#log.warn(
            { id: r.id, kind: r.kind, error: (err as Error).name },
            'a question could not be described',
          )
        }
        return { id: r.id, kind: r.kind, created: r.created, expires: r.expires, ...d }
      }),
    )
  }

  /**
   * A press from the hub (#290, admins only): the same claim and handler as a Telegram press,
   * for kinds registered with `hub` only, so the hub can't run an old command or held calls.
   * Answers the handler's text; nothing is edited. Throws ConfirmPressError when nothing ran.
   */
  async pressFromHub(id: number, button: string, signal: AbortSignal): Promise<string> {
    const found = await this.#store.byId(id)
    const kind = found === undefined ? undefined : this.#kinds.get(found.kind)
    if (found === undefined || kind === undefined || kind.describe === null) {
      throw new ConfirmPressError('unknown_confirm')
    }
    if (button !== CANCEL && !kind.buttons.some((b) => b.id === button)) {
      throw new ConfirmPressError('unknown_button')
    }
    const now = this.#now()
    const row = await this.#store.claim(id, button === CANCEL ? 'cancelled' : 'done', now)
    if (row === undefined) {
      const again = await this.#store.byId(id)
      throw new ConfirmPressError(again?.state === 'pending' ? 'expired' : 'not_pending')
    }
    const fields = { id, kind: row.kind, button, via: 'hub' }
    if (button === CANCEL) {
      this.#log.info(fields, 'question cancelled')
      const owner = (await this.#owner()) ?? 0
      return (await this.#cancelled(kind, row.payload, owner, row.id)) ?? CANCELLED_LINE
    }
    const chat = (await this.#owner()) ?? 0
    try {
      const said = await kind.handler(JSON.parse(row.payload) as unknown, button, {
        chat,
        signal,
        id: row.id,
      })
      this.#log.info({ ...fields, ok: true }, 'question answered')
      // The hub shows words, not Telegram's HTML.
      return plain(typeof said === 'string' ? said : said.html)
    } catch (err) {
      this.#log.error({ ...fields, err }, 'a question button failed')
      return "⚠️ Something went wrong. The details are in core's log."
    }
  }

  /**
   * A press of a "wc:" button in the owner's chat. The row is claimed before anything runs, so
   * a second press, or one racing it, finds it answered. A press made while core was away
   * (`late`) runs nothing: the question is asked again, unless it was Cancel.
   */
  async press(
    chat: number,
    message: TgMessage | undefined,
    data: string,
    signal: AbortSignal,
    late = false,
  ): Promise<void> {
    const t0 = performance.now()
    const m = PRESS.exec(data)
    if (m === null) {
      this.#log.info({}, 'a question button had nothing to answer')
      await this.#edit(chat, message, EXPIRED_LINE)
      return
    }
    const id = Number(m[1])
    const button = m[2] ?? ''
    const now = this.#now()
    const found = await this.#store.byId(id)
    const kind = found === undefined ? undefined : this.#kinds.get(found.kind)
    if (late && button !== CANCEL && kind?.late !== true) {
      await this.#askAgain(chat, message, id, now)
      return
    }
    if (found !== undefined && button !== CANCEL && !kind?.buttons.some((b) => b.id === button)) {
      // Not one of its kind's buttons: nothing runs, and the question stands.
      this.#log.info({ id, kind: found.kind, button }, 'an unknown question button')
      await deliver(this.#client, chat, { text: 'That button no longer works.' }, this.#log)
      return
    }
    if (found !== undefined && !this.#mine(kind, found.payload, chat)) {
      // Another chat's question (a plan of the desktop's): nothing is claimed, Cancel included.
      this.#log.info({ id, kind: found.kind, button }, "a press on another chat's question")
      await deliver(this.#client, chat, { text: 'That button no longer works.' }, this.#log)
      return
    }
    const row = await this.#store.claim(id, button === CANCEL ? 'cancelled' : 'done', now)
    if (row === undefined) {
      await this.#unclaimed(chat, message, id)
      return
    }
    const fields = { id, kind: row.kind, button, ageMs: now.getTime() - Date.parse(row.created) }
    if (button === CANCEL || kind === undefined) {
      this.#log.info(fields, 'question cancelled')
      const said =
        button === CANCEL && kind !== undefined
          ? await this.#cancelled(kind, row.payload, chat, row.id)
          : null
      await this.#edit(chat, message, said ?? CANCELLED_LINE)
      return
    }
    let said: string | AnswerWithButtons
    let ok = false
    try {
      said = await kind.handler(JSON.parse(row.payload) as unknown, button, {
        chat,
        signal,
        id: row.id,
      })
      ok = true
    } catch (err) {
      this.#log.error({ ...fields, err }, 'a question button failed')
      said = "⚠️ Something went wrong. The details are in core's log."
    }
    this.#log.info({ ...fields, ok, ms: Math.round(performance.now() - t0) }, 'question answered')
    if (typeof said === 'string') {
      if (!ok && kind.shared) await deliver(this.#client, chat, { text: said }, this.#log)
      else await this.#edit(chat, message, said)
    } else await this.#edit(chat, message, said.html, said.buttons)
  }

  /** A kind's cancel callback, on a row this press claimed. A failure is logged, never thrown. */
  async #cancelled(kind: Kind, payload: string, chat: number, id: number): Promise<string | null> {
    if (kind.cancelled === null) return null
    try {
      const said = await kind.cancelled(JSON.parse(payload) as unknown, chat, id)
      return typeof said === 'string' ? said : null
    } catch (err) {
      this.#log.error({ err }, "a question's cancel callback failed")
      return null
    }
  }

  /** Drops rows older than 7 days that have expired. Never throws. */
  async prune(): Promise<void> {
    try {
      const gone = await this.#store.prune(this.#now())
      if (gone > 0) this.#log.info({ gone }, 'pruned old questions')
    } catch (err) {
      this.#log.warn({ err }, 'could not prune old questions')
    }
  }

  /** A press that found its row gone, answered or expired. */
  async #unclaimed(chat: number, message: TgMessage | undefined, id: number): Promise<void> {
    const row = await this.#store.byId(id)
    if (row?.state === 'replaced') {
      // A plan's list that a later turn changed (ADR-0050): its newest message has the buttons.
      this.#log.info({ id, kind: row.kind, state: row.state }, 'a press on a list that changed')
      await deliver(this.#client, chat, { text: REPLACED_LINE }, this.#log)
      return
    }
    if (row?.state === 'done' || row?.state === 'cancelled') {
      // A second press, or one that raced the first: the first one answers in the message.
      this.#log.info({ id, kind: row.kind, state: row.state }, 'a question was already answered')
      const text = row.state === 'done' ? 'That already ran.' : 'That was cancelled.'
      await deliver(this.#client, chat, { text }, this.#log)
      return
    }
    this.#log.info({ id, found: row !== undefined }, 'a question expired')
    if (row !== undefined && this.#kinds.get(row.kind)?.shared === true) {
      await deliver(this.#client, chat, { text: EXPIRED_LINE }, this.#log)
      return
    }
    await this.#edit(chat, message, EXPIRED_LINE)
  }

  /** A press from while core was away: the same question again, as a new message. */
  async #askAgain(
    chat: number,
    message: TgMessage | undefined,
    id: number,
    now: Date,
  ): Promise<void> {
    const row = await this.#store.byId(id)
    const kind = row === undefined ? undefined : this.#kinds.get(row.kind)
    if (
      row === undefined ||
      kind === undefined ||
      row.state !== 'pending' ||
      row.expires <= now.toISOString()
    ) {
      await this.#unclaimed(chat, message, id)
      return
    }
    if (!this.#mine(kind, row.payload, chat)) {
      await deliver(this.#client, chat, { text: 'That button no longer works.' }, this.#log)
      return
    }
    this.#log.info({ id, kind: row.kind }, 'a press from while core was away; asking again')
    await deliver(
      this.#client,
      chat,
      {
        text: 'You pressed that while I was away, so nothing ran yet. Still want it?',
        buttons: buttonsFor(id, kind.buttons),
      },
      this.#log,
    )
  }

  /**
   * Puts the text in place of the question, which drops its buttons but those given. When there's
   * no message to edit, or the edit fails, the text goes as a message of its own.
   */
  async #edit(
    chat: number,
    message: TgMessage | undefined,
    html: string,
    buttons: Button[][] = [],
  ): Promise<void> {
    if (message !== undefined) {
      const caption = message.photo !== undefined
      const body = {
        chat_id: chat,
        message_id: message.message_id,
        text: html,
        ...(buttons.length === 0 ? {} : { reply_markup: { inline_keyboard: buttons } }),
      }
      try {
        await this.#client.editMessage({ ...body, parse_mode: 'HTML' }, caption)
        return
      } catch (err) {
        // Already the text (a proposal's message the inbox edited first, #148): nothing to do.
        if (err instanceof TelegramError && /not modified/i.test(err.message)) return
        if (err instanceof TelegramError && /parse entities/i.test(err.message)) {
          const edited = await this.#client
            .editMessage({ ...body, text: plain(html) }, caption)
            .then(
              () => true,
              () => false,
            )
          if (edited) return
        }
        this.#log.warn({ err }, 'could not edit a question; sending the answer instead')
      }
    }
    await deliver(this.#client, chat, { text: html, buttons }, this.#log)
  }
}

const buttonsFor = (id: number, buttons: readonly ConfirmButton[]): Button[][] => [
  buttons.map((b) => ({ text: b.text, callback_data: `${CONFIRM_CALLBACK}${String(id)}:${b.id}` })),
]
