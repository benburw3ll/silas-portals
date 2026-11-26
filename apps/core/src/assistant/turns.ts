// The record of every Silas turn (ADR-0065), apart from chat memory (ADR-0011): what the owner
// said, the answer as the door got it, and what ran, one row a turn in `assistant_turns`. It is
// never pruned, never sent to Claude and deleted only by `forget` (`cli assistant turns forget`);
// /reset forgets chat memory, not this. A tool's input is kept only as a gist (`inputGist`): its
// keys, numbers, booleans and single words. The words stay in the database and its sealed
// backups: a log line holds ids and counts only.
import { and, desc, eq, gte, inArray, isNull, lt, notInArray, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import {
  assistantMarks,
  assistantTurns,
  type TurnHeldRow,
  type TurnRunRow,
} from '../db/schema/core.ts'

/** The most characters a gist may come to. */
export const GIST_CHARS = 80
/** The longest single word a gist keeps. */
const WORD_CHARS = 24
/** A single word a gist may keep: letters, digits and `-_.:` (an id, a day, a time). */
const WORD = /^[\p{L}\p{N}_.:-]+$/u

/** One value of a gist: a number, a boolean, a short single word, `[n]` for a list, else `…`. */
function gistValue(v: unknown): string {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '…'
  if (typeof v === 'boolean' || v === null) return String(v)
  if (typeof v === 'string') return v.length <= WORD_CHARS && WORD.test(v) ? v : '…'
  if (Array.isArray(v)) return `[${String(v.length)}]`
  return '…'
}

/**
 * A tool input as the record keeps it: its top-level keys with numbers, booleans and single words
 * of up to 24 characters (any other text, or a nested object, is `…`) and a list as `[n]`, as
 * `key=value` pairs, at most GIST_CHARS characters in all. Never the owner's sentences.
 */
export function inputGist(input: unknown): string {
  const pairs =
    typeof input === 'object' && input !== null && !Array.isArray(input)
      ? Object.entries(input).map(([k, v]) => `${gistValue(k) === k ? k : '…'}=${gistValue(v)}`)
      : input === undefined
        ? []
        : [gistValue(input)]
  let gist = ''
  for (const [i, pair] of pairs.entries()) {
    const next = gist === '' ? pair : `${gist} ${pair}`
    const last = i === pairs.length - 1
    // Room for " …" after it, unless it is the last pair.
    if (next.length > (last ? GIST_CHARS : GIST_CHARS - 2))
      return `${gist === '' ? '' : `${gist} `}…`
    gist = next
  }
  return gist
}

export type TurnRow = typeof assistantTurns.$inferSelect
/** A turn as `keep` takes it: every column but the id. */
export type NewTurn = Omit<typeof assistantTurns.$inferInsert, 'id'>
export type { TurnHeldRow, TurnRunRow }

export interface TurnQuery {
  /** The first owner day to list (YYYY-MM-DD). */
  since?: string
  chat?: string
  channel?: string
  stop?: string
  /** Only turns with a mark (#1201). */
  marked?: boolean
  /** Only turns whose held calls got this answer (#1200). */
  held?: HeldAnswer
  /** At most this many, newest first; 50 unless said. */
  limit?: number
}

/** The turns' record (ADR-0065). Every method is one statement; none calls AI. */
export class TurnHistory {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** Keeps one turn, and answers its id. */
  async keep(turn: NewTurn): Promise<number> {
    const [row] = await this.#db.orm
      .insert(assistantTurns)
      .values(turn)
      .returning({ id: assistantTurns.id })
    if (row === undefined) throw new Error('no turn id')
    return row.id
  }

  /** The turns that match, newest first. */
  async list(q: TurnQuery = {}): Promise<TurnRow[]> {
    const where: SQL[] = []
    if (q.since !== undefined) where.push(gte(assistantTurns.day, q.since))
    if (q.chat !== undefined) where.push(eq(assistantTurns.chat, q.chat))
    if (q.channel !== undefined) where.push(eq(assistantTurns.channel, q.channel))
    if (q.stop !== undefined) where.push(eq(assistantTurns.stop, q.stop))
    if (q.held !== undefined) where.push(eq(assistantTurns.heldAnswer, q.held))
    if (q.marked === true) {
      where.push(
        inArray(
          assistantTurns.id,
          this.#db.orm.select({ turn: assistantMarks.turn }).from(assistantMarks),
        ),
      )
    }
    return await this.#db.orm
      .select()
      .from(assistantTurns)
      .where(and(...where))
      .orderBy(desc(assistantTurns.id))
      .limit(q.limit ?? 50)
  }

  /** Deletes the turns of owner days before `before` (every turn when it is null): the count. */
  async forget(before: string | null): Promise<number> {
    const where = before === null ? sql`1 = 1` : lt(assistantTurns.day, before)
    const gone = await this.#db.orm
      .delete(assistantTurns)
      .where(where)
      .returning({ id: assistantTurns.id })
    // Then their marks (#1201). Should this step fail, a mark left with no turn lists nowhere and
    // goes with the next forget.
    await this.#db.orm
      .delete(assistantMarks)
      .where(
        notInArray(
          assistantMarks.turn,
          this.#db.orm.select({ id: assistantTurns.id }).from(assistantTurns),
        ),
      )
    return gone.length
  }

  /** The chat's newest turn, or null (#1201: what a correction marks). */
  async latest(channel: string, chat: string): Promise<TurnRow | null> {
    const [row] = await this.#db.orm
      .select()
      .from(assistantTurns)
      .where(and(eq(assistantTurns.channel, channel), eq(assistantTurns.chat, chat)))
      .orderBy(desc(assistantTurns.id))
      .limit(1)
    return row ?? null
  }

  /**
   * The owner's Run or Cancel on what a turn held (#1200): a word and a time on its row, the
   * first answer only. Nothing about the input.
   */
  async answered(turn: number, answer: 'run' | 'cancel', at: Date): Promise<void> {
    await this.#db.orm
      .update(assistantTurns)
      .set({ heldAnswer: answer, heldAnswerAt: at.toISOString() })
      .where(and(eq(assistantTurns.id, turn), isNull(assistantTurns.heldAnswer)))
  }

  /** What became of a plan (#1200), on every turn whose held calls joined it and has no answer. */
  async settlePlan(plan: number, answer: PlanAnswer, at: Date): Promise<void> {
    await this.#db.orm
      .update(assistantTurns)
      .set({ heldAnswer: answer, heldAnswerAt: at.toISOString() })
      .where(and(eq(assistantTurns.plan, plan), isNull(assistantTurns.heldAnswer)))
  }

  /**
   * A plan that a turn changed is stored as a new row (ADR-0050): the turns that joined the old
   * one, still unanswered, now belong to the new one, so a Save of it settles them too.
   */
  async movePlan(from: number, to: number): Promise<void> {
    await this.#db.orm
      .update(assistantTurns)
      .set({ plan: to })
      .where(and(eq(assistantTurns.plan, from), isNull(assistantTurns.heldAnswer)))
  }
}

/** What became of a plan a turn's held calls joined: Save, Cancel, or ended with its chat. */
export type PlanAnswer = 'saved' | 'cancel' | 'plan-cancelled'

/** The answers a turn's held calls can get (#1200). */
export const HELD_ANSWERS = ['run', 'cancel', 'saved', 'plan-cancelled'] as const
export type HeldAnswer = (typeof HELD_ANSWERS)[number]
