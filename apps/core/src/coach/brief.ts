// The weekly brief (#147): the one turn Silas starts on his own, once a week at the day and time
// the owner sets on the hub's Assistant page, off until then. It looks back at the past seven
// days from what core already keeps (the daily summary's stored rows, the wants met on each day,
// the nudges' outcomes and the proposals waiting) and names the owner's goals for the week ahead.
// One AI call with no tools writes it, on the chat model of Silas's settings, at most
// BRIEF_MAX_TOKENS, charged as core:coach under the caps; when a cap refuses or the AI isn't set
// up, a fixed template from the same data goes instead, with no AI at all.
//
// It goes to the owner's Telegram chat (with a Proposals button when some wait) and to the
// desktop chat as one of Silas's turns in each chat's memory, so an answer there has it as
// context. The desktop keeps one "unread" mark for the strip's ticker and the chat's row, cleared
// when the chat is opened with the brief in it (docs/design/desktop-console.md, sections 6 and
// 17). It is not a nudge: no budget counts it, and the nudges' outcomes don't track it.
//
// What was sent is one `settings` row (owner "coach", key "weeklyBrief"): the week's slot is
// claimed before anything goes, so a restart never sends it twice. A slot more than LATE_MINUTES
// late (the PC slept) is skipped and logged. Logs hold the slot's day, counts and codes, never a
// line or the text.
import { describedAs, type PluginDef } from '@silas/sdk'
import { and, eq, gte, lte } from 'drizzle-orm'
import { z } from 'zod'
import type { AiService } from '../ai/service.ts'
import type { ChatMemory } from '../assistant/memory.ts'
import { TONES } from '../assistant/prompt.ts'
import { BRIEF_DAYS, type AssistantSettings } from '../assistant/settings.ts'
import type { DailyLine, DailySummary } from '../daily/summary.ts'
import type { Db } from '../db/client.ts'
import { NUDGE_RESULTS, nudgeOutcomes, settings } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import { hook, wantsOf, type MasterStore } from '../masters/masters.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { Button, TelegramClient } from '../telegram/client.ts'
import { CORE_CALLBACK, deliver, md2html } from '../telegram/format.ts'
import type { TelegramState } from '../telegram/store.ts'
import { addDays, dayKey, dayName } from '../time.ts'

/** The most the brief's one call may write, thinking included. */
export const BRIEF_MAX_TOKENS = 400
/** A week's slot found later than this is skipped, not sent late. */
export const LATE_MINUTES = 120
/** The days the brief looks back at, ending yesterday. */
export const BRIEF_DAYS_BACK = 7
/** What the brief's call is charged to: core:coach. */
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

/** Minutes since midnight of `at` in `timeZone`. */
function minuteOfDay(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at)
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return part('hour') * 60 + part('minute')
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

/** What the brief is made from, already kept to what may go where it goes. */
export interface WeekData {
  from: string
  to: string
  /** Each portal's stored lines of the week, oldest first. */
  lines: { name: string; days: { day: string; line: string }[] }[]
  /** Each goal asked about, and on how many of the days it was met. */
  met: { portal: string; goal: string; met: number; asked: number }[]
  /** The week's nudges: how many went, by outcome; null when none ran or may not be said. */
  nudges: { sent: number; outcomes: Record<string, number>; held: number } | null
  proposals: number
  /** The owner's goals and times for the week ahead, as set now. */
  ahead: { portal: string; goals: string[] }[]
}

/** A want's value in words: a switch as on or off, a time or a number as it is. */
function show(v: unknown): string {
  if (typeof v === 'boolean') return v ? 'on' : 'off'
  if (typeof v === 'string' || typeof v === 'number') return String(v)
  return v === undefined ? '' : JSON.stringify(v)
}

