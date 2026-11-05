// WHOOP's table (ADR-0012). After a change run
// `pnpm --filter @widgetbutler/plugin-whoop db:generate --name <what-changed>` and commit the new
// folder under migrations/. Never edit a migration that has been merged.
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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
