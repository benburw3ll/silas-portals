// The `notices` table (ADR-0095): what passed the bar, one row per thing by its key. A night's run
// refreshes the rows that hold, adds new ones and marks the rest gone, in one transaction; a rerun
// of the same day changes nothing. What was told and what the owner answered stays on the row for
// good, so a thing that comes back is not told as new.
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { notices } from '../db/schema/core.ts'
import { Facts, NOTICE_KINDS, type Found, type NoticeKind } from './find.ts'

export interface NoticeRow extends Omit<typeof notices.$inferSelect, 'kind' | 'facts'> {
  kind: NoticeKind
  facts: Facts
}

/** A stored row, or null for one whose kind or numbers this build no longer reads. */
function rowOf(raw: typeof notices.$inferSelect): NoticeRow | null {
  const facts = Facts.safeParse(raw.facts)
  if (!facts.success || !(NOTICE_KINDS as readonly string[]).includes(raw.kind)) return null
  return { ...raw, kind: raw.kind as NoticeKind, facts: facts.data }
}

export class NoticeStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** Writes a run's finds for owner day `day`: how many are new, still hold, and are gone. */
  sync(found: readonly Found[], day: string): { fresh: number; held: number; gone: number } {
    return this.#db.orm.transaction(
      (tx) => {
        const rows = new Map(
          tx
            .select({ key: notices.key, gone: notices.gone })
            .from(notices)
            .all()
            .map((r) => [r.key, r]),
        )
        const count = { fresh: 0, held: 0, gone: 0 }
        for (const f of found) {
          const now = { strength: f.strength, score: f.score, facts: f.facts, last: day }
          const old = rows.get(f.key)
          rows.delete(f.key)
          if (old === undefined) {
            tx.insert(notices)
              .values({ key: f.key, kind: f.kind, first: day, ...now })
              .run()
            count.fresh++
            continue
          }
          // One that had gone starts a new stretch.
          const back = old.gone === null ? {} : { first: day, gone: null }
          tx.update(notices)
            .set({ ...now, ...back })
            .where(eq(notices.key, f.key))
            .run()
          if (old.gone === null) count.held++
          else count.fresh++
        }
        const left = [...rows.values()].filter((r) => r.gone === null).map((r) => r.key)
        if (left.length > 0) {
          tx.update(notices).set({ gone: day }).where(inArray(notices.key, left)).run()
        }
        count.gone = left.length
        return count
      },
      { behavior: 'immediate' },
    )
  }

  /** Every row that still holds, the most useful first. */
  async holding(): Promise<NoticeRow[]> {
    const rows = await this.#db.orm
      .select()
      .from(notices)
      .where(isNull(notices.gone))
      .orderBy(desc(notices.score), asc(notices.key))
    return rows.flatMap((r) => rowOf(r) ?? [])
  }

  async get(id: number): Promise<NoticeRow | null> {
    const [row] = await this.#db.orm.select().from(notices).where(eq(notices.id, id))
    return row === undefined ? null : rowOf(row)
  }

  /** When each kind's Not useful answers were given, newest first. */
  async declined(): Promise<{ kind: string; at: string }[]> {
    const rows = await this.#db.orm
      .select({ kind: notices.kind, at: notices.answeredAt })
      .from(notices)
      .where(eq(notices.answer, 'not-useful'))
      .orderBy(desc(notices.answeredAt))
    return rows.flatMap((r) => (r.at === null ? [] : [{ kind: r.kind, at: r.at }]))
  }

  async told(ids: readonly number[], at: Date): Promise<void> {
    if (ids.length === 0) return
    await this.#db.orm
      .update(notices)
      .set({ toldAt: at.toISOString() })
      .where(inArray(notices.id, [...ids]))
  }

  /** The owner's answer, or null to take it back; whether there is such a row. */
  async answer(id: number, answer: 'not-useful' | null, at: Date): Promise<boolean> {
    const rows = await this.#db.orm
      .update(notices)
      .set({ answer, answeredAt: answer === null ? null : at.toISOString() })
      // A second press keeps the first answer's time.
      .where(and(eq(notices.id, id), answer === null ? undefined : isNull(notices.answer)))
      .returning({ id: notices.id })
    return rows.length > 0 || (await this.get(id)) !== null
  }

  /** The proposal a notice's fix was filed as. */
  async filed(id: number, proposal: number): Promise<void> {
    await this.#db.orm.update(notices).set({ proposal }).where(eq(notices.id, id))
  }
}
