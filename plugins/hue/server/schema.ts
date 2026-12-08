// Hue's tables (ADR-0012). hue_onsince: when each room or zone was last seen turning on. The
// poll keeps it: a row exists while any light in the room is on, and goes when the room is seen
// off. The bridge's group ids and names only. hue_holds: hue.lightFor's rooms (#160).
// hue_locks and hue_lock_rooms: room and set locks with their snapshots (#489, #642).
// hue_kept_lights: saved states a lock's restore gave up on, until put back or a week (#656).
// hue_themes: the owner's own light themes; hue_effects: running animations (#938).
// hue_all_off: the lights the all-lights switch turned off, to put back as they were.
// hue_after_lock: what a rule left for a light a lock holds, given to it when the lock ends (#1257).
// hue_signals and hue_signal_lights: signals, a light that shows something happened (#1259).
// hue_room_timers: a room's own timer, off after a set time with a warning (#1240).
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
  /**
   * UTC: when the owner pressed Keep on its timer's warning (#1240), so it stays on until turned
   * off. It goes with the row when the room is seen off, so the next time its timer starts afresh.
   */
  keptAt: text('kept_at'),
})

/**
 * A room's own timer (#1240): turned on for any reason, its lights go off by themselves after
 * `off_after_minutes`, with a warning `warn_minutes` before (0: none). One row per room the owner
 * set one for; every room starts with none. Ids and numbers only.
 */
