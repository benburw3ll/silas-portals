// Presence's tables, each named "presence_..." (ADR-0012), following the data rules (ADR-0020).
// Class: activity, every table (ADR-0036). No device address is ever here: the addresses live
// only in the secret `presence.devices`.
// After a change, run `pnpm --filter @silas/plugin-presence db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** Raw: the last time each named device was seen (its id from the secret). Kept 24 hours. */
export const sightings = sqliteTable(
  'presence_sightings',
  {
    /** A UUIDv7. */
    id: text('id').primaryKey(),
    deviceId: text('device_id').notNull().unique(),
    seenAt: text('seen_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('presence_sightings_seen_at').on(t.seenAt)],
)

/** Home and away (#508). */
export const CHANGE_KINDS = ['arrived', 'left'] as const

/** Derived: each arrival and departure, with the owner's day. Kept 400 days. */
export const changes = sqliteTable(
  'presence_changes',
  {
    /** A UUIDv7. */
    id: text('id').primaryKey(),
    kind: text('kind', { enum: CHANGE_KINDS }).notNull(),
    at: text('at').notNull(),
    day: text('day').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('presence_changes_at').on(t.at)],
)

/**
 * The portal's one settings row (id 1): the away time and the pause, and the Apple sign-in's:
 * whether Apple refused it, since when it has held and when Apple ended it (ADR-0087 decision 6).
 * The session itself is a secret, never here.
 */
export const settings = sqliteTable('presence_settings', {
  id: integer('id').primaryKey(),
  awayAfterMinutes: integer('away_after_minutes').notNull(),
  paused: integer('paused', { mode: 'boolean' }).notNull(),
  /** Apple refused the session: the owner has to sign in again. */
  applePhoneReauth: integer('apple_phone_reauth', { mode: 'boolean' }).notNull().default(false),
  /** When the Apple sign-in's session began (ADR-0087 decision 6); null while none is held. */
  appleSince: text('apple_since'),
  /** When Apple ended the last session; null unless it wants a new sign-in. */
  appleEndedAt: text('apple_ended_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** The id of the settings row. */
export const SETTINGS_ROW = 1
