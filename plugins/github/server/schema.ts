// GitHub's tables, each named "github_..." (ADR-0012), following the data rules (ADR-0020).
// After a change, run `pnpm --filter @silas/plugin-github db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** One row per day (the owner's day, from ctx.dayOf()): how many times it happened. */
export const days = sqliteTable('github_days', {
  day: text('day').primaryKey(),
  count: integer('count').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})
