// Core's own tables. Plugins keep theirs in plugins/<id>/ with a "<plugin>_" prefix (ADR-0003).
// After changing this file run `pnpm --filter @widgetbutler/core db:generate` and commit the
// new folder under migrations/core/. Never edit a migration that has been merged.
import { primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** Small JSON settings, namespaced by owner ("core" or a plugin id). */
export const settings = sqliteTable(
  'settings',
  {
    owner: text('owner').notNull(),
    key: text('key').notNull(),
    value: text('value', { mode: 'json' }).notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.key] })],
)
