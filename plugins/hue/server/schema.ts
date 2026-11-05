// Hue's table (ADR-0012): when each room or zone was last seen turning on, as v0.1's hub keeps it
// in data\hub\hue-onsince.json. A row exists while any light in the room is on, and goes when the
// room is seen off. In shadow mode it mirrors v0.1's file; in write mode the poll keeps it. The
// bridge's group ids and names only.
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const onSince = sqliteTable('hue_onsince', {
  /** The bridge's id for the room or zone. */
  room: text('room').primaryKey(),
  name: text('name').notNull(),
  /** UTC. */
  since: text('since').notNull(),
})
