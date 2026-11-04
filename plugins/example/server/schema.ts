// The example plugin's tables. A plugin's tables are named "<id>_..." (ADR-0012). After a change
// run `pnpm --filter @widgetbutler/plugin-example db:generate --name <what-changed>` and commit
// the new folder under migrations/. Never edit a migration that has been merged.
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const notes = sqliteTable('example_notes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  text: text('text').notNull(),
  createdAt: text('created_at').notNull(),
})
