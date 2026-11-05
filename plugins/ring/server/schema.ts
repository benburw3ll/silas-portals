// Ring's tables (ADR-0012). Ids are Ring's, kept as strings (its event ids don't fit a JS number).
// Images and clips live in ctx.blobs (ADR-0016); these rows say which blob is what. Times are
// UTC ISO strings.
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** Each camera as Ring (or v0.1's server) last listed it, in Ring's order. */
export const cameras = sqliteTable('ring_cameras', {
  id: text('id').primaryKey(),
  /** Ring's order: the widget shows the first camera, as v0.1 did. */
  position: integer('position').notNull(),
  name: text('name').notNull(),
  model: text('model'),
  /** Battery %, or null for a wired camera. */
  battery: real('battery'),
  onBattery: integer('on_battery', { mode: 'boolean' }).notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** Doorbell rings, motion and live views, as Ring's history lists them. */
export const events = sqliteTable(
  'ring_events',
  {
    /** Ring's ding id. */
    id: text('id').primaryKey(),
    cameraId: text('camera_id').notNull(),
    kind: text('kind').notNull(),
    detection: text('detection'),
    at: text('at').notNull(),
    recording: text('recording'),
    /** Who read it first: v0.1's server (shadow mode) or core's own Ring client. */
    source: text('source', { enum: ['v0.1', 'core'] }).notNull(),
  },
  (t) => [index('ring_events_camera_at').on(t.cameraId, t.at)],
)

/** The latest snapshot of each camera; older ones are deleted from the blobs. */
export const snapshots = sqliteTable('ring_snapshots', {
  cameraId: text('camera_id').primaryKey(),
  blobId: text('blob_id'),
  /** When the camera took it. */
  takenAt: text('taken_at'),
  /** When a fresh one was last asked for, failed or not: a battery camera waits an hour from it. */
  triedAt: text('tried_at'),
})

/** Recorded clips fetched once from Ring and kept. */
export const clips = sqliteTable('ring_clips', {
  eventId: text('event_id').primaryKey(),
  blobId: text('blob_id').notNull(),
  savedAt: text('saved_at').notNull(),
})

/** One row (id 1): the connection to Ring (or v0.1's server) and the last good read. */
export const state = sqliteTable('ring_state', {
  id: integer('id').primaryKey(),
  connection: text('connection', {
    enum: ['ok', 'down', 'signed_out', 'reauth_needed'],
  }).notNull(),
  since: text('since'),
  message: text('message'),
  /** When cameras and events were last read. */
  readAt: text('read_at'),
})
