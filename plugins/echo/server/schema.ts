// The Echo portal's tables (ADR-0012), following the data rules (ADR-0020). Class: general. The
// commissioning state is never here: it is the secret `echo.matter-state` (ADR-0034).
// After a change, run `pnpm --filter @silas/plugin-echo db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** The owner's switches: each is a bridged on/off plug-in unit the Echo turns on and off. */
export const switches = sqliteTable('echo_switches', {
  /** "sw-" and eight random letters, made by the portal. */
  id: text('id').primaryKey(),
  /** 1 to 40 characters, as the owner says it; never logged, never in an event. */
  label: text('label').notNull(),
  on: integer('on', { mode: 'boolean' }).notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * The owner's sayings (#494): each is a bridged contact sensor an Echo routine speaks on. Only a
 * name: the words live in the owner's routine on the Echo's side, never here.
 */
export const sayings = sqliteTable('echo_sayings', {
  /** "sy-" and eight random letters, made by the portal. */
  id: text('id').primaryKey(),
  /** 1 to 40 characters; never logged, never in an event. */
  label: text('label').notNull(),
  /** When `echo.say` last flipped it; null until it has been said. */
  lastSaidAt: text('last_said_at'),
  createdAt: text('created_at').notNull(),
})

/** The portal's one settings row (id 1, ADR-0034 decision 9). */
export const settings = sqliteTable('echo_settings', {
  id: integer('id').primaryKey(),
  /**
   * The network adapter the bridge is pinned to, by name; null for every adapter with an IPv6
   * link-local address. Never logged.
   */
  adapter: text('adapter'),
  updatedAt: text('updated_at').notNull(),
})

/** The id of the settings row. */
export const SETTINGS_ROW = 1

/** The secret (short name) that holds matter.js's commissioning state: `echo.matter-state`. */
export const STATE_SECRET = 'matter-state'
