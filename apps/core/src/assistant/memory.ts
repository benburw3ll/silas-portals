// The assistant's chat memory (ADR-0011): the last few questions and answers of each chat, as
// text, in `assistant_messages`. v0.1 kept them in memory and lost them on every restart. Only
// text is kept, never tool calls or thinking, so no request ever edits history that a thinking
// block was produced after. Also counts the day's questions, for the daily limit.
//
// Notes of what Silas sent outside a turn (#208, notes.ts) are rows here too, kept apart from the
// turns: a chat keeps its last `memoryTurns` questions and answers, and beside them its newest
// `memoryTurns` notes under NOTE_TTL_MS old, so a burst of alerts never deletes a turn. A read
// shares one budget between them (`memoryTurns` × 2 rows, a note being one): the last question
// and answer and the notes since always come, then the newest of the rest. Turns a burst hides
// come back once its notes expire.
//
// An answer keeps core's record of what its tools did beside it (`ran`: names and outcomes,
// never inputs or results), and the next question carries it (notes.ts). Without it Silas saw
// its own "moved" with no proof, took it back and promised to check later.
//
// A turn that read text the owner didn't type is kept with that mark (#306): its words stay in
// the conversation, so the next typed messages run only the changes their own words name.
import { AI_MODELS, type AiModel } from '@silas/sdk'
import { and, desc, eq, isNotNull, lt, ne, notInArray, or } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { assistantMessages, settings } from '../db/schema/core.ts'
import type { ToolRun } from './loop.ts'
import { NOTE_TTL_MS } from './notes.ts'
import type { LastRoute } from './route.ts'
import { isQuoteOf } from './select.ts'

export interface Remembered {
  role: 'user' | 'assistant'
  text: string
}

/** One tool call of a remembered answer: its name as Claude knows it, and what it came to. */
export type KeptRun = Pick<ToolRun, 'tool' | 'writes' | 'outcome'>

/** A row of chat memory: a question, an answer or a note of what was sent (#208). */
export interface Kept {
  id: number
  role: 'user' | 'assistant' | 'note'
  text: string
  at: Date
  /** On an answer: what its tools did, in order; absent when none ran or the row is older. */
  ran?: readonly KeptRun[]
}

const ASKS = { owner: 'assistant', key: 'asks' } as const

/** More rows than a chat ever keeps (20 turns and 20 notes at most), so a read sees them all. */
const READ_ROWS = 100

const routeKey = (channel: string, chat: string) =>
  and(eq(settings.owner, ASKS.owner), eq(settings.key, `route:${channel}:${chat}`))

const chatOf = (channel: string, chat: string) =>
  and(eq(assistantMessages.channel, channel), eq(assistantMessages.chat, chat))

const isNote = (r: { role: string }): boolean => r.role === 'note'

/** More tool calls than a turn makes (6 rounds of a few each), so a record keeps them all. */
const MAX_RUNS = 40

const OUTCOMES: ReadonlySet<unknown> = new Set(['done', 'failed', 'unsure'])

/** A stored record as a list of runs, skipping anything that isn't one. */
function keptRuns(value: unknown): KeptRun[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((r: unknown): KeptRun[] => {
    if (typeof r !== 'object' || r === null) return []
    const { tool, writes, outcome } = r as Record<string, unknown>
    return typeof tool === 'string' && typeof writes === 'boolean' && OUTCOMES.has(outcome)
      ? [{ tool, writes, outcome: outcome as KeptRun['outcome'] }]
      : []
  })
}

/**
 * What a read gives of a chat (`rows` newest first), oldest first: of its last `turns` questions
 * and answers and its newest `turns` notes under NOTE_TTL_MS old, the last question and answer
 * and the notes since, then the newest of the rest, up to `turns` × 2 rows in all (only the
 * notes since the last turn may pass it, with one turn). An answer whose question didn't make it
 * goes too, so memory starts on a question.
 */
export function keptRows(rows: readonly Kept[], turns: number, now: Date): Kept[] {
  if (turns <= 0) return []
  const said = rows.filter((r) => !isNote(r)).slice(0, turns * 2)
  const notes = rows
    .filter((r) => isNote(r) && now.getTime() - r.at.getTime() < NOTE_TTL_MS)
    .slice(0, turns)
  const live = [...said, ...notes].sort((a, b) => b.id - a.id)
  const answer = said.find((r) => r.role === 'assistant')
  const since = answer?.id ?? 0
  // What a follow-up refers to: the last question and answer, and what was sent after them.
  const kept = new Set(notes.filter((r) => r.id > since).map((r) => r.id))
  if (answer !== undefined) {
    kept.add(answer.id)
    // A question and its answer are written together, one id apart.
    if (said.some((r) => r.id === answer.id - 1 && r.role === 'user')) kept.add(answer.id - 1)
  }
  for (const r of live) {
    if (kept.size >= turns * 2) break
    kept.add(r.id)
  }
  const chosen = live.filter((r) => kept.has(r.id)).reverse()
  return chosen.filter((r, i) => {
    const before = chosen[i - 1]
    return r.role !== 'assistant' || (before?.role === 'user' && before.id === r.id - 1)
  })
}

