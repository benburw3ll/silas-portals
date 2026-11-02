// Core's own tables. Plugins keep theirs in plugins/<id>/ with a "<plugin>_" prefix (ADR-0003).
// After changing this file run `pnpm --filter @widgetbutler/core db:generate` and commit the
// new folder under migrations/core/. Never edit a migration that has been merged.
import { blob, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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

/**
 * Secrets, AES-256-GCM encrypted with the master key (ADR-0004). The name is bound in as
 * additional authenticated data, so a row copied under another name fails to decrypt.
 */
export const secrets = sqliteTable('secrets', {
  name: text('name').primaryKey(),
  nonce: blob('nonce', { mode: 'buffer' }).notNull(),
  /** Ciphertext followed by the 16-byte GCM tag. */
  ciphertext: blob('ciphertext', { mode: 'buffer' }).notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** API tokens. Only a SHA-256 hash is stored; the token itself is shown once, at creation. */
export const tokens = sqliteTable('tokens', {
  id: text('id').primaryKey(),
  /** Who holds it, e.g. "cli" or "widget:usage". */
  name: text('name').notNull(),
  hash: text('hash').notNull().unique(),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
  createdAt: text('created_at').notNull(),
})
