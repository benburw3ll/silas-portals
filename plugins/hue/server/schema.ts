// Hue's tables (ADR-0012). hue_onsince: when each room or zone was last seen turning on. The
// poll keeps it: a row exists while any light in the room is on, and goes when the room is seen
// off. The bridge's group ids and names only. hue_holds: hue.lightFor's rooms (#160).
// hue_locks and hue_lock_rooms: room and set locks with their snapshots (#489, #642).
// hue_kept_lights: saved states a lock's restore gave up on, until put back or a week (#656).
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const onSince = sqliteTable('hue_onsince', {
  /** The bridge's id for the room or zone. */
  room: text('room').primaryKey(),
  name: text('name').notNull(),
  /** UTC. */
  since: text('since').notNull(),
  /**
   * The group's type, `Room` or `Zone` (#584): the daily line counts rooms only. Null on a row
   * written before it was kept, until the next poll fills it.
   */
  type: text('type'),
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

/** A light as it was before a lock changed it: the fields a restore puts back. */
export interface SnapLight {
  on: boolean
  bri?: number
  colormode?: string
  xy?: number[]
  ct?: number
  hue?: number
  sat?: number
}

/**
 * A room lock (#489): one row per caller's key. `state` is `locking` while its lights turn to the
 * colour, `held` once all have, and `restoring` once it ended and the room is being put back
 * (then `restore_until` says when the poll stops trying). Ids, times and numbers only.
 */
export const locks = sqliteTable('hue_locks', {
  /** The caller's id for this lock (the nudge engine's "<nudge name>:<day>"). */
  key: text('key').primaryKey(),
  /** The bridge's id for the room or zone. */
  room: text('room').notNull(),
  /** UTC. */
  startedAt: text('started_at').notNull(),
  fadeMinutes: integer('fade_minutes').notNull(),
  /** "#rrggbb". */
  colour: text('colour').notNull(),
  state: text('state', { enum: ['locking', 'held', 'restoring'] }).notNull(),
  /** UTC; null until restoring. */
  restoreUntil: text('restore_until'),
  /**
   * Per light id, the minutes a changed light waits before the lock sets it back (#672): 0 at
   * once, null never while the lock holds. Null (or a light not named): at once.
   */
  backAfter: text('back_after', { mode: 'json' }).$type<Record<string, number | null>>(),
})

/**
 * A light's saved state kept after its restore gave up while still trying it (#656): one row per
 * light id, until a poll reads the light back as that state (it is written back while it still
 * reads as it did when kept) or changed since, a new lock takes it as its original, or `until`
 * passes. Ids, times and numbers only.
 */
export const keptLights = sqliteTable('hue_kept_lights', {
  /** The bridge's light id. */
  light: text('light').primaryKey(),
  /** The light as it was before the lock: what goes back. */
  snapshot: text('snapshot', { mode: 'json' }).$type<SnapLight>().notNull(),
  /**
   * The light's last reading when it was kept (what the lock left on it): a light that returns
   * reading anything else was changed since and is left alone. Never written to a light.
   */
  seen: text('seen', { mode: 'json' }).$type<SnapLight>().notNull(),
  /** UTC. */
  keptAt: text('kept_at').notNull(),
  /** UTC: when the row goes, back or not. */
  until: text('until').notNull(),
})

/**
 * A locked room's one snapshot (#489), taken before its first lock changed any light and kept
 * until its last lock ends and the room is put back: JSON `{ "<light id>": SnapLight }`.
 */
export const lockRooms = sqliteTable('hue_lock_rooms', {
  /** The bridge's id for the room or zone. */
  room: text('room').primaryKey(),
  snapshot: text('snapshot', { mode: 'json' }).$type<Record<string, SnapLight>>().notNull(),
  /** UTC. */
  takenAt: text('taken_at').notNull(),
})
