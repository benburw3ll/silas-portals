// An answer shown as it is written (#210), through Telegram's message drafts (`sendMessageDraft`:
// Bot API 9.3, open to every bot in a private chat since 9.5). A draft is a preview that Telegram
// shows for about 30 seconds and drops as soon as the bot sends a message, so the answer itself
// still goes as the reply always did (format.ts): the same words, formatting and split, and never
// a second copy to clean up.
// - Drafts are calm: at most one a second, and only once enough new text has come, or the line
//   changes. While tools run, the draft is a short line with their portals' names. While nothing
//   new comes, the shown draft is renewed before Telegram drops it.
// - A long answer goes in parts, and a draft shows the part being written.
// - Each draft gets one short try. One whose HTML Telegram can't parse goes again as plain text,
//   and the rest of the turn's drafts stay plain. A renewal that fails only ends the renewals.
//   Any other refusal (a 4xx but a 429) turns drafts off until core starts again, with one
//   warning; any other failure ends the turn's drafts. Either way the reply goes as usual.
// - The turn's signal ends them too. The reply waits for a draft in flight, so no draft lands
//   after it, unless core is stopping: then that draft is dropped.
// Logs have counts and kinds, never the words.
import { randomInt } from 'node:crypto'
import { abortable, timedOut } from '../abort.ts'
import { workingLine, type TurnProgress } from '../assistant/progress.ts'
import type { Logger } from '../log.ts'
import { TelegramError, type MessageDraft, type TelegramClient } from './client.ts'
import { md2html, plain, refusedHtml, split } from './format.ts'
import { sendFailure } from './send.ts'

/** The fewest ms between two drafts. */
export const DRAFT_EVERY_MS = 1_000
/** The fewest new characters of the answer worth a new draft. */
export const DRAFT_MIN_CHARS = 40
/** While the turn works, a draft is shown again after this long, before Telegram drops it. */
export const DRAFT_REFRESH_MS = 20_000
/** A draft's one try. The reply waits at most this long for one in flight. */
export const DRAFT_TRY_MS = 5_000

/** Tests make drafts quicker. */
export interface DraftOptions {
  everyMs?: number
  minChars?: number
  refreshMs?: number
}

/** Whether this core shows drafts: one start's dispatcher holds it for every answer. */
export interface DraftSwitch {
  off: boolean
}

/** Telegram refused a draft for good: a 4xx other than a 429 (its HTML is handled apart). */
const refused = (err: unknown): boolean =>
  err instanceof TelegramError && err.code >= 400 && err.code < 500 && err.code !== 429

/** A draft to show, and what it was made from, to tell whether something new came. */
interface Draft {
  from: string
  /** The answer's text, which grows; else the line for tools at work. */
  grows: boolean
  text: string
  html: boolean
}