export class ChatMemory {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** A chat's rows, newest first. */
  async #rows(channel: string, chat: string): Promise<Kept[]> {
    const rows = await this.#db.orm
      .select({
        id: assistantMessages.id,
        role: assistantMessages.role,
        text: assistantMessages.text,
        at: assistantMessages.at,
        ran: assistantMessages.ran,
      })
      .from(assistantMessages)
      .where(chatOf(channel, chat))
      .orderBy(desc(assistantMessages.id))
      .limit(READ_ROWS)
    return rows.map(({ ran, ...r }) => {
      const kept = keptRuns(ran)
      return { ...r, at: new Date(r.at), ...(kept.length === 0 ? {} : { ran: kept }) }
    })
  }

  /**
   * Whether the chat keeps a turn that read text the owner didn't type (#306) from under
   * `recentMs` before `now` (#1181): the follow-up to it, not the next day. Asked of every
   * question and answer it stores, not only those a read shows now: one a burst of notes hides
   * comes back, and its words may be in a later answer meanwhile. A turn stamped after `now` (the
   * clock went back) counts as recent, so a clock change never lifts the hold early.
   */
  async holdsOutside(channel: string, chat: string, now: Date, recentMs: number): Promise<boolean> {
    const rows = await this.#db.orm
      .select({ at: assistantMessages.at })
      .from(assistantMessages)
      .where(and(chatOf(channel, chat), eq(assistantMessages.outside, true)))
    return rows.some((r) => now.getTime() - new Date(r.at).getTime() < recentMs)
  }

  /**
   * The chat's memory, oldest first: its last `turns` questions and answers, with the notes of
   * what was sent between them (#208), which share their budget.
   */
  async recent(channel: string, chat: string, turns: number, now = new Date()): Promise<Kept[]> {
    if (turns <= 0) return []
    return keptRows(await this.#rows(channel, chat), turns, now)
  }

  /**
   * Keeps one question and its answer, with the portals the turn used (#140) and what its tools
   * did, then forgets all but the last `turns` of the chat's questions and answers. Notes are
   * left alone. `outside`: the turn read text the owner didn't type (#306), kept with both rows.
   */
  async remember(
    channel: string,
    chat: string,
    question: string,
    answer: string,
    turns: number,
    at: Date,
    portals: readonly string[] = [],
    ran: readonly KeptRun[] = [],
    outside = false,
  ): Promise<void> {
    const where = and(chatOf(channel, chat), ne(assistantMessages.role, 'note'))
    const iso = at.toISOString()
    const runs = ran
      .slice(0, MAX_RUNS)
      .map(({ tool, writes, outcome }) => ({ tool, writes, outcome }))
    const flag = outside ? true : null
    await this.#db.orm.insert(assistantMessages).values([
      { channel, chat, role: 'user', text: question, at: iso, outside: flag },
      {
        channel,
        chat,
        role: 'assistant',
        text: answer,
        at: iso,
        portals: portals.length === 0 ? null : [...portals],
        ran: runs.length === 0 ? null : runs,
        outside: flag,
      },
    ])
    // The trim is safe to repeat, so it needs no transaction with the insert.
    const keep = this.#db.orm
      .select({ id: assistantMessages.id })
      .from(assistantMessages)
      .where(where)
      .orderBy(desc(assistantMessages.id))
      .limit(Math.max(0, turns) * 2)
    await this.#db.orm
      .delete(assistantMessages)
      .where(and(where, notInArray(assistantMessages.id, keep)))
  }

  /**
   * Keeps a note of what was sent to the chat outside a turn (#208), with the portal that sent
   * it (for a follow-up's tools, #140), then forgets notes past NOTE_TTL_MS and all but the
   * newest `turns`. Questions and answers are left alone.
   */
  async note(
    channel: string,
    chat: string,
    text: string,
    turns: number,
    at: Date,
    portal: string | null = null,
  ): Promise<void> {
    if (turns <= 0) return
    const where = and(chatOf(channel, chat), eq(assistantMessages.role, 'note'))
    await this.#db.orm.insert(assistantMessages).values({
      channel,
      chat,
      role: 'note',
      text,
      at: at.toISOString(),
      portals: portal === null ? null : [portal],
    })
    const newest = this.#db.orm
      .select({ id: assistantMessages.id })
      .from(assistantMessages)
      .where(where)
      .orderBy(desc(assistantMessages.id))
      .limit(turns)
    // ISO times in UTC compare as text.
    const expired = new Date(at.getTime() - NOTE_TTL_MS).toISOString()
    await this.#db.orm
      .delete(assistantMessages)
      .where(
        and(where, or(lt(assistantMessages.at, expired), notInArray(assistantMessages.id, newest))),
      )
  }

  /**
   * The portals a follow-up keeps (#140): those the chat's last turn left, if it was under
   * `recentMs` before `now`, with those of every note (#208: an alert) under `recentMs` old,
   * before that turn or since it (#1116). A last turn that left none (`[]`) keeps meaning every
   * portal, unless a portal sent something since: then those. Null when nothing is that recent.
   * Never sent to Claude.
   */
  async followUp(
    channel: string,
    chat: string,
    now: Date,
    recentMs: number,
  ): Promise<string[] | null> {
    const rows = await this.#db.orm
      .select({
        role: assistantMessages.role,
        portals: assistantMessages.portals,
        at: assistantMessages.at,
      })
      .from(assistantMessages)
      .where(
        and(
          chatOf(channel, chat),
          or(
            eq(assistantMessages.role, 'assistant'),
            and(eq(assistantMessages.role, 'note'), isNotNull(assistantMessages.portals)),
          ),
        ),
      )
      .orderBy(desc(assistantMessages.id))
      .limit(READ_ROWS)
    const recent = (at: string) => {
      const ago = now.getTime() - new Date(at).getTime()
      return ago >= 0 && ago < recentMs
    }
    const ids = (p: unknown): string[] =>
      Array.isArray(p) ? p.filter((x): x is string => typeof x === 'string') : []
    // What portals sent under `recentMs` ago (#1116: an alert), after the last turn or before it,
    // and what that turn left, when it is that recent too.
    const after = new Set<string>()
    const before = new Set<string>()
    let last: string[] | null = null
    for (const row of rows) {
      if (!recent(row.at)) break
      if (isNote(row)) {
        for (const id of ids(row.portals)) (last === null ? after : before).add(id)
        continue
      }
      last ??= ids(row.portals)
    }
    if (last === null) return after.size === 0 ? null : [...after]
    // A turn that left none means every portal, unless a portal sent something since.
    if (last.length === 0) return [...after]
    return [...new Set([...last, ...after, ...before])]
  }

  /**
   * The portals of the message a reply quotes, when the chat still keeps it: a note's sender
   * (under NOTE_TTL_MS old) or the portals an answer used. The newest such row the quote matches
   * (`isQuoteOf`), or none. No AI.
   */
  async quotedFrom(channel: string, chat: string, quoted: string, now: Date): Promise<string[]> {
    const rows = await this.#db.orm
      .select({
        role: assistantMessages.role,
        text: assistantMessages.text,
        portals: assistantMessages.portals,
        at: assistantMessages.at,
      })
      .from(assistantMessages)
      .where(
        and(
          chatOf(channel, chat),
          ne(assistantMessages.role, 'user'),
          isNotNull(assistantMessages.portals),
        ),
      )
      .orderBy(desc(assistantMessages.id))
      .limit(READ_ROWS)
    for (const row of rows) {
      if (isNote(row) && now.getTime() - new Date(row.at).getTime() >= NOTE_TTL_MS) continue
      if (!isQuoteOf(row.text, quoted)) continue
      const ids = row.portals
      return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
    }
    return []
  }

  /** Forgets a chat (/reset), its notes too, and the model its last turn ran on. */
  async clear(channel: string, chat: string): Promise<void> {
    await this.#db.orm.delete(assistantMessages).where(chatOf(channel, chat))
    await this.#db.orm.delete(settings).where(routeKey(channel, chat))
  }

  /**
   * The model a chat's last counted turn ran on and when it ended (#139, stickiness). Kept
   * beside the chat's text, never sent to Claude.
   */
  async lastRoute(channel: string, chat: string): Promise<LastRoute | null> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(routeKey(channel, chat))
    const v = row?.value as { model?: unknown; at?: unknown } | undefined
    if (!AI_MODELS.includes(v?.model as AiModel) || typeof v?.at !== 'string') return null
    const at = new Date(v.at)
    return Number.isNaN(at.getTime()) ? null : { model: v.model as AiModel, at }
  }

  async setLastRoute(channel: string, chat: string, model: AiModel, at: Date): Promise<void> {
    const value = { model, at: at.toISOString() }
    const updatedAt = value.at
    await this.#db.orm
      .insert(settings)
      .values({ owner: ASKS.owner, key: `route:${channel}:${chat}`, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
  }

  /** How many questions were answered on the owner's `day`, across every channel. */
  async asked(day: string): Promise<number> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, ASKS.owner), eq(settings.key, ASKS.key)))
    const v = row?.value as { day?: unknown; n?: unknown } | undefined
    return v?.day === day && typeof v.n === 'number' ? v.n : 0
  }

  /** Counts one answered question on the owner's `day`. */
  async countAsk(day: string, at: Date): Promise<number> {
    const n = (await this.asked(day)) + 1
    const value = { day, n }
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ ...ASKS, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
    return n
  }
}
