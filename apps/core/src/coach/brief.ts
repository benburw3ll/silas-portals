// The weekly report (#147, #110): the one turn Silas starts on his own, once a week at the day and
// time the owner sets on the hub, off until then. It says only what Silas noticed by himself
// (ADR-0095, notices/): at most three things the owner hasn't been told, each with one button for
// the change that would help, when there is one, and one for Not useful. One AI call with no tools
// picks and words them, on the chat model of Silas's settings, charged as core:coach under the
// caps; an item that says more than its notice does, a cap that refuses or no key at all, and the
// notices' own plain sentences go instead. A week with nothing to tell makes no AI call and sends
// one line.
//
// It goes to the owner's Telegram chat and to the desktop chat as one of Silas's turns in each
// chat's memory, so an answer there has it as context. The desktop keeps one "unread" mark for the
// strip's ticker and the chat's row, cleared when the chat is opened with the report in it
// (docs/design/desktop-console.md, sections 6 and 17). It is not a nudge: no budget counts it, and
// the nudges' outcomes don't track it.
//
// What was sent is one `settings` row (owner "coach", key "weeklyBrief"): the week's slot is
// claimed before anything goes, so a restart never sends it twice. A slot more than LATE_MINUTES
// late (the PC slept) is skipped and logged. Logs hold the slot's day, counts and codes, never a
// line or the text.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { AiService } from '../ai/service.ts'
import type { ChatMemory } from '../assistant/memory.ts'
import { BRIEF_DAYS, type AssistantSettings } from '../assistant/settings.ts'
import type { AssistantStore } from '../assistant/store.ts'
import type { ConfirmService } from '../confirm/service.ts'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import type { Notices, NoticeView } from '../notices/service.ts'
import { Fix } from '../notices/words.ts'
import { GoalPayload } from '../proposals/kinds.ts'
import { ProposalError, type ProposalService } from '../proposals/service.ts'
import type { DecidedWhere } from '../proposals/store.ts'
import type { Button, TelegramClient } from '../telegram/client.ts'
import { deliver, esc, md2html } from '../telegram/format.ts'
import type { TelegramState } from '../telegram/store.ts'
import { addDays, dayKey, minuteOfDay } from '../time.ts'
import {
  faithful,
  MAX_ASKED,
  MAX_TOLD,
  NOTHING_LINE,
  reportSystem,
  ReportStore,
  reportText,
  reportWords,
  Written,
  type Report,
  type ReportItem,
} from './report.ts'

/** The most the report's one call may write, thinking included. */
export const BRIEF_MAX_TOKENS = 3000
/** A week's slot found later than this is skipped, not sent late. */
export const LATE_MINUTES = 120
/** What the report's call is charged to: core:coach. */
export const BRIEF_CALLER = 'coach'

/**
 * The question the brief is kept under in chat memory, so each chat holds it as one of Silas's
 * turns. No door shows it: the desktop thread leaves it out (Assistant.thread).
 */
export const BRIEF_ASK = '[Your weekly brief, sent on your own at the time the owner set.]'

const OWNER = 'coach'
const KEY = 'weeklyBrief'

const Mark = z.object({
  /** The owner day of the last week's slot taken, sent or skipped. */
  slot: z.string().nullable().catch(null),
  /** When the last brief went, and its text. */
  at: z.string().nullable().catch(null),
  text: z.string().nullable().catch(null),
  /** The desktop chat hasn't been opened since it went. */
  unread: z.boolean().catch(false),
})
export type BriefState = z.output<typeof Mark>

/** The brief's one row: the week taken, the last brief and the desktop's unread mark. */
export class BriefMark {
  readonly #db: Db
  readonly #changed: () => void

  /** `changed` hears every change of the unread mark, so the strip reads it again. */
  constructor(db: Db, changed: () => void = () => undefined) {
    this.#db = db
    this.#changed = changed
  }