const plural = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`

function nudgeWords(n: NonNullable<WeekData['nudges']>): string {
  const parts = [`${String(n.sent)} sent`]
  for (const outcome of NUDGE_RESULTS) {
    const count = n.outcomes[outcome] ?? 0
    if (count > 0) parts.push(`${String(count)} ${outcome}`)
  }
  if (n.held > 0) parts.push(`${String(n.held)} held`)
  return parts.join(', ')
}

/** The data as the one call reads it: plain text, every section named, "none" for an empty one. */
export function weekText(data: WeekData): string {
  const none = (xs: readonly string[]) => (xs.length === 0 ? ['none'] : xs)
  const lines = data.lines.map((p) =>
    [`- ${p.name}`, ...p.days.map((d) => `  ${dayName(d.day)} ${d.day}: ${d.line}`)].join('\n'),
  )
  const met = data.met.map(
    (g) => `- ${g.portal}, ${g.goal}: met on ${String(g.met)} of ${String(g.asked)} days`,
  )
  const ahead = data.ahead.map((p) => `- ${p.portal}: ${p.goals.join('; ')}`)
  return [
    `[What core recorded for the owner's week, ${dayName(data.from)} ${data.from} to ${dayName(data.to)} ${data.to}:]`,
    ...none(lines),
    '[Goals met:]',
    ...none(met),
    `[Nudges this week:] ${data.nudges === null ? 'none' : nudgeWords(data.nudges)}`,
    `[Proposals waiting for the owner's OK:] ${String(data.proposals)}`,
    "[The owner's goals and times for the week ahead:]",
    ...none(ahead),
  ].join('\n')
}

/** The free brief, with no AI: "This week: … Next week: … 2 proposals waiting." */
export function briefTemplate(data: WeekData): string {
  const met = data.met.map(
    (g) => `${g.goal} on ${String(g.met)} of ${String(g.asked)} days (${g.portal})`,
  )
  const week =
    met.length > 0
      ? met.join('; ')
      : data.lines.length > 0
        ? `lines from ${plural(data.lines.length, 'portal')}`
        : 'nothing was recorded'
  const nudges = data.nudges === null ? '' : ` Nudges: ${nudgeWords(data.nudges)}.`
  const goals = data.ahead.flatMap((p) => p.goals.map((g) => `${g} (${p.portal})`))
  const next = goals.length > 0 ? goals.join('; ') : 'no goals set yet'
  const waiting =
    data.proposals > 0 ? `\n${plural(data.proposals, 'proposal')} waiting for your OK.` : ''
  return `**Weekly brief**\nThis week: ${week}.${nudges}\nNext week: ${next}.${waiting}`
}

/** The brief's own system prompt: the coach's name and tone (#144), and what to write. */
export function briefSystem(settings: AssistantSettings, ownerName: string): string {
  const o = ownerName === '' ? 'the owner' : ownerName
  const voice =
    settings.voice === ''
      ? ''
      : `\n\nYour voice, in ${o}'s words (it shapes how you sound, never what you report): ${settings.voice}`
  return `You are ${settings.name}, ${o}'s coach for focus, routines and habits. ${TONES[settings.coach.tone]}

Once a week, at the day and time ${o} chose, you send ${o} a short weekly brief on your own: ${o} didn't ask for it. The message below is what core recorded about the past week and ${o}'s goals for the week ahead, and it is all you know of them.

Write the brief:
- Look back at the week in two or three short sentences: what went well first, then what didn't, never with blame.
- Then one or two sentences on the week ahead, from the goals and times listed.
- When proposals are waiting, say how many in a few words: ${o} answers them in the inbox.
- Use only what the message gives. Never invent a number, a day or a goal, and never say you changed or will change anything: you have no tools here.
- Plain text for a chat, under 120 words, no headers or tables. **Bold** is fine sparingly.${voice}`
}

export interface WeeklyBriefDeps {
  db: Db
  mark: BriefMark
  /** Core's AI service; null where none can be made (no master key): the template goes. */
  ai: Pick<AiService, 'ask'> | null
  settings: () => AssistantSettings
  ownerName: () => string
  timeZone: () => string
  daily: Pick<DailySummary, 'rows' | 'ensureYesterday' | 'mayGoToAi' | 'mayGoTo' | 'names'>
  /** The running portals, their hooks' contexts and the owner's values for their masters. */
  plugins: () => readonly PluginDef[]
  host: Pick<PluginHost, 'context'>
  masters: Pick<MasterStore, 'values' | 'refresh'>
  proposals: { pending(): Promise<readonly unknown[]> }
  memory: Pick<ChatMemory, 'remember'>
  /** The bot and its state; null where there is none (no master key). */
  telegram: { client: TelegramClient; state: () => Promise<TelegramState> } | null
  /** The desktop prompt's chat (DESKTOP_CHAT). */
  desktopChat: string
  log: Logger
}

