// Presence's tables, each named "presence_..." (ADR-0012), following the data rules (ADR-0020).
// Class: activity, every table (ADR-0036). No device address is ever here: the addresses live
// only in the secret `presence.devices`.
// After a change, run `pnpm --filter @silas/plugin-presence db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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

/** Home and away (#508), and entering and leaving a named place (#509). */
export const CHANGE_KINDS = ['arrived', 'left', 'atPlace', 'leftPlace'] as const
/** The kinds that say home or away. */
export const HOME_KINDS = ['arrived', 'left'] as const

/**
 * Derived: each arrival and departure, home or a named place's, with the owner's day. Kept 400
 * days.
 */
export const changes = sqliteTable(
  'presence_changes',
  {
    /** A UUIDv7. */
    id: text('id').primaryKey(),
    kind: text('kind', { enum: CHANGE_KINDS }).notNull(),
    at: text('at').notNull(),
    day: text('day').notNull(),
    /** The place entered or left (#509); null for home and away. */
    placeId: text('place_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('presence_changes_at').on(t.at)],
)

/** The portal's one settings row (id 1): the away time and the pause. */
export const settings = sqliteTable('presence_settings', {
  id: integer('id').primaryKey(),
  awayAfterMinutes: integer('away_after_minutes').notNull(),
  paused: integer('paused', { mode: 'boolean' }).notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** The id of the settings row. */
export const SETTINGS_ROW = 1

/**
 * The owner's named places (#509): a label, a centre and a radius in metres; one may count as
 * home. Settings, not readings: kept until the owner deletes one. Never in an event or a log.
 */
export const places = sqliteTable('presence_places', {
  /** A UUIDv7. */
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  lat: real('lat').notNull(),
  lon: real('lon').notNull(),
  radiusM: integer('radius_m').notNull(),
  home: integer('home', { mode: 'boolean' }).notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * Raw: the last location fix Telegram brought (#509), one row at most (id 1, replaced each
 * time), with the place it fell in. No track: the fix before it is gone. Kept 24 hours.
 */
export const fixes = sqliteTable('presence_fixes', {
  id: integer('id').primaryKey(),
  lat: real('lat').notNull(),
  lon: real('lon').notNull(),
  accuracyM: real('accuracy_m'),
  live: integer('live', { mode: 'boolean' }).notNull(),
  /** The place the fix fell in, or null. */
  placeId: text('place_id'),
  takenAt: text('taken_at').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** The id of the one fix row. */
export const FIX_ROW = 1
