// Hue's table (ADR-0012): when each room or zone was last seen turning on. The poll keeps it: a
// row exists while any light in the room is on, and goes when the room is seen off. The bridge's
// group ids and names only.
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const onSince = sqliteTable('hue_onsince', {
  /** The bridge's id for the room or zone. */
  room: text('room').primaryKey(),
  name: text('name').notNull(),
  /** UTC. */
  since: text('since').notNull(),
})

/**
 * A room hue.lightFor turned on for a while (#160): one row per room, until the poll ends it.
 * `lights` is what the bridge showed right after: each light it turned on, with its brightness,
 * as JSON `{ "<light id>": <bri> }`. A room that differs from it was changed by someone else, so
 * the hold only goes and the room stays as they left it. Ids and numbers only, never names. The
 * row is written before the room is turned on, so a room hue.lightFor lit always has one.
 */
export const holds = sqliteTable('hue_holds', {
  /** The bridge's id for the room or zone. */
  room: text('room').primaryKey(),
  /** UTC: when the poll turns the room off. */
  until: text('until').notNull(),
  /** Null until read back: a hold written just before the room was turned on. */
  lights: text('lights', { mode: 'json' }).$type<Record<string, number | null>>(),
  /** UTC. */
  createdAt: text('created_at').notNull(),
})