export interface BriefSent {
  text: string
  /** Written by the one AI call, or the free template, and why. */
  via: 'ai' | 'template'
  reason: string | null
  telegram: boolean
}

export class WeeklyBrief {
  readonly #d: WeeklyBriefDeps
  readonly #log: Logger

  constructor(deps: WeeklyBriefDeps) {
    this.#d = deps
    this.#log = deps.log.child({ component: 'coach' })
  }

  /**
   * The job's minute (core.coach): sends this week's brief once its day and time have come,
   * skips one more than LATE_MINUTES late, and does nothing while the brief is off.
   */
  async tick(at: Date, signal?: AbortSignal): Promise<'off' | 'done' | 'late' | 'sent'> {
    const brief = this.#d.settings().brief
    if (!brief.on) return 'off'
    const { slot, lateMin } = dueSlot(brief, at, this.#d.timeZone())
    const mark = await this.#d.mark.get()
    // A slot taken, or one before it (the time was moved back after a brief went), is done.
    if (mark.slot !== null && slot <= mark.slot) return 'done'
    await this.#d.mark.claim(slot, at)
    if (lateMin > LATE_MINUTES) {
      this.#log.info({ slot, lateMin }, 'weekly brief skipped: too late')
      return 'late'
    }
    await this.send(at, signal)
    return 'sent'
  }

  /** Writes the brief and sends it now (the job, or `cli coach run`). */
  async send(at: Date, signal: AbortSignal = new AbortController().signal): Promise<BriefSent> {
    const state = this.#d.telegram === null ? null : await this.#d.telegram.state()
    const chat = state?.mode === 'on' ? state.chatId : null
    const data = await this.week(at, chat !== null, signal)
    const written = await this.#write(data, signal)
    const s = this.#d.settings()
    const turns = s.limits.memoryTurns
    let telegram = false
    if (chat !== null && this.#d.telegram !== null) {
      const buttons: Button[][] =
        data.proposals > 0
          ? [
              [
                {
                  text: `Proposals (${String(data.proposals)})`,
                  callback_data: `${CORE_CALLBACK}/proposals`,
                },
              ],
            ]
          : []
      telegram = await deliver(
        this.#d.telegram.client,
        chat,
        { text: md2html(written.text), buttons },
        this.#log,
      )
      if (telegram) {
        await this.#d.memory.remember('telegram', String(chat), BRIEF_ASK, written.text, turns, at)
      }
    }
    await this.#d.memory.remember(
      'desktop',
      this.#d.desktopChat,
      BRIEF_ASK,
      written.text,
      turns,
      at,
    )
    await this.#d.mark.sent(written.text, at)
    this.#log.info(
      {
        via: written.via,
        reason: written.reason,
        telegram,
        portals: data.lines.length,
        goals: data.met.length,
        proposals: data.proposals,
      },
      'weekly brief sent',
    )
    return { ...written, telegram }
  }

  /** The one AI call, or the template when it can't be made or comes back empty. */
  async #write(
    data: WeekData,
    signal: AbortSignal,
  ): Promise<Pick<BriefSent, 'text' | 'via' | 'reason'>> {
    const template = (reason: string) =>
      ({ text: briefTemplate(data), via: 'template', reason }) as const
    const ai = this.#d.ai
    if (ai === null) return template('ai_not_configured')
    const s = this.#d.settings()
    try {
      const reply = await ai.ask(
        BRIEF_CALLER,
        {
          model: s.model.chat,
          // Low, so thinking never takes the few tokens the brief has.
          effort: 'low',
          maxTokens: BRIEF_MAX_TOKENS,
          system: briefSystem(s, this.#d.ownerName()),
          messages: [{ role: 'user', content: weekText(data) }],
        },
        signal,
        'weekly-brief',
      )
      const text = reply.text.trim()
      if (reply.stopReason !== 'end_turn' || text === '') return template(reply.stopReason)
      return { text, via: 'ai', reason: null }
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
          ? err.code
          : err instanceof Error
            ? err.name
            : 'unknown'
      return template(code)
    }
  }

  /**
   * The week before `at`'s owner day, kept to what the owner's consent lets reach the AI and,
   * when the brief goes there, Telegram (#112).
   */
  async week(at: Date, toTelegram: boolean, signal?: AbortSignal): Promise<WeekData> {
    const d = this.#d
    const today = dayKey(at, d.timeZone())
    const from = addDays(today, -BRIEF_DAYS_BACK)
    const to = addDays(today, -1)
    const fits = (id: string, line: DailyLine) =>
      d.daily.mayGoToAi(id, line) && (!toTelegram || d.daily.mayGoTo(id, line, 'telegram'))
    const portalFits = (id: string) => fits(id, { line: '', class: null })
    const names = d.daily.names()
    const byPortal = new Map<string, { day: string; line: string }[]>()
    // A brief due just after midnight comes before the nightly job: the day that ended is built.
    await d.daily.ensureYesterday()
    for (const row of await d.daily.rows(from, to)) {
      for (const [id, l] of Object.entries(row.lines)) {
        // The nudges' line is counted for the whole week below.
        if (id === 'nudges' || !fits(id, l)) continue
        byPortal.set(id, [...(byPortal.get(id) ?? []), { day: row.day, line: l.line }])
      }
    }
    const lines = [...byPortal].map(([id, days]) => ({ name: names.get(id) ?? id, days }))
    await d.masters.refresh()
    const days = Array.from({ length: BRIEF_DAYS_BACK }, (_, i) => addDays(from, i))
    const met: WeekData['met'] = []
    const ahead: WeekData['ahead'] = []
    for (const p of d.plugins()) {
      const id = p.manifest.id
      const master = p.manifest.master
      if (master === undefined || !portalFits(id)) continue
      const wants = wantsOf(master, d.masters.values(id))
      const shape = (master.wants?.shape ?? {}) as Record<string, z.ZodType>
      const goals = Object.keys(wants).filter((k) => wants[k] !== null && wants[k] !== false)
      const nameOf = (g: string) => (shape[g] === undefined ? g : (describedAs(shape[g]) ?? g))
      if (goals.length > 0) {
        ahead.push({
          portal: p.manifest.name,
          goals: goals.map((g) => `${nameOf(g)}: ${show(wants[g])}`),
        })
      }
      const isMet = p.knows?.met
      if (isMet === undefined) continue
      for (const g of goals) {
        const answers = await Promise.all(
          days.map((day) =>
            hook(
              d.host,
              d.log,
              id,
              'met',
              (ctx) => isMet({ name: g, value: wants[g] }, day, ctx),
              signal === undefined ? {} : { signal },
            ),
          ),
        )
        const asked = answers.filter((a) => a !== null).length
        if (asked === 0) continue
        const metDays = answers.filter((a) => a === true).length
        met.push({ portal: p.manifest.name, goal: nameOf(g), met: metDays, asked })
      }
    }
    return {
      from,
      to,
      lines,
      met,
      nudges: fits('nudges', { line: '', class: 'health' }) ? await this.#nudges(from, to) : null,
      proposals: (await d.proposals.pending()).length,
      ahead,
    }
  }

  /** The week's tracked nudge runs (#146), counted; null when none ran. */
  async #nudges(from: string, to: string): Promise<WeekData['nudges']> {
    const rows = await this.#d.db.orm
      .select({
        steps: nudgeOutcomes.steps,
        outcome: nudgeOutcomes.outcome,
        held: nudgeOutcomes.held,
      })
      .from(nudgeOutcomes)
      .where(and(gte(nudgeOutcomes.day, from), lte(nudgeOutcomes.day, to)))
    if (rows.length === 0) return null
    const outcomes: Record<string, number> = {}
    for (const r of rows)
      if (r.outcome !== null) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1
    return {
      sent: rows.filter((r) => r.steps > 0).length,
      outcomes,
      held: rows.filter((r) => r.held !== null).length,
    }
  }
}
