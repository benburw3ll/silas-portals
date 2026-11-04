// Gratitude's tables (ADR-0012). After a change run
// `pnpm --filter @widgetbutler/plugin-gratitude db:generate --name <what-changed>` and commit the
// new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/**
 * Every entry ever saved, in order, as v0.1's append-only gratitude-all.csv keeps them: a
 * rewritten slot is a new row marked as a correction, and the latest row for a slot wins.
 */
export const entries = sqliteTable(
  'gratitude_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The owner's day, YYYY-MM-DD. */
    day: text('day').notNull(),
    slot: integer('slot').notNull(),
    /** Without v0.1's "(correction) " prefix. */
    text: text('text').notNull(),
    correction: integer('correction', { mode: 'boolean' }).notNull(),
    /** In UTC; null when v0.1's row had no time. */
    savedAt: text('saved_at'),
    /** saved_at exactly as v0.1's file has it, so the export reproduces the file. */
    savedAtText: text('saved_at_text').notNull(),
  },
  (t) => [index('gratitude_entries_day').on(t.day)],
)

/** Each day's three prompts, written by Claude. */
export const prompts = sqliteTable('gratitude_prompts', {
  day: text('day').primaryKey(),
  /** JSON: three strings. */
  prompts: text('prompts', { mode: 'json' }).$type<string[]>().notNull(),
})

/** Reflections, newest last: v0.1's latest (imported) and core's own. */
export const reflections = sqliteTable('gratitude_reflections', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  day: text('day').notNull(),
  savedAt: text('saved_at').notNull().unique(),
  count: integer('count').notNull(),
  model: text('model'),
  /** JSON: the Reflection contract. */
  reflection: text('reflection', { mode: 'json' }).notNull(),
  /** "v0.1" for the imported one, "core" for those this plugin wrote. */
  source: text('source').notNull(),
})
