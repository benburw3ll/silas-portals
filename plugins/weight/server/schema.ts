// Weight's table (ADR-0012). After a change run
// `pnpm --filter @widgetbutler/plugin-weight db:generate --name <what-changed>` and commit the new
// folder under migrations/. Never edit a migration that has been merged.
import { real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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
