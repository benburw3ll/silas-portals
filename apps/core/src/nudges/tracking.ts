// Nudge tracking (#146): one `nudge_outcomes` row per run of a nudge its master lists in
// `learns.outcomes`, per owner day. The engine writes it with the run: at its start (or dodge),
// at each step that went, at a snooze, at the lock's and the unlock's answers, and at its end, in
// the same write as the end, so a run is never ended without its outcome or the other way round.
// A start held by quiet hours or the budget is one row per nudge and day, its reason the latest,
// and becomes the run's row if the run starts later that day. Names, days, hours, counts and
// seconds only: never a nudge's text, a key or a room. No AI.
import type { PluginDef } from '@silas/sdk'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite'
import type { Db } from '../db/client.ts'
import { NUDGE_HOLDS, NUDGE_RESULTS, nudgeOutcomes, nudges } from '../db/schema/core.ts'

/** A write inside one of the engine's transactions. */
export type Tx = Parameters<Parameters<NodeSQLiteDatabase['transaction']>[0]>[0]
type Run = typeof nudges.$inferSelect
export type NudgeHold = (typeof NUDGE_HOLDS)[number]
export type NudgeResult = (typeof NUDGE_RESULTS)[number]

/** A day key's weekday, 1 (Monday) to 7 (Sunday). */
export const weekdayOf = (day: string): number =>
  ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1

/** The hour of `at` on the owner's clock, 0 to 23. */
export const hourOf = (at: Date, timeZone: string): number =>
  Number(
    new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(at),
  )

/** What a run's end recorded: its outcome, or why it was held. */
type Recorded = Pick<typeof nudgeOutcomes.$inferSelect, 'outcome' | 'held' | 'steps' | 'snoozes'>

export class NudgeTracking {
  readonly #db: Db
  readonly #timeZone: () => string

  constructor(deps: { db: Db; timeZone: () => string }) {
    this.#db = deps.db
    this.#timeZone = deps.timeZone
  }

  /** Whether the portal's master tracks this nudge (`learns.outcomes`). */
  tracks(plugin: PluginDef, name: string): boolean {
    return plugin.manifest.master?.learns?.outcomes.includes(name) ?? false
  }

  /** A run's row at its start or its dodge, in the start's own write; a held row becomes it. */
  started(tx: Tx, run: Run): void {
    // A held row has sent nothing: only what a start knows changes.
    const values = {
      run: run.id,
      portal: run.portal,
      weekday: weekdayOf(run.day),
      outcome: run.outcome === 'dodged' ? ('dodged' as const) : null,
      held: null,
      lockedSeconds: run.locks ? 0 : null,
    }
    tx.insert(nudgeOutcomes)
      .values({ name: run.name, day: run.day, ...values })
      .onConflictDoUpdate({ target: [nudgeOutcomes.name, nudgeOutcomes.day], set: values })
      .run()
  }

  /**
   * A start held back on `day`: one row per nudge and day, whatever the ticks, with the latest
   * reason; never over a run's row. True when the row changed.
   */
  async held(plugin: PluginDef, name: string, day: string, reason: NudgeHold): Promise<boolean> {
    if (!this.tracks(plugin, name)) return false
    const portal = plugin.manifest.id
    const changed = await this.#db.orm
      .insert(nudgeOutcomes)
      .values({ name, portal, day, weekday: weekdayOf(day), held: reason })
      .onConflictDoUpdate({
        target: [nudgeOutcomes.name, nudgeOutcomes.day],
        set: { held: reason },
        setWhere: sql`${nudgeOutcomes.run} IS NULL AND ${nudgeOutcomes.held} IS NOT ${reason}`,
      })
      .returning({ id: nudgeOutcomes.id })
    return changed.length > 0
  }

  /** A step that went (a message sent, a cue or a lock answered): the first sets the hour. */
  async sent(run: number, at: Date): Promise<void> {
    await this.#db.orm
      .update(nudgeOutcomes)
      .set({
        steps: sql`${nudgeOutcomes.steps} + 1`,
        firstSentAt: sql`COALESCE(${nudgeOutcomes.firstSentAt}, ${at.toISOString()})`,
        hour: sql`COALESCE(${nudgeOutcomes.hour}, ${hourOf(at, this.#timeZone())})`,
      })
      .where(eq(nudgeOutcomes.run, run))
  }

  /** A message with no Telegram to go to: the reason, if the run never sends. */
  async noTelegram(run: number): Promise<void> {
    await this.#db.orm
      .update(nudgeOutcomes)
      .set({ held: 'no-telegram' })
      .where(and(eq(nudgeOutcomes.run, run), eq(nudgeOutcomes.steps, 0)))
  }

  /** A snooze, in the snooze's own write. */
  snoozed(tx: Tx, run: number): void {
    tx.update(nudgeOutcomes)
      .set({ snoozes: sql`${nudgeOutcomes.snoozes} + 1` })
      .where(eq(nudgeOutcomes.run, run))
      .run()
  }

  /** The lock action answered: the room is locked from now (its first answer, if asked again). */
  locked(tx: Tx, run: number, at: Date): void {
    tx.update(nudgeOutcomes)
      .set({ lockedAt: sql`COALESCE(${nudgeOutcomes.lockedAt}, ${at.toISOString()})` })
      .where(eq(nudgeOutcomes.run, run))
      .run()
  }

  /**
   * The unlock action answered: `lockedSeconds` runs to now. It may answer after the run's end
   * was recorded (a retried release); this changes that one field, never the outcome.
   */
  unlocked(tx: Tx, run: number, at: Date): void {
    const iso = at.toISOString()
    tx.update(nudgeOutcomes)
      .set({
        lockedSeconds: sql`CAST(MAX(0, ROUND((julianday(${iso}) - julianday(${nudgeOutcomes.lockedAt})) * 86400)) AS INTEGER)`,
      })
      .where(and(eq(nudgeOutcomes.run, run), isNotNull(nudgeOutcomes.lockedAt)))
      .run()
  }

  /**
   * The run's end, inside the end's own write: `acted` and `dismissed` as the engine says,
   * `expired` as `snoozed` after a snooze, else `ignored`. A run that sent nothing has no outcome:
   * the reason it was held instead (no Telegram, or switched off before it sent). Null for a run
   * its start didn't track.
   */
  ended(
    tx: Tx,
    run: number,
    outcome: 'acted' | 'dismissed' | 'expired',
    by: 'event' | 'button' | 'window' | 'quiet' | 'off',
    at: Date,
  ): Recorded | null {
    const [row] = tx.select().from(nudgeOutcomes).where(eq(nudgeOutcomes.run, run)).all()
    if (row === undefined) return null
    const { steps, snoozes } = row
    const held: NudgeHold | null = steps > 0 ? null : (row.held ?? (by === 'off' ? 'off' : null))
    const result: NudgeResult | null =
      held !== null ? null : outcome === 'expired' ? (snoozes > 0 ? 'snoozed' : 'ignored') : outcome
    const sentAt = row.firstSentAt
    const values = {
      outcome: result,
      resolvedBy: result !== null && (by === 'event' || by === 'button') ? by : null,
      seconds:
        result === 'acted' && sentAt !== null
          ? Math.max(0, Math.round((at.getTime() - Date.parse(sentAt)) / 1000))
          : null,
      held,
    }
    tx.update(nudgeOutcomes).set(values).where(eq(nudgeOutcomes.id, row.id)).run()
    return { outcome: result, held, steps, snoozes }
  }
}