  async get(): Promise<BriefState> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, OWNER), eq(settings.key, KEY)))
    return Mark.parse(row?.value ?? {})
  }

  async #write(value: BriefState, at: Date): Promise<void> {
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ owner: OWNER, key: KEY, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
  }

  /** Takes a week's slot before anything is sent: a restart mid-send never sends it twice. */
  async claim(slot: string, at: Date): Promise<void> {
    await this.#write({ ...(await this.get()), slot }, at)
  }

  /** A brief went: unread on the desktop until its chat is opened. */
  async sent(text: string, at: Date): Promise<void> {
    await this.#write({ ...(await this.get()), at: at.toISOString(), text, unread: true }, at)
    this.#changed()
  }

  /** The desktop chat was opened with the brief in it, or cleared: whether it was unread. */
  async read(at = new Date()): Promise<boolean> {
    const mark = await this.get()
    if (!mark.unread) return false
    await this.#write({ ...mark, unread: false }, at)
    this.#changed()
    return true
  }
}

const minutesOf = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/** A day's place in the week, Monday 0 to Sunday 6. */
const weekdayOf = (day: string): number => (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7

/**
 * The week's slot due at `at`: the owner day of the latest time the brief was set for that has
 * come, and how many minutes ago that was.
 */
export function dueSlot(
  brief: AssistantSettings['brief'],
  at: Date,
  timeZone: string,
): { slot: string; lateMin: number } {
  const today = dayKey(at, timeZone)
  const now = minuteOfDay(at, timeZone)
  const set = minutesOf(brief.at)
  let back = (weekdayOf(today) - BRIEF_DAYS.indexOf(brief.day) + 7) % 7
  if (back === 0 && now < set) back = 7
  return { slot: addDays(today, -back), lateMin: back * 24 * 60 + now - set }
}

/** The question under each notice of a report (#86): its change, and Not useful. */
const QUESTION = 'notice'
const FIX = 'fix'
const SKIP = 'skip'
/** The buttons work until the notice could be told again. */
const QUESTION_TTL_MS = 28 * 24 * 60 * 60_000
/** `fix`: the change its button names, so a press makes that one, whatever was found since. */
const Payload = z.object({ report: z.string(), notice: z.int(), fix: Fix.nullable() })
const SKIPPED = 'OK, not useful. I won’t bring it up again.'

export interface WeeklyBriefDeps {
  db: Db
  mark: BriefMark
  /** Core's AI service; null where none can be made (no master key): plain sentences go. */
  ai: Pick<AiService, 'askJson'> | null
  settings: Pick<AssistantStore, 'get' | 'refresh'>
  ownerName: () => string
  timeZone: () => string
  /** What Silas noticed (ADR-0095). */
  notices: Pick<Notices, 'run' | 'tellable' | 'missing' | 'view' | 'answer' | 'store'>
  proposals: Pick<ProposalService, 'propose' | 'approve' | 'reject' | 'get' | 'expireDue'>
  /** Core's questions: each notice's buttons. */
  confirms: Pick<ConfirmService, 'on' | 'question' | 'buttons'>
  memory: Pick<ChatMemory, 'remember'>
  /** The bot and its state; null where there is none (no master key). */
  telegram: { client: TelegramClient; state: () => Promise<TelegramState> } | null
  /** The desktop prompt's chat (DESKTOP_CHAT). */
  desktopChat: string
  log: Logger
  now?: () => Date
}

export interface BriefSent {
  text: string
  /** Worded by the one AI call, or plain, and why; `none`: nothing to tell, so no call. */
  via: 'ai' | 'template' | 'none'
  reason: string | null
  /** How many notices it tells. */
  told: number
  telegram: boolean
}

/** A report before it goes: each notice it tells, in the words it goes in. */
interface Drafted extends Pick<BriefSent, 'via' | 'reason'> {
  items: { notice: NoticeView; text: string }[]
  /** The one line of a week with nothing to tell. */
  nothing: string | null
}

export class WeeklyBrief {
  readonly #d: WeeklyBriefDeps
  readonly #log: Logger
  readonly #reports: ReportStore
  readonly #now: () => Date

  constructor(deps: WeeklyBriefDeps) {
    this.#d = deps
    this.#log = deps.log.child({ component: 'coach' })
    this.#reports = new ReportStore(deps.db)
    this.#now = deps.now ?? (() => new Date())
    deps.confirms.on(
      QUESTION,
      async (payload, button) => {
        const { report, notice, fix } = Payload.parse(payload)
        const done =
          button === FIX ? await this.#fixed(notice, fix) : await this.#skipped(notice, 'telegram')
        const now = this.#reports.settle(report, notice, done, this.#now())
        // A report no longer kept: the answer alone.
        if (now === null) return esc(done)
        return { html: md2html(reportWords(now.items)), buttons: this.#buttons(now) }
      },
      [
        { id: FIX, text: 'Change it' },
        { id: SKIP, text: 'Not useful' },
      ],
      // Both do the same thing whenever they are pressed, so a late press counts; and the
      // message holds the other notices, so a press that can't be answered leaves it as it is.
      { ttlMs: QUESTION_TTL_MS, late: true, shared: true },
    )
  }

  /**
   * The job's minute (core.coach): sends this week's report once its day and time have come,
   * skips one more than LATE_MINUTES late, and does nothing while the report is off.
   */
  async tick(at: Date, signal?: AbortSignal): Promise<'off' | 'done' | 'late' | 'sent'> {
    // The switch may have been set beside this core (`cli coach on`).
    await this.#d.settings.refresh()
    const { brief } = this.#d.settings.get()
    if (!brief.on) return 'off'
    const { slot, lateMin } = dueSlot(brief, at, this.#d.timeZone())
    const mark = await this.#d.mark.get()
    // A slot taken, or one before it (the time was moved back after a report went), is done.
    if (mark.slot !== null && slot <= mark.slot) return 'done'
    await this.#d.mark.claim(slot, at)
    if (lateMin > LATE_MINUTES) {
      this.#log.info({ slot, lateMin }, 'weekly report skipped: too late')
      return 'late'
    }
    await this.send(at, signal)
    return 'sent'
  }

  /** Writes the report and sends it now (the job, or `cli coach run`). */
  async send(at: Date, signal: AbortSignal = new AbortController().signal): Promise<BriefSent> {
    const chat = await this.#chat()
    const drafted = await this.#draft(at, chat !== null, signal)
    const report = await this.#report(drafted, at, chat !== null)
    const text = drafted.nothing ?? reportWords(report.items)
    const turns = this.#d.settings.get().limits.memoryTurns
    let telegram = false
    if (chat !== null && this.#d.telegram !== null) {
      telegram = await deliver(
        this.#d.telegram.client,
        chat,
        { text: md2html(text), buttons: this.#buttons(report) },
        this.#log,
      )
      if (telegram) {
        await this.#d.memory.remember('telegram', String(chat), BRIEF_ASK, text, turns, at)
      }
    }
    await this.#d.memory.remember('desktop', this.#d.desktopChat, BRIEF_ASK, text, turns, at)
    await this.#d.notices.store.told(
      report.items.map((i) => i.notice),
      at,
    )
    await this.#d.mark.sent(text, at)
    const { via, reason, items } = drafted
    this.#log.info(
      { via, reason, telegram, told: items.length, kinds: items.map((i) => i.notice.kind) },
      'weekly report sent',
    )
    return { text, via, reason, told: items.length, telegram }
  }

  /** The report as it would go now (`cli coach preview`): nothing is sent, filed or told. */
  async preview(
    at: Date,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<Omit<BriefSent, 'telegram'>> {
    const { items, nothing, via, reason } = await this.#draft(
      at,
      (await this.#chat()) !== null,
      signal,
    )
    const text =
      nothing ??
      reportWords(
        items.map(({ notice, text: t }) => ({
          text: t,
          done: `[${[...(notice.fix === null ? [] : [notice.fix.label]), 'Not useful'].join('] [')}]`,
        })),
      )
    return { text, via, reason, told: items.length }
  }

  /**
   * The owner's answer to a notice, from a door: Not useful keeps it out of every report and chat
   * and declines its fix if that still waits; null takes the answer back. False when there is no
   * such notice.
   */
  async answer(id: number, answer: 'not-useful' | null, where: DecidedWhere): Promise<boolean> {
    if (!(await this.#d.notices.answer(id, answer, this.#now()))) return false
    const filed = (await this.#d.notices.store.get(id))?.proposal ?? null
    if (answer !== null && filed !== null) {
      const row = await this.#d.proposals.get(filed)
      // Decided by another door meanwhile: that decision stands.
      if (row?.state === 'pending') {
        await this.#d.proposals.reject(filed, where).catch((err: unknown) => {
          if (!(err instanceof ProposalError)) throw err
        })
      }
    }
    return true
  }

  /** The owner's chat while the bot is on. */
  async #chat(): Promise<number | null> {
    const state = this.#d.telegram === null ? null : await this.#d.telegram.state()
    return state?.mode === 'on' ? state.chatId : null
  }

  /** Looks once more, then words the best of what the owner hasn't been told. */
  async #draft(at: Date, toTelegram: boolean, signal: AbortSignal): Promise<Drafted> {
    const { notices } = this.#d
    try {
      await notices.run(at, signal)
    } catch (err) {
      signal.throwIfAborted()
      // Last night's look still holds.
      this.#log.warn({ error: codeOf(err) }, 'could not look again before the report')
    }
    const found = (await notices.tellable(at, { toTelegram, untold: true })).slice(0, MAX_ASKED)
    if (found.length === 0) {
      const hint = await notices.missing(at, toTelegram, signal)
      const nothing = hint === null ? NOTHING_LINE : `${NOTHING_LINE} ${hint}`
      return { items: [], nothing, via: 'none', reason: null }
    }
    return { ...(await this.#write(found, signal)), nothing: null }
  }

  /** The one AI call, checked item by item; plain sentences when it can't be made or used. */
  async #write(
    found: readonly NoticeView[],
    signal: AbortSignal,
  ): Promise<Pick<Drafted, 'items' | 'via' | 'reason'>> {
    const plain = (reason: string) => ({
      items: found.slice(0, MAX_TOLD).map((notice) => ({ notice, text: notice.text })),
      via: 'template' as const,
      reason,
    })
    const ai = this.#d.ai
    if (ai === null) return plain('ai_not_configured')
    const s = this.#d.settings.get()
    try {
      const { output } = await ai.askJson(
        BRIEF_CALLER,
        Written,
        {
          model: s.model.chat,
          effort: 'medium',
          maxTokens: BRIEF_MAX_TOKENS,
          system: reportSystem(s, this.#d.ownerName()),
          messages: [{ role: 'user', content: reportText(found) }],
        },
        signal,
        'weekly-brief',
      )
      const byId = new Map(found.map((n) => [n.id, n]))
      const items: Drafted['items'] = []
      let replaced = 0
      for (const { id, text } of output.items) {
        const notice = byId.get(id)
        // One it made up, or told twice, is dropped.
        if (notice === undefined || items.length === MAX_TOLD) continue
        byId.delete(id)
        const line = text.replace(/\s+/g, ' ').trim()
        const ok = faithful(line, notice)
        if (!ok) replaced++
        items.push({ notice, text: ok ? line : notice.text })
      }
      if (replaced > 0) this.#log.info({ replaced }, 'report items went as their own sentence')
      return items.length === 0 ? plain('no_items') : { items, via: 'ai', reason: null }
    } catch (err) {
      signal.throwIfAborted()
      return plain(codeOf(err))
    }
  }

  /** Files each item's fix in the inbox, asks each item's question, and keeps the report. */
  async #report(drafted: Drafted, at: Date, toTelegram: boolean): Promise<Report> {
    const id = at.toISOString()
    const items: ReportItem[] = []
    for (const { notice, text } of drafted.items) {
      const filed = notice.fix === null ? null : await this.#file(notice, notice.fix)
      const question = toTelegram
        ? (
            await this.#d.confirms.question(QUESTION, {
              report: id,
              notice: notice.id,
              fix: filed === null ? null : notice.fix,
            } satisfies z.input<typeof Payload>)
          ).id
        : null
      const fix = filed === null ? null : (notice.fix?.label ?? null)
      // A change that can't be made has no button, so its words may not name one.
      const words = notice.fix !== null && fix === null ? notice.text : text
      items.push({ notice: notice.id, text: words, question, fix, done: null })
    }
    const report = { id, items }
    // Kept before it goes, so the quickest press finds it.
    if (items.length > 0) this.#reports.add(report, at)
    return report
  }

  /**
   * A notice's fix as a proposal (#305), filed quietly: the report carries its button, and it waits
   * in the inbox too. Its id, or null when it can't be made as things are now.
   */
  async #file(notice: NoticeView, fix: Fix): Promise<number | null> {
    if (notice.proposal !== null) {
      // One whose time is up waits no more, swept yet or not: it never stands in a new one's way.
      await this.#d.proposals.expireDue()
      const old = await this.#d.proposals.get(notice.proposal)
      const same =
        fix.kind === 'reminder' ||
        (old !== undefined && GoalPayload.parse(JSON.parse(old.payload)).value === fix.to)
      if (same && old?.state === 'pending') return old.id
    }
    try {
      const row = await this.#d.proposals.propose(
        {
          kind: fix.kind,
          portal: fix.portal,
          from: 'silas',
          title: fix.title.slice(0, 120),
          why: notice.text.slice(0, 300),
          payload:
            fix.kind === 'goal'
              ? {
                  portal: fix.portal,
                  want: fix.want,
                  value: fix.to,
                  was: fix.was,
                  goal: fix.goal.slice(0, 200),
                }
              : { nudge: fix.nudge, reminder: fix.name.slice(0, 200) },
        },
        'core',
        { quiet: true },
      )
      await this.#d.notices.store.filed(notice.id, row.id)
      return row.id
    } catch (err) {
      if (!(err instanceof ProposalError)) throw err
      this.#log.info({ notice: notice.id, code: err.code }, "a notice's change was not filed")
      return null
    }
  }

  /**
   * The press on a fix: approves the proposal of the very change its button named, filed again when
   * it has run out meanwhile.
   */
  async #fixed(id: number, fix: Fix | null): Promise<string> {
    const notice = await this.#d.notices.view(id)
    if (notice === null || fix === null) return 'Nothing to change any more.'
    const filed = await this.#file(notice, fix)
    if (filed === null) {
      const old = notice.proposal === null ? null : await this.#d.proposals.get(notice.proposal)
      // Made from the inbox meanwhile.
      if (old?.state === 'approved') return 'Already done.'
      return 'Not changed: it isn’t as it was when I wrote this.'
    }
    const row = await this.#d.proposals.approve(filed, 'telegram')
    if (row.state !== 'approved') return `Not changed: ${row.reason ?? 'it could not be made'}.`
    return fix.kind === 'goal' ? `✅ Moved to ${fix.to}.` : '✅ Switched off.'
  }

  async #skipped(id: number, where: DecidedWhere): Promise<string> {
    await this.answer(id, 'not-useful', where)
    return SKIPPED
  }

  /** The buttons still open under a report: one row per notice, numbered when there are several. */
  #buttons(report: Report): Button[][] {
    return report.items.flatMap((item, i) => {
      if (item.question === null || item.done !== null) return []
      const n = report.items.length === 1 ? '' : `${String(i + 1)} · `
      const labels: Record<string, string> = { [FIX]: item.fix ?? '', [SKIP]: 'Not useful' }
      const ids = item.fix === null ? [SKIP] : [FIX, SKIP]
      return this.#d.confirms
        .buttons(QUESTION, item.question, ids)
        .map((row) => row.map((b, j) => ({ ...b, text: `${n}${labels[ids[j] ?? ''] ?? ''}` })))
    })
  }
}

/** An error's code for a log line and the reason: never its message. */
function codeOf(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string') {
    return err.code
  }
  return err instanceof Error ? err.name : 'unknown'
}