/** One answer's drafts in one chat. */
export class AnswerDrafts {
  readonly #client: TelegramClient
  readonly #chat: number
  readonly #log: Logger
  readonly #signal: AbortSignal
  readonly #switch: DraftSwitch
  readonly #everyMs: number
  readonly #minChars: number
  readonly #refreshMs: number
  /** One id for the answer, so each draft replaces the one before it. */
  readonly #id = randomInt(1, 2 ** 31 - 1)
  /** Aborted when core stops: a draft in flight is dropped, not waited for. */
  readonly #cut = new AbortController()
  #progress: TurnProgress | null = null
  /** What the last draft showed, and when it went. */
  #shown: { from: string; at: number } | null = null
  /** Telegram couldn't parse a draft's HTML: the rest go as plain text. */
  #plain = false
  /** A renewal failed: the shown draft isn't renewed again this turn. */
  #renew = true
  #done = false
  #sent = 0
  #flying: Promise<void> | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  readonly #onAbort = () => {
    this.#end()
    // A deadline still gets its reply after the last draft; core stopping doesn't wait.
    if (!timedOut(this.#signal)) this.#cut.abort(this.#signal.reason)
  }

  constructor(
    client: TelegramClient,
    chat: number,
    log: Logger,
    /** The turn's signal: once it aborts, no more drafts go. */
    signal: AbortSignal,
    drafts: DraftSwitch,
    opts: DraftOptions = {},
  ) {
    this.#client = client
    this.#chat = chat
    this.#log = log
    this.#signal = signal
    this.#switch = drafts
    this.#everyMs = opts.everyMs ?? DRAFT_EVERY_MS
    this.#minChars = opts.minChars ?? DRAFT_MIN_CHARS
    this.#refreshMs = opts.refreshMs ?? DRAFT_REFRESH_MS
    if (signal.aborted || drafts.off) this.#done = true
    else signal.addEventListener('abort', this.#onAbort, { once: true })
  }

  /** The turn's progress (the assistant's `onProgress`): a draft goes once one is due. */
  readonly update = (progress: TurnProgress): void => {
    if (this.#done) return
    this.#progress = progress
    this.#kick()
  }

  /**
   * Ends the drafts, and waits for one still in flight (at most DRAFT_TRY_MS, none once core is
   * stopping), so the reply goes after the last draft and Telegram drops it. Never throws.
   */
  async stop(): Promise<void> {
    this.#end()
    await this.#flying
  }

  #end(): void {
    this.#done = true
    clearTimeout(this.#timer)
    this.#signal.removeEventListener('abort', this.#onAbort)
  }

  /** What a draft would show now; null before there is anything. */
  #want(): Draft | null {
    const p = this.#progress
    if (p === null) return null
    if (p.kind === 'tools') {
      const line = workingLine(p.portals)
      return { from: line, grows: false, text: line, html: false }
    }
    const part = split(md2html(p.text)).at(-1) ?? ''
    return this.#plain
      ? { from: p.text, grows: true, text: plain(part), html: false }
      : { from: p.text, grows: true, text: part, html: true }
  }

  /** A new line, or an answer that starts over, shows at once; a growing one needs enough. */
  #worth(draft: Draft): boolean {
    const last = this.#shown?.from ?? ''
    if (draft.from === last) return false
    if (!draft.grows || !draft.from.startsWith(last)) return true
    return draft.from.length - last.length >= this.#minChars
  }

  #kick(): void {
    clearTimeout(this.#timer)
    if (this.#done || this.#flying !== null) return
    const draft = this.#want()
    if (draft === null) return
    const worth = this.#worth(draft)
    // Nothing new enough: the shown draft is only renewed, before Telegram drops it.
    if (!worth && (this.#shown === null || !this.#renew)) return
    const since = this.#shown === null ? Infinity : Date.now() - this.#shown.at
    const wait = (worth ? this.#everyMs : this.#refreshMs) - since
    if (wait > 0) {
      this.#timer = setTimeout(() => {
        this.#kick()
      }, wait)
      this.#timer.unref()
      return
    }
    this.#send(draft, !worth)
  }

  #send(draft: Draft, renewal: boolean): void {
    const before = this.#shown
    this.#shown = { from: draft.from, at: Date.now() }
    const body: MessageDraft = {
      chat_id: this.#chat,
      draft_id: this.#id,
      text: draft.text,
      ...(draft.html ? { parse_mode: 'HTML' as const } : {}),
    }
    const signal = AbortSignal.any([AbortSignal.timeout(DRAFT_TRY_MS), this.#cut.signal])
    // Async, so a client that throws at once fails like one that rejects.
    const attempt = async () => {
      await abortable(this.#client.sendMessageDraft(body, signal), signal)
    }
    this.#flying = attempt()
      .then(
        () => {
          this.#sent++
        },
        (err: unknown) => {
          this.#failed(err, draft, renewal, before)
        },
      )
      .finally(() => {
        this.#flying = null
        this.#kick()
      })
  }

  #failed(
    err: unknown,
    draft: Draft,
    renewal: boolean,
    before: { from: string; at: number } | null,
  ): void {
    // Core is stopping: the draft was dropped on purpose.
    if (this.#cut.signal.aborted) return
    const failure = { drafts: this.#sent, ...sendFailure(err) }
    if (draft.html && refusedHtml(err)) {
      // Text cut mid-way can't always be parsed: plain text from here on.
      this.#plain = true
      this.#shown = before
    } else if (renewal) {
      // The docs don't say Telegram takes the same draft twice: new text still goes.
      this.#renew = false
      this.#log.debug(failure, 'a draft could not be renewed')
    } else if (refused(err)) {
      this.#end()
      if (!this.#switch.off) {
        this.#switch.off = true
        this.#log.warn(failure, 'Telegram refused a draft: drafts are off until core restarts')
      }
    } else {
      this.#end()
      this.#log.warn(failure, 'answer drafts stopped for this answer; it goes as usual')
    }
  }
}
