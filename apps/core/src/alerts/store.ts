// The `alerts` table (ADR-0015): where each alert name and key stands, so a restart neither
// repeats an alert nor forgets a snooze. One row per name and key, reused by every message for
// that key, so a button on an older message still finds it.
import { and, count, eq, inArray, lt, notInArray } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { alerts } from '../db/schema/core.ts'

export type AlertRow = typeof alerts.$inferSelect

/** Rows untouched this long are dropped: a button that old answers "expired". */
export const ALERT_KEEP_MS = 30 * 24 * 60 * 60_000

export class AlertStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async find(name: string, key: string): Promise<AlertRow | undefined> {
    const [row] = await this.#db.orm
      .select()
      .from(alerts)
      .where(and(eq(alerts.name, name), eq(alerts.key, key)))
    return row
  }

  async byId(id: number): Promise<AlertRow | undefined> {
    const [row] = await this.#db.orm.select().from(alerts).where(eq(alerts.id, id))
    return row
  }

  /** Marks the key's alert open, as just sent, with no hold; answers its row id. */
  async open(name: string, key: string, at: Date): Promise<number> {
    const now = at.toISOString()
    const fresh = { state: 'open' as const, sentAt: now, snoozedUntil: null, muted: false }
    const [row] = await this.#db.orm
      .insert(alerts)
      .values({ name, key, ...fresh, updatedAt: now })
      .onConflictDoUpdate({
        target: [alerts.name, alerts.key],
        set: { ...fresh, updatedAt: now },
      })
      .returning({ id: alerts.id })
    if (row === undefined) throw new Error('the alert upsert returned no row')
    return row.id
  }

  /** Puts a row back as it was (a send failed), or removes it if it was new. */
  async restore(id: number, previous: AlertRow | undefined): Promise<void> {
    if (previous === undefined) {
      await this.#db.orm.delete(alerts).where(eq(alerts.id, id))
      return
    }
    const { state, sentAt, snoozedUntil, muted, updatedAt } = previous
    await this.#db.orm
      .update(alerts)
      .set({ state, sentAt, snoozedUntil, muted, updatedAt })
      .where(eq(alerts.id, id))
  }

  /** After a button press: held back until a time, or until resolved, or not at all. */
  async answer(
    id: number,
    hold: { snoozedUntil: Date | null; muted: boolean },
    at: Date,
  ): Promise<void> {
    await this.#db.orm
      .update(alerts)
      .set({
        state: 'answered',
        snoozedUntil: hold.snoozedUntil?.toISOString() ?? null,
        muted: hold.muted,
        updatedAt: at.toISOString(),
      })
      .where(eq(alerts.id, id))
  }

  async resolve(id: number, at: Date): Promise<void> {
    await this.#db.orm
      .update(alerts)
      .set({ state: 'resolved', snoozedUntil: null, muted: false, updatedAt: at.toISOString() })
      .where(eq(alerts.id, id))
  }

  /** Drops rows untouched for ALERT_KEEP_MS. */
  async prune(at: Date): Promise<void> {
    const before = new Date(at.getTime() - ALERT_KEEP_MS).toISOString()
    await this.#db.orm.delete(alerts).where(lt(alerts.updatedAt, before))
  }

  /**
   * How many keys of each alert are open or held back, by name. Alerts closed on send (`except`)
   * count none, so rows an older version left open stop counting as waiting (#1191).
   */
  async active(except: ReadonlySet<string> = new Set()): Promise<Map<string, number>> {
    const rows = await this.#db.orm
      .select({ name: alerts.name, n: count() })
      .from(alerts)
      .where(
        and(
          inArray(alerts.state, ['open', 'answered']),
          except.size === 0 ? undefined : notInArray(alerts.name, [...except]),
        ),
      )
      .groupBy(alerts.name)
    return new Map(rows.map((r) => [r.name, r.n]))
  }
}
