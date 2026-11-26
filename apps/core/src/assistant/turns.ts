// The record of every Silas turn (ADR-0065), apart from chat memory (ADR-0011): what the owner
// said, the answer as the door got it, and what ran, one row a turn in `assistant_turns`. It is
// never pruned, never sent to Claude and deleted only by `forget` (`cli assistant turns forget`);
// /reset forgets chat memory, not this. A tool's input is kept only as a gist (`inputGist`): its
// keys, numbers, booleans and single words. The words stay in the database and its sealed
// backups: a log line holds ids and counts only.
import { and, desc, eq, gte, lt, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { assistantTurns, type TurnHeldRow, type TurnRunRow } from '../db/schema/core.ts'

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
    return gone.length
  }
}
