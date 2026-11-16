// Nudge tracking (#146): one `nudge_outcomes` row per owner day of each nudge its master lists in
// `learns.outcomes`, written by the engine in the same transaction as its start, steps, snoozes,
// lock answers and end, each in a savepoint (the engine's #track) whose failure never stops a run
// or its release. A start held by quiet hours or the budget is one row a day, which the run takes
// over if it starts later. Names, days, hours, counts and seconds: never text, a key or a room.
import type { PluginDef } from '@silas/sdk'
import { and, eq, isNotNull, lt, sql } from 'drizzle-orm'
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite'
import { nudgeOutcomes, type NUDGE_HOLDS, type NUDGE_RESULTS } from '../db/schema/core.ts'
import type { nudges } from '../db/schema/core.ts'
import { addDays } from '../time.ts'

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

/** Rows are kept this many days, then pruned by `core.auditTrim`. */
export const OUTCOME_KEEP_DAYS = 400

/** What a run's end recorded: its outcome, or why it was held. */
type Recorded = Pick<typeof nudgeOutcomes.$inferSelect, 'outcome' | 'held' | 'steps' | 'snoozes'>

export class NudgeTracking {
  readonly #timeZone: () => string

  constructor(deps: { timeZone: () => string }) {
    this.#timeZone = deps.timeZone
  }

  // Each write answers whether it changed a tracked run's row.

  /** Whether the portal's master tracks this nudge (`learns.outcomes`). */
  tracks(plugin: PluginDef, name: string): boolean {
    return plugin.manifest.master?.learns?.outcomes.includes(name) ?? false
  }

  /**
   * A run's row at its start or its dodge, in the start's own write; a held row becomes it. A
   * started run whose first step waits (#525) keeps the reason (`held`) until a step goes. The
   * day's first run keeps the row: a later run of the nudge that day (another key) isn't tracked.
   */
  started(tx: Tx, run: Run, held: NudgeHold | null = null): boolean {
    // A held row has sent nothing: only what a start knows changes.
    const values = {
      run: run.id,
      portal: run.portal,
      weekday: weekdayOf(run.day),
      outcome: run.outcome === 'dodged' ? ('dodged' as const) : null,
      held,
      lockedSeconds: run.locks ? 0 : null,
    }
    return (
      tx
        .insert(nudgeOutcomes)
        .values({ name: run.name, day: run.day, ...values })
        .onConflictDoUpdate({
          target: [nudgeOutcomes.name, nudgeOutcomes.day],
          set: values,
          setWhere: sql`${nudgeOutcomes.run} IS NULL`,
        })
        .run().changes > 0
    )
  }

  /** A started run's first step held back (#525): the latest reason, until a step goes. */
  heldRun(tx: Tx, run: number, reason: NudgeHold): boolean {
    return (
      tx
        .update(nudgeOutcomes)
        .set({ held: reason })
        .where(
          and(
            eq(nudgeOutcomes.run, run),
            eq(nudgeOutcomes.steps, 0),
            sql`${nudgeOutcomes.held} IS NOT ${reason}`,
          ),
        )
        .run().changes > 0
    )
  }

  /**
   * A start held back on `day`: one row per nudge and day, whatever the ticks, with the latest
   * reason; never over a run's row. True when the row changed.
   */
  held(tx: Tx, plugin: PluginDef, name: string, day: string, reason: NudgeHold): boolean {
    if (!this.tracks(plugin, name)) return false
    const portal = plugin.manifest.id
    const changed = tx
      .insert(nudgeOutcomes)
      .values({ name, portal, day, weekday: weekdayOf(day), held: reason })
      .onConflictDoUpdate({
        target: [nudgeOutcomes.name, nudgeOutcomes.day],
        set: { held: reason },
        setWhere: sql`${nudgeOutcomes.run} IS NULL AND ${nudgeOutcomes.held} IS NOT ${reason}`,
      })
      .returning({ id: nudgeOutcomes.id })
      .all()
    return changed.length > 0
  }

  /**
   * A step that went (a message sent, a cue or a lock answered): the first sets the hour, and a
   * run that went is no longer held (#525: a started run's first step waited, then went).
   */
  sent(tx: Tx, run: number, at: Date): boolean {
    return (
      tx
        .update(nudgeOutcomes)
        .set({
          held: null,
          steps: sql`${nudgeOutcomes.steps} + 1`,
          firstSentAt: sql`COALESCE(${nudgeOutcomes.firstSentAt}, ${at.toISOString()})`,
          hour: sql`COALESCE(${nudgeOutcomes.hour}, ${hourOf(at, this.#timeZone())})`,
        })
        .where(eq(nudgeOutcomes.run, run))
        .run().changes > 0
    )
  }

  /** A message with no Telegram to go to: the reason, if the run never sends. */
  noTelegram(tx: Tx, run: number): boolean {
    return (
      tx
        .update(nudgeOutcomes)
        .set({ held: 'no-telegram' })
        .where(and(eq(nudgeOutcomes.run, run), eq(nudgeOutcomes.steps, 0)))
        .run().changes > 0
    )
  }

  /** A snooze, in the snooze's own write. */
  snoozed(tx: Tx, run: number): boolean {
    return (
      tx
        .update(nudgeOutcomes)
        .set({ snoozes: sql`${nudgeOutcomes.snoozes} + 1` })
        .where(eq(nudgeOutcomes.run, run))
        .run().changes > 0
    )
  }

  /** The lock action answered: the room is locked from now (its first answer, if asked again). */
  locked(tx: Tx, run: number, at: Date): boolean {
    return (
      tx
        .update(nudgeOutcomes)
        .set({ lockedAt: sql`COALESCE(${nudgeOutcomes.lockedAt}, ${at.toISOString()})` })
        .where(eq(nudgeOutcomes.run, run))
        .run().changes > 0
    )
  }

  /**
   * The unlock action answered: `lockedSeconds` runs to now. It may answer after the run's end
   * was recorded (a retried release); this changes that one field, never the outcome.
   */
  unlocked(tx: Tx, run: number, at: Date): boolean {
    const iso = at.toISOString()
    return (
      tx
        .update(nudgeOutcomes)
        .set({
          lockedSeconds: sql`CAST(MAX(0, ROUND((julianday(${iso}) - julianday(${nudgeOutcomes.lockedAt})) * 86400)) AS INTEGER)`,
        })
        .where(and(eq(nudgeOutcomes.run, run), isNotNull(nudgeOutcomes.lockedAt)))
        .run().changes > 0
    )
  }

  /**
   * The run's end, inside the end's own write: `acted` and `dismissed` as the engine says,
   * `expired` as `snoozed` after a snooze, else `ignored`. A run that sent nothing has the reason
   * it was held instead (no Telegram, or switched off) and no outcome, as has one whose window
   * ended with nothing sent; one its event resolved before any step went is still `acted`, with no
   * time to act. Null for a run its start didn't track.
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
      held !== null || (outcome === 'expired' && steps === 0)
        ? null
        : outcome === 'expired'
          ? snoozes > 0
            ? 'snoozed'
            : 'ignored'
          : outcome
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

  /** `core.auditTrim`: drops the rows of days more than OUTCOME_KEEP_DAYS before `today`. */
  trim(tx: Tx, today: string): number {
    const before = addDays(today, -OUTCOME_KEEP_DAYS)
    return Number(tx.delete(nudgeOutcomes).where(lt(nudgeOutcomes.day, before)).run().changes)
  }
}