export const roomTimers = sqliteTable('hue_room_timers', {
  /** The bridge's id for the room (a Room, never a Zone). */
  room: text('room').primaryKey(),
  /** 5–720. */
  offAfterMinutes: integer('off_after_minutes').notNull(),
  /** 0–60, shorter than the timer. */
  warnMinutes: integer('warn_minutes').notNull(),
  /** UTC. */
  updatedAt: text('updated_at').notNull(),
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

/**
 * A state a rule gave a light while a lock held it (ADR-0068 decision 1): only what it asked for,
 * so it lies over the light's state from before the lock. One colour mode at most.
 */
export interface KeptState {
  on?: boolean
  bri?: number
  colormode?: 'xy' | 'ct' | 'hs'
  xy?: number[]
  ct?: number
  hue?: number
  sat?: number
}

/**
 * An automation's change to a light an active lock holds (#1257, ADR-0068 decision 1): not sent
 * but kept here, one row per light id with the latest state (a later change lies over an earlier
 * one), and given to the light over its snapshot when the last lock holding it ends. The row goes
 * with that lock's last rows (`finish` in lock.ts), applied or handed on to `hue_kept_lights`.
 * Ids, a time and a light's state only.
 */
export const afterLock = sqliteTable('hue_after_lock', {
  /** The bridge's light id. */
  light: text('light').primaryKey(),
  state: text('state', { mode: 'json' }).$type<KeptState>().notNull(),
  /** UTC: when a rule last changed it. */
  keptAt: text('kept_at').notNull(),
})

/**
 * The owner's own light themes (#938): `own-<n>`, after the built-in ones in presets.ts. Colours
 * as JSON `["#rrggbb", …]` (at most six), a white in kelvin and a brightness in percent.
 */
export const themes = sqliteTable('hue_themes', {
  /** `own-<n>`. */
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  colors: text('colors', { mode: 'json' }).$type<string[]>().notNull(),
  /** 2000–6500. */
  kelvin: integer('kelvin').notNull(),
  /** 1–100 %. */
  brightness: integer('brightness').notNull(),
  /** UTC. */
  updatedAt: text('updated_at').notNull(),
})

/** What an animation keeps beside its snapshot (#938): its lights in turn and its palette. */
export interface EffectState {
  /** The lights it animates, in the bridge's order for the room. */
  order: string[]
  /** drift: the theme's colours, white and brightness (1–254), copied when it started. */
  colors?: string[]
  kelvin?: number
  /** drift: the theme's brightness; breathe: the room's own level it swells and fades around. */
  bri?: number
  /** breathe: no light was on when it started, so it turns the room on. */
  wake?: boolean
}

/**
 * The lights the all-lights switch turned off: one row, the lights that were on as they were
 * then, as JSON `{ "<light id>": SnapLight }`, so switching it back on puts them back as they
 * were. Written when the switch turns lights off, gone once it puts them back. Ids, a time and
 * the lights' own states only.
 */
export const allOff = sqliteTable('hue_all_off', {
  /** Always 1. */
  id: integer('id').primaryKey(),
  snapshot: text('snapshot', { mode: 'json' }).$type<Record<string, SnapLight>>().notNull(),
  /** UTC: when the switch turned them off. */
  at: text('at').notNull(),
})

/**
 * A room's running animation (#938): one row per room or zone ("0" is every light), until it is
 * stopped or ends. `snapshot` is its lights as they were before the first animation of a run
 * changed them (a new animation in its place keeps it), as JSON `{ "<light id>": SnapLight }`.
 * The job steps every row, so an animation picks up again after a restart. Ids, times, numbers
 * and the lights' own states only.
 */
export const effects = sqliteTable('hue_effects', {
  /** The bridge's id for the room or zone, or "0". */
  room: text('room').primaryKey(),
  effect: text('effect', {
    enum: ['drift', 'aurora', 'breathe', 'candle', 'party', 'colorloop', 'sunrise'],
  }).notNull(),
  /** drift's theme id; null for the others. */
  theme: text('theme'),
  speed: text('speed', { enum: ['slow', 'medium', 'fast'] }).notNull(),
  /** UTC. */
  startedAt: text('started_at').notNull(),
  /** UTC: when it ends by itself (sunrise, or `minutes`); null while it runs until stopped. */
  endsAt: text('ends_at'),
  snapshot: text('snapshot', { mode: 'json' }).$type<Record<string, SnapLight>>().notNull(),
  state: text('state', { mode: 'json' }).$type<EffectState>().notNull(),
})

/** A signal's colour (#1259): a hue and a saturation, or a white, as the bridge counts them. */
export type SignalColour = { hue: number; sat: number } | { ct: number }

/**
 * A signal (#1259, ADR-0068 decision 6): a light or a room that shows a colour until it is
 * cleared, one row per caller's key. Its lights are in `hue_signal_lights`. Ids, a colour, times
 * and the caller's key only.
 */
export const signals = sqliteTable('hue_signals', {
  /** The caller's id for this signal; hue.clearSignal ends it. */
  key: text('key').primaryKey(),
  targetKind: text('target_kind', { enum: ['light', 'room'] }).notNull(),
  /** The bridge's id for the light, or for the room or zone. */
  targetId: text('target_id').notNull(),
  colour: text('colour', { mode: 'json' }).$type<SignalColour>().notNull(),
  show: text('show', { enum: ['steady', 'pulse', 'flash'] }).notNull(),
  /** UTC: when it clears by itself; null while it holds until cleared. */
  until: text('until'),
  /** UTC. */
  startedAt: text('started_at').notNull(),
})

/**
 * A light a signal holds (#1259): one row per light id, one signal per light. `snapshot` is the
 * light as it was before the signal showed on it (what goes back when it clears); null while the
 * signal waits for a lock on the light to end. `kept` is a rule's change to the light while the
 * signal showed (ADR-0068 decision 1), given to it over the snapshot when the signal clears.
 * Ids, times and the light's own states only.
 */
export const signalLights = sqliteTable('hue_signal_lights', {
  /** The bridge's light id. */
  light: text('light').primaryKey(),
  /** The signal's key. */
  key: text('key').notNull(),
  snapshot: text('snapshot', { mode: 'json' }).$type<SnapLight>(),
  kept: text('kept', { mode: 'json' }).$type<KeptState>(),
  /** UTC: when the signal last showed on it; null while it waits. */
  shownAt: text('shown_at'),
})
