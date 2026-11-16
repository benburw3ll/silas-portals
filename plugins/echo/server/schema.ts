// The Echo portal's table (ADR-0012), following the data rules (ADR-0020). Class: general. The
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

/** The secret (short name) that holds matter.js's commissioning state: `echo.matter-state`. */
export const STATE_SECRET = 'matter-state'
