// WHOOP's table (ADR-0012). After a change run
// `pnpm --filter @widgetbutler/plugin-whoop db:generate --name <what-changed>` and commit the new
// folder under migrations/. Never edit a migration that has been merged.
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** The latest snapshot, one row: v0.1's latest.json shape, as JSON. */
export const snapshots = sqliteTable('whoop_snapshot', {
  /** Always 1. */
  id: integer('id').primaryKey(),
  json: text('json').notNull(),
  /** "v0.1" (shadow mode: imported from v0.1's file) or "core" (fetched by the plugin). */
  source: text('source').notNull(),
  /** When it was stored, in UTC. */
  savedAt: text('saved_at').notNull(),
  /** SHA-256 of v0.1's file when imported, so an unchanged file is skipped. */
  legacyHash: text('legacy_hash'),
})
