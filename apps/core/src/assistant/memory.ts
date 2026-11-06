// The assistant's chat memory (ADR-0011): the last few questions and answers of each chat, as
// text, in `assistant_messages`. v0.1 kept them in memory and lost them on every restart. Only
// text is kept, never tool calls or thinking, so no request ever edits history that a thinking
// block was produced after. Also counts the day's questions, for the daily limit.
//
// Notes of what Silas sent outside a turn (#208, notes.ts) are rows here too. They count toward
// the limit (`memoryTurns` × 2 rows, a note being one), never push out the chat's last question
// and answer, and drop out after NOTE_TTL_MS. Every write trims the chat to what a read would
// give, so a chat holds at most the limit's rows.
import { AI_MODELS, type AiModel } from '@silas/sdk'
import { and, desc, eq, isNotNull, lte, notInArray, or } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { assistantMessages, settings } from '../db/schema/core.ts'
import { NOTE_TTL_MS } from './notes.ts'
import type { LastRoute } from './route.ts'

export interface Remembered {
  role: 'user' | 'assistant'
  text: string
}

/** A row of chat memory: a question, an answer or a note of what was sent (#208). */
export interface Kept {
  id: number
  role: 'user' | 'assistant' | 'note'
  text: string
  at: Date
}

const ASKS = { owner: 'assistant', key: 'asks' } as const

/** More rows than a chat ever keeps (20 turns at most), so a read sees the whole chat. */
const READ_ROWS = 100

const routeKey = (channel: string, chat: string) =>
  and(eq(settings.owner, ASKS.owner), eq(settings.key, `route:${channel}:${chat}`))

const chatOf = (channel: string, chat: string) =>
  and(eq(assistantMessages.channel, channel), eq(assistantMessages.chat, chat))

/**
 * What chat memory keeps of a chat (`rows` newest first), oldest first: notes under NOTE_TTL_MS
 * old, the last question and answer whatever came after them, then the newest rows up to
 * `budget`. An answer whose question didn't make it goes too, so memory starts on a question.
 */
export function keptRows(rows: readonly Kept[], budget: number, now: Date): Kept[] {
  if (budget <= 0) return []
  const live = rows.filter((r) => r.role !== 'note' || now.getTime() - r.at.getTime() < NOTE_TTL_MS)
  const answer = live.find((r) => r.role === 'assistant')
  const kept = new Set<number>()
  if (answer !== undefined) {
    kept.add(answer.id)
    // A question and its answer are written together, one id apart.
    if (live.some((r) => r.id === answer.id - 1 && r.role === 'user')) kept.add(answer.id - 1)
  }
  for (const r of live) {
    if (kept.size >= budget) break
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
      })
      .from(assistantMessages)
      .where(chatOf(channel, chat))
      .orderBy(desc(assistantMessages.id))
      .limit(READ_ROWS)
    return rows.map((r) => ({ ...r, at: new Date(r.at) }))
  }

  /**
   * The chat's memory, oldest first: its last `turns` questions and answers, with the notes of
   * what was sent between them (#208), which count toward the limit.
   */
  async recent(channel: string, chat: string, turns: number, now = new Date()): Promise<Kept[]> {
    if (turns <= 0) return []
    return keptRows(await this.#rows(channel, chat), turns * 2, now)
  }

  /**
   * Keeps one question and its answer, with the portals the turn used (#140), then forgets what
   * a read of the last `turns` would leave out.
   */
  async remember(
    channel: string,
    chat: string,
    question: string,
    answer: string,
    turns: number,
    at: Date,
    portals: readonly string[] = [],
  ): Promise<void> {
    const iso = at.toISOString()
    await this.#db.orm.insert(assistantMessages).values([
      { channel, chat, role: 'user', text: question, at: iso },
      {
        channel,
        chat,
        role: 'assistant',
        text: answer,
        at: iso,
        portals: portals.length === 0 ? null : [...portals],
      },
    ])
    await this.#trim(channel, chat, turns, at)
  }

  /**
   * Keeps a note of what was sent to the chat outside a turn (#208), with the portal that sent
   * it (for a follow-up's tools, #140), then trims the chat as `remember` does.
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
    await this.#db.orm.insert(assistantMessages).values({
      channel,
      chat,
      role: 'note',
      text,
      at: at.toISOString(),
      portals: portal === null ? null : [portal],
    })
    await this.#trim(channel, chat, turns, at)
  }

  /**
   * Forgets what a read would leave out. Only rows it read: one written meanwhile stays. Safe to
   * repeat, so it needs no transaction with the insert.
   */
  async #trim(channel: string, chat: string, turns: number, at: Date): Promise<void> {
    const rows = await this.#rows(channel, chat)
    const newest = rows[0]?.id
    if (newest === undefined) return
    const keep = keptRows(rows, Math.max(0, turns) * 2, at).map((r) => r.id)
    await this.#db.orm
      .delete(assistantMessages)
      .where(
        and(
          chatOf(channel, chat),
          lte(assistantMessages.id, newest),
          notInArray(assistantMessages.id, keep),
        ),
      )
  }

  /**
   * The portals a chat's last remembered turn, or a later note of what a portal sent (#208), left
   * for a follow-up, and when (#140): none (`[]`) when a turn left none. Null when the chat has
   * neither. Never sent to Claude.
   */
  async lastPortals(channel: string, chat: string): Promise<{ ids: string[]; at: Date } | null> {
    const [row] = await this.#db.orm
      .select({ portals: assistantMessages.portals, at: assistantMessages.at })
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
      .limit(1)
    const ids = Array.isArray(row?.portals) ? row.portals.filter((p) => typeof p === 'string') : []
    const at = new Date(row?.at ?? Number.NaN)
    return Number.isNaN(at.getTime()) ? null : { ids, at }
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
