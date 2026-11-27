// Weight's tables (ADR-0012). After a change run
// `pnpm --filter @silas/plugin-weight db:generate --name <what-changed>` and commit the new
// folder under migrations/. Never edit a migration that has been merged.
import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** One weigh-in per day, in lbs as v0.1's file has them. */
export const entries = sqliteTable('weight_entries', {
  /** The owner's day, YYYY-MM-DD. */
  day: text('day').primaryKey(),
  lbs: real('lbs').notNull(),
  /** When it was logged, in UTC; null when v0.1's row had no time. */
  loggedAt: text('logged_at'),
  /** logged_at exactly as v0.1's file has it, so the export reproduces the file byte for byte. */
  loggedAtText: text('logged_at_text').notNull(),
})

/** The goal weight: one row, id 1, in lbs as the weigh-ins are; no row is no goal. */
export const goal = sqliteTable('weight_goal', {
  id: integer('id').primaryKey(),
  lbs: real('lbs').notNull(),
  /**
   * Where the owner stood when the goal was set (the 7-day average, or the latest weigh-in
   * when the last 7 days had none), which says whether the way to it is down or up; null when
   * there was no weigh-in.
   */
  fromLbs: real('from_lbs'),
  setAt: text('set_at').notNull(),
})
