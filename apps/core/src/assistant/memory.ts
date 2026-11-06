// The assistant's chat memory (ADR-0011): the last few questions and answers of each chat, as
// text, in `assistant_messages`. v0.1 kept them in memory and lost them on every restart. Only
// text is kept, never tool calls or thinking, so no request ever edits history that a thinking
// block was produced after. Also counts the day's questions, for the daily limit.
import { AI_MODELS, type AiModel } from '@silas/sdk'
import { and, desc, eq, notInArray } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { assistantMessages, settings } from '../db/schema/core.ts'
import type { LastRoute } from './route.ts'

export interface Remembered {
  role: 'user' | 'assistant'
  text: string
}

const ASKS = { owner: 'assistant', key: 'asks' } as const

const routeKey = (channel: string, chat: string) =>
  and(eq(settings.owner, ASKS.owner), eq(settings.key, `route:${channel}:${chat}`))

export class ChatMemory {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** The last `turns` questions and answers of a chat, oldest first. */
  async recent(channel: string, chat: string, turns: number): Promise<Remembered[]> {
    if (turns <= 0) return []
    const rows = await this.#db.orm
      .select({ role: assistantMessages.role, text: assistantMessages.text })
      .from(assistantMessages)
      .where(and(eq(assistantMessages.channel, channel), eq(assistantMessages.chat, chat)))
      .orderBy(desc(assistantMessages.id))
      .limit(turns * 2)
    const oldestFirst = rows.reverse()
    // A trim never splits a pair, but start on a question to be sure.
    return oldestFirst[0]?.role === 'assistant' ? oldestFirst.slice(1) : oldestFirst
  }

  /**
   * Keeps one question and its answer, with the portals the turn used (#140), then forgets all
   * but the last `turns` of the chat.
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
    const where = and(eq(assistantMessages.channel, channel), eq(assistantMessages.chat, chat))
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
   * The portals a chat's last remembered turn left for a follow-up, and when it was asked (#140):
   * none (`[]`) when it left none. Null when the chat has no turn. Never sent to Claude.
   */
  async lastPortals(channel: string, chat: string): Promise<{ ids: string[]; at: Date } | null> {
    const [row] = await this.#db.orm
      .select({ portals: assistantMessages.portals, at: assistantMessages.at })
      .from(assistantMessages)
      .where(
        and(
          eq(assistantMessages.channel, channel),
          eq(assistantMessages.chat, chat),
          eq(assistantMessages.role, 'assistant'),
        ),
      )
      .orderBy(desc(assistantMessages.id))
      .limit(1)
    const ids = Array.isArray(row?.portals) ? row.portals.filter((p) => typeof p === 'string') : []
    const at = new Date(row?.at ?? Number.NaN)
    return Number.isNaN(at.getTime()) ? null : { ids, at }
  }

  /** Forgets a chat (/reset), and the model its last turn ran on. */
  async clear(channel: string, chat: string): Promise<void> {
    await this.#db.orm
      .delete(assistantMessages)
      .where(and(eq(assistantMessages.channel, channel), eq(assistantMessages.chat, chat)))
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
