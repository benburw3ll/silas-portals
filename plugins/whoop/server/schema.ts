// WHOOP's tables (ADR-0012). After a change run
// `pnpm --filter @silas/plugin-whoop db:generate --name <what-changed>` and commit the new
// folder under migrations/. Never edit a migration that has been merged.
import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** The latest snapshot, one row: v0.1's latest.json shape, as JSON. */
export const snapshots = sqliteTable('whoop_snapshot', {
  /** Always 1. */
  id: integer('id').primaryKey(),
  json: text('json').notNull(),
  /** "core" (fetched by the plugin), or "v0.1" (imported from v0.1's file before the cutover). */
  source: text('source').notNull(),
  /** When it was stored, in UTC. */
  savedAt: text('saved_at').notNull(),
  /** Unused since v0.1's retirement; kept because dropping a column needs a migration. */
  legacyHash: text('legacy_hash'),
})

/**
 * A day's recovery, strain and sleep, one row a day (whoop.days), kept from each snapshot stored
 * (server/days.ts) so a day stays once it leaves the snapshot's 7 days. Health data, like the
 * snapshot: read through whoop.days only, never logged. A row a day is small, so none is pruned.
 */
export const days = sqliteTable('whoop_days', {
  /**
   * The day (YYYY-MM-DD) the owner woke into from the WHOOP cycle's night: the cycle's local
   * start, at sleep onset, plus 12 hours (#1296), never the date it started.
   */
  date: text('date').primaryKey(),
  /** Recovery score, 0-100. */
  recovery: real('recovery'),
  /** Day strain, 0-21. */
  strain: real('strain'),
  /** Hours slept, the main sleep of the night that opens the day's cycle. */
  sleepHours: real('sleep_hours'),
  /** Sleep performance, 0-100. */
  sleepPct: real('sleep_pct'),
  /** When the row last changed, in UTC. */
  updatedAt: text('updated_at').notNull(),
})
