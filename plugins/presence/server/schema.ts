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

/**
 * The portal's one settings row (id 1): the away time and the pause, and Find My's settings
 * (ADR-0084): when Apple was last asked, whether Apple refused a sign-in, and since when the
 * Apple sign-in has held and when Apple ended it (ADR-0086 decision 6). The phone pull's columns
 * (find_my_minutes, phone_device_id, phone_pulled_at) are no longer read or written; #1409 drops
 * them. The sessions and keys themselves are secrets, never here.
 */
export const settings = sqliteTable('presence_settings', {
  id: integer('id').primaryKey(),
  awayAfterMinutes: integer('away_after_minutes').notNull(),
  paused: integer('paused', { mode: 'boolean' }).notNull(),
  /** Minutes between pulls of the phone's location, 5 to 30. */
  findMyMinutes: integer('find_my_minutes').notNull().default(10),
  /** Minutes between asks for the items' reports, 15 to 60. */
  itemsMinutes: integer('items_minutes').notNull().default(20),
  /** Apple's id of the device that is the phone; null until the owner picks one. */
  phoneDeviceId: text('phone_device_id'),
  /** When Find Devices was last asked: kept across restarts, so a restart never asks early. */
  phonePulledAt: text('phone_pulled_at'),
  /** When the Find My network was last asked. */
  itemsAskedAt: text('items_asked_at'),
  /** Apple refused the phone account's session: the owner has to sign in again. */
  applePhoneReauth: integer('apple_phone_reauth', { mode: 'boolean' }).notNull().default(false),
  appleItemsReauth: integer('apple_items_reauth', { mode: 'boolean' }).notNull().default(false),
  /** When the Apple sign-in's session began (ADR-0086 decision 6); null while none is held. */
  appleSince: text('apple_since'),
  /** When Apple ended the last session; null unless it wants a new sign-in. */
  appleEndedAt: text('apple_ended_at'),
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

/**
 * The owner's Find My items (O45, ADR-0084): a label that starts from the export's name, which
 * is outside text. Settings, not readings: kept until the owner removes one. An item's key is
 * never here: it lives in the secret `presence.item-keys`, under this row's id.
 */
export const items = sqliteTable('presence_items', {
  /** A UUIDv7. */
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  addedAt: text('added_at').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * Raw: each item's last report from the Find My network, one row per item, replaced by each
 * newer report, with the place it fell in. No track. Kept 24 hours after it was reported.
 */
export const itemReports = sqliteTable(
  'presence_item_reports',
  {
    /** A UUIDv7. */
    id: text('id').primaryKey(),
    itemId: text('item_id').notNull().unique(),
    lat: real('lat').notNull(),
    lon: real('lon').notNull(),
    accuracyM: real('accuracy_m'),
    reportedAt: text('reported_at').notNull(),
    /** The place the report fell in, or null. */
    placeId: text('place_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('presence_item_reports_reported_at').on(t.reportedAt)],
)

/** An item reached a named place, or left it. */
export const ITEM_CHANGE_KINDS = ['at', 'left'] as const

/**
 * Derived: each item's arrival at and departure from a named place, with the owner's day. Kept
 * 400 days.
 */
export const itemChanges = sqliteTable(
  'presence_item_changes',
  {
    /** A UUIDv7. */
    id: text('id').primaryKey(),
    itemId: text('item_id').notNull(),
    kind: text('kind', { enum: ITEM_CHANGE_KINDS }).notNull(),
    placeId: text('place_id').notNull(),
    at: text('at').notNull(),
    day: text('day').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('presence_item_changes_at').on(t.at),
    index('presence_item_changes_item').on(t.itemId, t.at),
  ],
)
