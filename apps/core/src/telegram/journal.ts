// Every Telegram update core took in, and how far it got (#202), so a restart loses none and runs
// none twice. An update is noted as `waiting` before the offset moves past it, `running` when its
// lane starts it and `done` when it ends. Its action calls are noted as they start and end, so
// what a cut-off update already did is known after a crash too.
//
// The update itself (the owner's words) stays in this table and is blanked once it is done. Logs
// hold ids, kinds, states and counts, never a payload. A location's fields are never written here
// at all (ADR-0036 decision 7): only that one was there. A venue's are dropped as it is parsed.
import { and, asc, eq, lt, ne, or, sql } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { telegramUpdates } from '../db/schema/core.ts'
import { TgUpdate, type TgMessage } from './client.ts'
import type { ToolRun } from '../assistant/loop.ts'

/** Done rows are kept this long after they came in (no payload by then). */
export const JOURNAL_KEEP_MS = 24 * 60 * 60_000
/** An update not done after this is dropped unanswered, its words with it. */
export const JOURNAL_MAX_MS = 7 * 24 * 60 * 60_000

/** An update a stop or a crash left unfinished. */
export interface Unfinished {
  id: number
  /** Null when its payload is gone or no longer reads as an update. */
  update: TgUpdate | null
  received: Date
  backlog: boolean
  /** `running`: it was cut off midway. */
  state: 'waiting' | 'running'
  /** What its action calls came to, in order. */
  ran: ToolRun[]
}

export class TelegramJournal {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /**
   * Notes a poll's updates as waiting. Answers the ids that are new: one noted before (a poll
   * whose offset wasn't saved) is already answered, or waits for the next start.
   */
  async receive(updates: readonly TgUpdate[], backlog: boolean, at: Date): Promise<Set<number>> {
    if (updates.length === 0) return new Set()
    const received = at.toISOString()
    const rows = await this.#db.orm
      .insert(telegramUpdates)
      .values(
        updates.map((u) => ({
          id: u.update_id,
          payload: JSON.stringify(journalCopy(u)),
          received,
          backlog,
          state: 'waiting' as const,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: telegramUpdates.id })
    return new Set(rows.map((r) => r.id))
  }

  /** Its lane starts it. */
  async start(id: number): Promise<void> {
    await this.#db.orm
      .update(telegramUpdates)
      .set({ state: 'running' })
      .where(eq(telegramUpdates.id, id))
  }

  /** It ended, however: its words go. */
  async finish(id: number): Promise<void> {
    await this.#db.orm
      .update(telegramUpdates)
      .set({ state: 'done', payload: null })
      .where(eq(telegramUpdates.id, id))
  }

  /**
   * Notes an action call that starts, as `unsure` until it ends; answers its place. One
   * statement, so calls that run side by side can't lose each other.
   */
  async callStarted(id: number, run: Omit<ToolRun, 'outcome'>): Promise<number | null> {
    const entry = JSON.stringify({ ...run, outcome: 'unsure' })
    const [row] = await this.#db.orm
      .update(telegramUpdates)
      .set({ ran: sql`json_insert(${telegramUpdates.ran}, '$[#]', json(${entry}))` })
      .where(eq(telegramUpdates.id, id))
      .returning({ count: sql<number>`json_array_length(${telegramUpdates.ran})` })
    return row === undefined ? null : row.count - 1
  }

  /** Notes how a call ended. */
  async callEnded(id: number, at: number, outcome: ToolRun['outcome']): Promise<void> {
    await this.#db.orm
      .update(telegramUpdates)
      .set({
        ran: sql`json_set(${telegramUpdates.ran}, ${`$[${String(at)}].outcome`}, ${outcome})`,
      })
      .where(eq(telegramUpdates.id, id))
  }

  /** What isn't done, oldest first. */
  async unfinished(): Promise<Unfinished[]> {
    const rows = await this.#db.orm
      .select()
      .from(telegramUpdates)
      .where(ne(telegramUpdates.state, 'done'))
      .orderBy(asc(telegramUpdates.id))
    return rows.map((r) => ({
      id: r.id,
      update: parsed(r.payload),
      received: new Date(r.received),
      backlog: r.backlog,
      state: r.state === 'running' ? 'running' : 'waiting',
      ran: ranOf(r.ran),
    }))
  }

  /**
   * Drops done rows that came in more than JOURNAL_KEEP_MS before `at`, and any row, words and
   * all, after JOURNAL_MAX_MS (Telegram switched off since, say); answers how many.
   */
  async prune(at: Date): Promise<number> {
    const done = new Date(at.getTime() - JOURNAL_KEEP_MS).toISOString()
    const any = new Date(at.getTime() - JOURNAL_MAX_MS).toISOString()
    const gone = await this.#db.orm
      .delete(telegramUpdates)
      .where(
        or(
          and(eq(telegramUpdates.state, 'done'), lt(telegramUpdates.received, done)),
          lt(telegramUpdates.received, any),
        ),
      )
      .returning({ id: telegramUpdates.id })
    return gone.length
  }
}

/** A message as the journal keeps it: a location only as there (null), never its fields. */
const withoutPlace = <M extends TgMessage | undefined>(m: M): M =>
  m?.location === undefined ? m : { ...m, location: null }

/**
 * The update as the journal keeps it. Taken in again after a crash, a location reads as one that
 * can't be read, and gets today's line: its fields were never kept to hand on.
 */
export function journalCopy(u: TgUpdate): TgUpdate {
  const copy: TgUpdate = { ...u }
  if (u.message !== undefined) copy.message = withoutPlace(u.message)
  if (u.edited_message !== undefined) copy.edited_message = withoutPlace(u.edited_message)
  if (u.callback_query?.message !== undefined) {
    copy.callback_query = { ...u.callback_query, message: withoutPlace(u.callback_query.message) }
  }
  return copy
}

function parsed(payload: string | null): TgUpdate | null {
  if (payload === null) return null
  try {
    const u = TgUpdate.safeParse(JSON.parse(payload))
    return u.success ? u.data : null
  } catch {
    return null
  }
}

function ranOf(json: string): ToolRun[] {
  try {
    const list: unknown = JSON.parse(json)
    if (!Array.isArray(list)) return []
    return list.flatMap((r: Partial<ToolRun>) =>
      typeof r.label === 'string' &&
      typeof r.writes === 'boolean' &&
      (r.outcome === 'done' || r.outcome === 'failed' || r.outcome === 'unsure')
        ? [
            {
              tool: r.tool ?? r.label,
              label: r.label,
              writes: r.writes,
              outcome: r.outcome,
            },
          ]
        : [],
    )
  } catch {
    return []
  }
}
