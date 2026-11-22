// The `confirms` table (#86): what waits for the owner's OK. A press claims its row in one
// statement (pending, and not yet expired, to done or cancelled), so two presses, or a press
// racing a cancel, can't both win, and nothing runs twice.
import { and, asc, eq, gt, inArray, lt } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { confirms } from '../db/schema/core.ts'

export type ConfirmRow = typeof confirms.$inferSelect

/** A press counts this long after the question was sent. */
export const CONFIRM_TTL_MS = 30 * 60_000
/** Rows are kept this long after they were made, answered or not, and never before they expire. */
export const CONFIRM_KEEP_MS = 7 * 24 * 60 * 60_000

export class ConfirmStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** A new pending row, expiring `ttlMs` from `at`; answers its id. */
  async create(
    kind: string,
    payload: unknown,
    at: Date,
    ttlMs: number = CONFIRM_TTL_MS,
  ): Promise<number> {
    const [row] = await this.#db.orm
      .insert(confirms)
      .values({
        kind,
        payload: JSON.stringify(payload),
        created: at.toISOString(),
        expires: new Date(at.getTime() + ttlMs).toISOString(),
        state: 'pending',
      })
      .returning({ id: confirms.id })
    if (row === undefined) throw new Error('the confirm insert returned no row')
    return row.id
  }

  /** A pending row of this kind and payload that hasn't expired by `at`; its id. */
  async pending(kind: string, payload: unknown, at: Date): Promise<number | undefined> {
    const [row] = await this.#db.orm
      .select({ id: confirms.id })
      .from(confirms)
      .where(
        and(
          eq(confirms.kind, kind),
          eq(confirms.payload, JSON.stringify(payload)),
          eq(confirms.state, 'pending'),
          gt(confirms.expires, at.toISOString()),
        ),
      )
    return row?.id
  }

  /** The pending rows of these kinds that haven't expired by `at`, oldest first. */
  async pendingOf(kinds: readonly string[], at: Date): Promise<ConfirmRow[]> {
    if (kinds.length === 0) return []
    return await this.#db.orm
      .select()
      .from(confirms)
      .where(
        and(
          inArray(confirms.kind, [...kinds]),
          eq(confirms.state, 'pending'),
          gt(confirms.expires, at.toISOString()),
        ),
      )
      .orderBy(asc(confirms.id))
  }

  async byId(id: number): Promise<ConfirmRow | undefined> {
    const [row] = await this.#db.orm.select().from(confirms).where(eq(confirms.id, id))
    return row
  }

  /**
   * Takes a pending row that hasn't expired by `at` and moves it to `state`, in one statement.
   * Answers the row when this call took it; undefined when it was gone, answered or expired.
   */
  async claim(
    id: number,
    state: 'done' | 'cancelled' | 'replaced',
    at: Date,
  ): Promise<ConfirmRow | undefined> {
    const [row] = await this.#db.orm
      .update(confirms)
      .set({ state })
      .where(
        and(
          eq(confirms.id, id),
          eq(confirms.state, 'pending'),
          gt(confirms.expires, at.toISOString()),
        ),
      )
      .returning()
    return row
  }

  /**
   * Gives a pending row that hasn't expired by `at` a new time, `ttlMs` from `at` (ADR-0050: a
   * plan turn renews its chat's plan). Answers the new expiry, or undefined when it was gone.
   */
  async extend(id: number, at: Date, ttlMs: number = CONFIRM_TTL_MS): Promise<string | undefined> {
    const expires = new Date(at.getTime() + ttlMs).toISOString()
    const [row] = await this.#db.orm
      .update(confirms)
      .set({ expires })
      .where(
        and(
          eq(confirms.id, id),
          eq(confirms.state, 'pending'),
          gt(confirms.expires, at.toISOString()),
        ),
      )
      .returning({ expires: confirms.expires })
    return row?.expires
  }

  /**
   * Stores a new payload on a pending row that hasn't expired by `at`, for what a press never
   * reads (a plan's Telegram message id). Answers whether the row took it.
   */
  async setPayload(id: number, payload: unknown, at: Date): Promise<boolean> {
    const rows = await this.#db.orm
      .update(confirms)
      .set({ payload: JSON.stringify(payload) })
      .where(
        and(
          eq(confirms.id, id),
          eq(confirms.state, 'pending'),
          gt(confirms.expires, at.toISOString()),
        ),
      )
      .returning({ id: confirms.id })
    return rows.length > 0
  }

  /**
   * Drops rows made more than CONFIRM_KEEP_MS before `at` that have expired by then too, so a
   * long-lived kind (a proposal's 7 days, #148) stays pressable until it expires; answers how many.
   */
  async prune(at: Date): Promise<number> {
    const before = new Date(at.getTime() - CONFIRM_KEEP_MS).toISOString()
    const gone = await this.#db.orm
      .delete(confirms)
      .where(and(lt(confirms.created, before), lt(confirms.expires, at.toISOString())))
      .returning({ id: confirms.id })
    return gone.length
  }
}
