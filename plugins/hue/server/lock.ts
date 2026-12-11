// Room locks (#489): hue.lock turns a room to a colour light by light, each poll sets back what
// was changed, and hue.unlock puts every light back from the snapshot taken before the first
// change. hue.cue makes a room breathe without changing it.
// Lock sets (#642, ADR-0037 decision 8): a lock given `lights` is a scope of its own, `set-` and
// a hash of its key, in the same two tables as a room. One original per light: a scope's
// snapshot of a light another scope already saved is a copy of that saved state, never the
// colour it shows now. A light several active scopes hold shows the oldest one's colour and is
// written at most once a poll, and a restore leaves out a light another active scope holds.
// - One snapshot per room, written with its first lock row in one batch before any light
//   changes; a room is put back only when its last lock ends.
// - Rows go only after the room is back (or the restore's time ran out), so a room is never left
//   in the colour with no row for a later poll to end it.
// - Every step that reads and writes these tables runs one at a time (`serial`), so a lock, an
//   unlock and the poll never interleave between a read and the write that depends on it.
// Back after (#672): a lock's `backAfter` gives a light minutes to wait, once it has shown the
// lock's state and is then found changed, before the keep step sets it back. The wait is only a
// skip inside the keep step of an active lock: nothing is scheduled, so nothing can land after
// the lock ends, and the restore is untouched.
// Kept lights (#656): a restore that gives up keeps the saved state of each light it was still
// trying (unreachable or refused, reachable now or not) and not changed since, in
// `hue_kept_lights`, written with the rows' delete, beside its last reading. The poll writes one
// back while it is reachable and still reads so, and drops the row only once a later reading
// shows it back, or changed since (then it is left as it is). A new lock takes a kept state as
// its original and the row goes (the lock's snapshot owes it now). A row ends after a week, so a
// lamp that never returns leaves nothing behind. Nothing else writes from it.
// After the lock (#1257, ADR-0068 decision 1 and condition 7): `gate` is the one door every
// light-changing action's writes go through. The owner's own change (`ctx.automation` null: the
// body, Silas, a door) passes as it is, and the game sets it back as above. An automation's write
// to a light an active lock holds is not sent: its state lies over any kept before in
// `hue_after_lock`, and the call answers as done. The light shows the lock meanwhile, so the poll
// sees no change and counts none. When the last lock holding it ends, the restore gives it its
// snapshot with that state over it; the row goes with that lock's last rows.
// Signals (#1259, signal.ts) are one level below: a lock that starts on a light a signal shows on
// takes the signal's saved state as its original (and a rule's change the signal kept, into
// `hue_after_lock`), and the signal waits until the lock's rows are gone. `gate` keeps a rule's
// change to a light a signal shows on, on the signal's row, the same way.
// Logs and events carry room ids, light counts and times only: never names, keys or snapshots.
import { createHash } from 'node:crypto'
import type { BatchItem } from 'drizzle-orm/batch'
import { ActionError, clamp, type PluginContext } from '@silas/sdk'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { lockChanged } from '../contract.ts'
import type { HueBridge, LightState } from './bridge.ts'
import { kindOf, type Groups, type Lights } from './model.ts'
import { xyFor } from './paint.ts'
import {
  afterLock,
  holds,
  keptLights,
  lockRooms,
  locks,
  signalLights,
  type KeptState,
  type SnapLight,
} from './schema.ts'
import { lightPut, type Put } from './send.ts'

/** A lock nobody ends ends by itself after this long: the net for a caller that never unlocks. */
const LOCK_MAX_MS = 20 * 3_600_000
/** How long the poll keeps trying to put a room back after its last lock ended. */
const RESTORE_MS = 10 * 60_000
/** A light that was off comes on at 40% (the bridge counts 1–254). */
const OFF_LIGHT_BRI = Math.round(0.4 * 254)
/** The bridge's lowest brightness: what a light that can't show a colour is dimmed to. */
const LOWEST_BRI = 1
/** Transition times, in the bridge's tenths of a second. */
const LOCK_TT = 30
const RESTORE_TT = 20
/** The bridge rounds xy to 4 decimals and clamps it to the lamp's gamut. */
const XY_TOLERANCE = 0.02
/** Accepted writes that change nothing before the keep step leaves a light as it is. */
const STUCK_AFTER = 3
/** Restore passes made before a restore past its restore_until gives up. */
const MIN_PASSES = 3
/** How long a light unreachable through its restore keeps its saved state (#656). */
const KEEP_MS = 7 * 86_400_000
/**
 * Put-back writes (refused, or accepted and found changing nothing) before a kept light is left
 * alone in this process; its row stays until it ends.
 */
const KEPT_TRIES = 3

type Lock = typeof locks.$inferSelect
/** Writes that land together, at least one. */
type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
type RoomRow = typeof lockRooms.$inferSelect

/** What a lock shows on one light; `none` for a light it leaves as it was. */
type Target =
  | { kind: 'colour'; xy: [number, number]; body: Record<string, unknown> }
  | { kind: 'dim'; body: Record<string, unknown> }
  | { kind: 'none' }

export const SnapLightSchema = z.object({
  on: z.boolean(),
  bri: z.number().optional(),
  colormode: z.string().optional(),
  xy: z.array(z.number()).length(2).optional(),
  ct: z.number().optional(),
  hue: z.number().optional(),
  sat: z.number().optional(),
})

/** A light id as the bridge gives it: it goes into a bridge path. */
const LIGHT_ID = /^\d{1,4}$/

const SET_PREFIX = 'set-'

/** Whether a scope is a lock's own set of lights, not a bridge group. */
const isSet = (scope: string) => scope.startsWith(SET_PREFIX)

/**
 * A set's scope id: derived from its key, so the same key is the same set, but never the key
 * itself. A bridge group id is digits only, so the two never collide.
 */
export function setScopeOf(key: string): string {
  return SET_PREFIX + createHash('sha256').update(key).digest('hex').slice(0, 16)
}

/** A room's snapshot as stored; a light that doesn't read is left out. */
function snapshotOf(row: RoomRow): Record<string, SnapLight> {
  const out: Record<string, SnapLight> = {}
  const raw: unknown = row.snapshot
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, value] of Object.entries(raw)) {
    const parsed = SnapLightSchema.safeParse(value)
    if (LIGHT_ID.test(id) && parsed.success) out[id] = snapOf(parsed.data)
  }
  return out
}

/** A kept light's saved state as stored, or undefined when it doesn't read. */
function keptSnapOf(row: typeof keptLights.$inferSelect): SnapLight | undefined {
  const parsed = SnapLightSchema.safeParse(row.snapshot)
  return LIGHT_ID.test(row.light) && parsed.success ? snapOf(parsed.data) : undefined
}

/**
 * Each light whose restore gave up (#656) and still reads as its lock left it, with its kept
 * state: a signal that starts on one takes that as its original, as a new lock does, never the
 * lock's colour it still shows.
 */
export async function keptOriginals(
  ctx: PluginContext,
  lights: Lights,
): Promise<Map<string, SnapLight>> {
  const now = ctx.now().getTime()
  const out = new Map<string, SnapLight>()
  for (const row of await ctx.db.select().from(keptLights)) {
    const snap = keptSnapOf(row)
    const seen = SnapLightSchema.safeParse(row.seen)
    const light = lights[row.light]
    if (snap === undefined || !seen.success || light === undefined) continue
    if (Date.parse(row.until) <= now || !restored(light.state, snapOf(seen.data))) continue
    out.set(row.light, snap)
  }
  return out
}

/**
 * A signal's saved state of a light (#1259), as stored: undefined while the signal waits, or
 * when it doesn't read.
 */
export function signalSnapOf(row: typeof signalLights.$inferSelect): SnapLight | undefined {
  if (row.snapshot === null) return undefined
  const parsed = SnapLightSchema.safeParse(row.snapshot)
  return LIGHT_ID.test(row.light) && parsed.success ? snapOf(parsed.data) : undefined
}

/** The highest wait `hue.lock` takes, in minutes. */
const MAX_BACK_AFTER = 120

/**
 * A lock's waits as stored: per light id, minutes or null (never). A light the record doesn't
 * name, or an entry that doesn't read, is left out: that light is set back at once, as before.
 */
function backAfterOf(row: Lock): Record<string, number | null> {
  const out: Record<string, number | null> = {}
  const raw: unknown = row.backAfter
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, v] of Object.entries(raw)) {
    if (!LIGHT_ID.test(id)) continue
    if (v === null || (Number.isInteger(v) && v >= 0 && v <= MAX_BACK_AFTER)) {
      out[id] = v as number | null
    }
  }
  return out
}

/** A value as the bridge takes it: a whole number inside the range. */
const clampRound = (v: number, min: number, max: number) => clamp(Math.round(v), min, max)

const has = (snapshot: Record<string, SnapLight>, id: string) => Object.hasOwn(snapshot, id)

/** The fields a restore puts back, as a light reports them. */
export function snapOf(st: LightState): SnapLight {
  const out: SnapLight = { on: st.on }
  if (st.bri !== undefined) out.bri = st.bri
  if (st.colormode !== undefined) out.colormode = st.colormode
  if (st.xy?.length === 2) out.xy = st.xy
  if (st.ct !== undefined) out.ct = st.ct
  if (st.hue !== undefined) out.hue = st.hue
  if (st.sat !== undefined) out.sat = st.sat
  return out
}

/** The lock's lights in the bridge's order for the room, then any the room no longer lists. */
function orderOf(snapshot: Record<string, SnapLight>, groups: Groups, room: string): string[] {
  const listed = (groups[room]?.lights ?? []).filter((id) => has(snapshot, id))
  return [...listed, ...Object.keys(snapshot).filter((id) => !listed.includes(id))]
}

/** When light `index` of `count` turns: spread evenly over the fade, the first at once. */
function dueAt(index: number, count: number, rows: readonly Lock[]): number {
  return Math.min(
    ...rows.map(
      (r) =>
        Date.parse(r.startedAt) + (count > 1 ? (index * r.fadeMinutes * 60_000) / (count - 1) : 0),
    ),
  )
}

/** The room shows the colour of its oldest lock. */
const oldest = (rows: readonly Lock[]) =>
  rows.reduce((a, b) => (Date.parse(b.startedAt) < Date.parse(a.startedAt) ? b : a))

function targetOf(snap: SnapLight, light: Lights[string], colour: string): Target {
  if (kindOf(light) === 'color') {
    const xy = xyFor(colour, light)
    const bri = snap.on ? {} : { bri: OFF_LIGHT_BRI }
    return { kind: 'colour', xy, body: { on: true, xy, ...bri, transitiontime: LOCK_TT } }
  }
  // Whites or brightness only: dimmed when it was on, left off when it was off.
  if (!snap.on) return { kind: 'none' }
  return { kind: 'dim', body: { on: true, bri: LOWEST_BRI, transitiontime: LOCK_TT } }
}

const near = (a: readonly number[] | undefined, b: readonly number[], tolerance: number) =>
  a?.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? Number.NaN)) <= tolerance)

/** Whether a light shows what the lock set on it. */
function shows(st: LightState, t: Target): boolean {
  if (t.kind === 'none' || !st.on) return false
  if (t.kind === 'dim') return (st.bri ?? 255) <= LOWEST_BRI + 1
  return (st.colormode === undefined || st.colormode === 'xy') && near(st.xy, t.xy, XY_TOLERANCE)
}

const modeOf = (s: SnapLight) =>
  s.colormode ?? (s.xy !== undefined ? 'xy' : s.ct !== undefined ? 'ct' : undefined)

/** Whether a light is back as its snapshot has it. */
function restored(st: LightState, s: SnapLight): boolean {
  if (!s.on) return !st.on
  if (!st.on) return false
  if (s.bri !== undefined && !near([st.bri ?? -10], [s.bri], 2)) return false
  const mode = modeOf(s)
  // A light keeps reporting its other mode's fields: the mode it shows decides.
  if (mode !== undefined && st.colormode !== undefined && st.colormode !== mode) return false
  if (mode === 'xy' && s.xy !== undefined) return near(st.xy, s.xy, XY_TOLERANCE)
  if (mode === 'ct' && s.ct !== undefined) return near([st.ct ?? -10], [s.ct], 5)
  if (mode === 'hs') return near([st.hue ?? -1e3, st.sat ?? -10], [s.hue ?? 0, s.sat ?? 0], 3)
  return true
}

/**
 * The write that puts a light back: its colour mode's own fields and brightness. An off light
 * gets them too as it turns off, so it comes on next time as it was, not in the lock's colour.
 */
export function restoreBody(s: SnapLight): Record<string, unknown> {
  const body: Record<string, unknown> = { on: s.on }
  if (s.bri !== undefined) body.bri = clampRound(s.bri, 1, 254)
  const mode = modeOf(s)
  const [x, y] = s.xy ?? []
  if (mode === 'xy' && x !== undefined && y !== undefined) {
    body.xy = [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))]
  } else if (mode === 'ct' && s.ct !== undefined) body.ct = clampRound(s.ct, 153, 500)
  else if (mode === 'hs' && s.hue !== undefined && s.sat !== undefined) {
    body.hue = clampRound(s.hue, 0, 65535)
    body.sat = clampRound(s.sat, 0, 254)
  }
  body.transitiontime = RESTORE_TT
  return body
}

/** A number the bridge can take, or undefined. */
const numberIn = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/**
 * The state a write gives a light (#1257): on or off, a brightness, and one colour (xy, then a
 * white, then hue and saturation, as the bridge ranks them). Undefined for a write that gives no
 * state (an effect, an alert, a transition alone): nothing is kept for it.
 */
function keptOf(body: Readonly<Record<string, unknown>>): KeptState | undefined {
  const out: KeptState = {}
  if (typeof body.on === 'boolean') out.on = body.on
  const bri = numberIn(body.bri)
  if (bri !== undefined) out.bri = clampRound(bri, 1, 254)
  const [x, y, ...more] = Array.isArray(body.xy) ? (body.xy as unknown[]).map(numberIn) : []
  const ct = numberIn(body.ct)
  const hue = numberIn(body.hue)
  const sat = numberIn(body.sat)
  if (x !== undefined && y !== undefined && more.length === 0) {
    out.colormode = 'xy'
    out.xy = [clamp(x, 0, 1), clamp(y, 0, 1)]
  } else if (ct !== undefined) {
    out.colormode = 'ct'
    out.ct = clampRound(ct, 153, 500)
  } else if (hue !== undefined || sat !== undefined) {
    out.colormode = 'hs'
    if (hue !== undefined) out.hue = clampRound(hue, 0, 65535)
    if (sat !== undefined) out.sat = clampRound(sat, 0, 254)
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/**
 * A later kept state over an earlier one: what the light would show had both been sent. A hue
 * or a saturation alone keeps the other from an earlier hue and saturation.
 */
function overKept(was: KeptState, next: KeptState): KeptState {
  const out: KeptState = {}
  const on = next.on ?? was.on
  if (on !== undefined) out.on = on
  const bri = next.bri ?? was.bri
  if (bri !== undefined) out.bri = bri
  const c = next.colormode === undefined ? was : next
  if (c.colormode === undefined) return out
  out.colormode = c.colormode
  if (c.colormode === 'xy' && c.xy !== undefined) out.xy = c.xy
  else if (c.colormode === 'ct' && c.ct !== undefined) out.ct = c.ct
  else if (c.colormode === 'hs') {
    const same = was.colormode === 'hs'
    const hue = c.hue ?? (same ? was.hue : undefined)
    const sat = c.sat ?? (same ? was.sat : undefined)
    if (hue !== undefined) out.hue = hue
    if (sat !== undefined) out.sat = sat
  }
  return out
}

/**
 * A light's state from before its lock (or its signal, #1259) with a rule's kept state over it:
 * what it goes back to.
 */
export function withKept(snap: SnapLight, kept: KeptState | undefined): SnapLight {
  if (kept === undefined) return snap
  const out: SnapLight = { ...snap, on: kept.on ?? snap.on }
  if (kept.bri !== undefined) out.bri = kept.bri
  if (kept.colormode === 'xy' && kept.xy !== undefined) {
    out.colormode = 'xy'
    out.xy = kept.xy
  } else if (kept.colormode === 'ct' && kept.ct !== undefined) {
    out.colormode = 'ct'
    out.ct = kept.ct
  } else if (kept.colormode === 'hs') {
    out.colormode = 'hs'
    out.hue = kept.hue ?? snap.hue ?? 0
    out.sat = kept.sat ?? snap.sat ?? 254
  }
  return out
}

/** A kept state as stored (a JSON column), or undefined when it doesn't read. */
export function keptStateOf(raw: unknown): KeptState | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  return keptOf(raw as Record<string, unknown>)
}

/** A kept state as stored, or undefined when it doesn't read. */
function keptRowOf(row: typeof afterLock.$inferSelect): KeptState | undefined {
  return LIGHT_ID.test(row.light) ? keptStateOf(row.state) : undefined
}

const LIGHT_PUT = /^\/lights\/(\d{1,4})\/state$/
const GROUP_PUT = /^\/groups\/(\d{1,4})\/action$/
/** A scene's light state sent to a free light, in the bridge's tenths of a second. */
const SCENE_TT = 4

/** What `gate` lets through. */
export interface Gated {
  /** The writes to send now. */
  send: Put[]
  /** The lights whose change waits for their lock. */
  kept: ReadonlySet<string>
  /** True when `send` is the writes as given: nothing waits and no room was split. */
  whole: boolean
}

/** A light write; false when the bridge refused it or didn't answer. Signals' writes too. */
export async function put(bridge: HueBridge, id: string, body: Record<string, unknown>) {
  try {
    return (await bridge.put(`/lights/${id}/state`, body)) === null
  } catch (err) {
    if (!(err instanceof ActionError)) throw err
    return false
  }
}

/**
 * Which active scopes hold each light. A scope is active while it has a lock that isn't
 * restoring; a light held by several shows the colour of the one whose oldest active lock started
 * first (ties by scope id), so the locks agree on what it shows.
 */
function holdingOf(roomRows: readonly RoomRow[], rows: readonly Lock[]) {
  const first = new Map<string, Lock>()
  for (const r of rows) {
    if (r.state === 'restoring') continue
    const had = first.get(r.room)
    if (had === undefined || Date.parse(r.startedAt) < Date.parse(had.startedAt)) {
      first.set(r.room, r)
    }
  }
  // Each active scope's lock rows' waits (#672).
  const waits = new Map<string, Record<string, number | null>[]>()
  for (const r of rows) {
    if (r.state !== 'restoring') waits.set(r.room, [...(waits.get(r.room) ?? []), backAfterOf(r)])
  }
  const holders = new Map<string, string[]>()
  for (const rr of roomRows) {
    if (!first.has(rr.room)) continue
    for (const id of Object.keys(snapshotOf(rr))) {
      holders.set(id, [...(holders.get(id) ?? []), rr.room])
    }
  }
  const startOf = (scope: string) => {
    const r = first.get(scope)
    return r === undefined ? Number.POSITIVE_INFINITY : Date.parse(r.startedAt)
  }
  const oldestOf = (id: string) =>
    holders
      .get(id)
      ?.reduce((a, b) => (startOf(b) < startOf(a) || (startOf(b) === startOf(a) && b < a) ? b : a))
  return {
    /** The colour a held light shows: its oldest holder's; undefined when no active lock holds it. */
    colourOf: (id: string) => {
      const scope = oldestOf(id)
      return scope === undefined ? undefined : first.get(scope)?.colour
    },
    /** Whether a scope other than `scope` with an active lock holds the light. */
    heldElsewhere: (scope: string, id: string) => (holders.get(id) ?? []).some((s) => s !== scope),
    /** Every light an active lock holds now. */
    held: () => new Set(holders.keys()),
    /**
     * How many minutes a changed light waits before it is set back: the shortest any active lock
     * holding it gives (one that doesn't name it gives 0); null when every one says never.
     */
    waitOf: (id: string): number | null => {
      let min = Number.POSITIVE_INFINITY
      let any = false
      for (const scope of holders.get(id) ?? []) {
        for (const w of waits.get(scope) ?? []) {
          any = true
          const v = Object.hasOwn(w, id) ? w[id] : 0
          // Null is never.
          min = Math.min(min, v ?? Number.POSITIVE_INFINITY)
        }
      }
      if (!any) return 0
      return min === Number.POSITIVE_INFINITY ? null : min
    },
  }
}

/**
 * The state another scope saved for a light (the oldest snapshot that has it), or undefined:
 * what a new snapshot copies instead of the colour a lock shows on it now.
 */
function savedElsewhere(
  roomRows: readonly RoomRow[],
  scope: string,
  id: string,
): SnapLight | undefined {
  const others = roomRows
    .filter((r) => r.room !== scope)
    .sort((a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt) || (a.room < b.room ? -1 : 1))
  for (const r of others) {
    const saved = snapshotOf(r)[id]
    if (saved !== undefined) return saved
  }
  return undefined
}

export interface LockInput {
  /** A room's or zone's bridge id; with `lights`, its lights join the set. */
  room?: string | undefined
  /** Bridge light ids: the lock is a set of its own. */
  lights?: readonly string[] | undefined
  key: string
  fadeMinutes: number
  colour: string
  /** Per light id, the minutes a changed light waits before it is set back (#672). */
  backAfter?: Readonly<Record<string, number | null>> | undefined
}

/** What every keep step in one pass shares. */
interface Shared {
  colourOf: (id: string) => string | undefined
  waitOf: (id: string) => number | null
  writtenNow: Set<string>
}

export function createLocks(bridgeFor: (ctx: PluginContext) => Promise<HueBridge>) {
  // One step at a time, per core process (core runs one of each plugin).
  let queue: Promise<unknown> = Promise.resolve()
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn)
    queue = run.catch(() => undefined)
    return run
  }

  const iso = (ms: number) => new Date(ms).toISOString()
  /**
   * Per light, the reading before the keep step's last accepted write, and how many accepted
   * writes in a row found it so: a light that can't show the lock's state (a gamut the bridge
   * doesn't report) is left as it is after STUCK_AFTER of them, until its reading changes.
   */
  const misses = new Map<string, { reading: string; count: number }>()
  /**
   * Per restoring room, the lights whose last restore write failed or that were unreachable
   * (`failed`) and those it sent (`sent`), each with its reading when the restore first tried it
   * (failed passes in a row), and how many passes it has made. No entry: no pass yet in this
   * process, so the next one sends every light that isn't back.
   */
  const restores = new Map<
    string,
    { failed: Map<string, SnapLight>; sent: Map<string, SnapLight>; passes: number }
  >()
  /**
   * Back after (#672), in memory only (a restart starts the waits again):
   * - `shown`: lights a keep step found showing their lock's state since that lock started here;
   * - `changedAt`: when a keep step first found a shown light reachable and changed;
   * - `watched`: scopes this process saw start or in their `locking` phase. A scope it never
   *   saw so (a restart while held) counts each light as shown, so a changed one waits.
   */
  const shown = new Set<string>()
  const changedAt = new Map<string, number>()
  const watched = new Set<string>()
  /**
   * Per kept light (#656), the put-back writes sent in this process (refused, or accepted and not
   * yet read back). It goes with the row, and when a lock takes the light.
   */
  const keptTries = new Map<string, number>()

  /** A new lock on these lights: what was seen of them before counts no more. */
  function startFresh(scope: string, ids: readonly string[]) {
    for (const id of ids) {
      misses.delete(id)
      shown.delete(id)
      changedAt.delete(id)
      keptTries.delete(id)
    }
    watched.add(scope)
  }

  /**
   * Each due light that doesn't show the lock's colour (or dim) is set to it. A light another
   * active lock holds too shows the oldest holder's colour (`colourOf`), and one already written
   * in this step (`writtenNow`: the readings are taken once a step) isn't written again.
   * Once the lock is held, a light that has shown its state and is found changed waits its
   * minutes (`waitOf`, #672) from when this step first saw it so; a waiting light gets no write,
   * so it adds no miss. Answers the writes.
   */
  async function keepRoom(
    ctx: PluginContext,
    bridge: HueBridge,
    room: string,
    snapshot: Record<string, SnapLight>,
    rows: readonly Lock[],
    groups: Groups,
    lights: Lights,
    shared: Shared,
  ): Promise<number> {
    const now = ctx.now().getTime()
    const order = orderOf(snapshot, groups, room)
    const { colour } = oldest(rows)
    // The first turn is never delayed: no wait while every lock on the scope is still locking.
    const settled = rows.some((r) => r.state === 'held')
    if (!settled) watched.add(room)
    let set = 0
    let failed = 0
    let unreachable = 0
    let waiting = 0
    for (const [i, id] of order.entries()) {
      const light = lights[id]
      const snap = snapshot[id]
      if (light === undefined || snap === undefined || dueAt(i, order.length, rows) > now) continue
      // Another lock on this light wrote it in this step already: one write a light a poll.
      if (shared.writtenNow.has(id)) continue
      const t = targetOf(snap, light, shared.colourOf(id) ?? colour)
      if (t.kind === 'none') continue
      if (shows(light.state, t)) {
        misses.delete(id)
        shown.add(id)
        changedAt.delete(id)
        continue
      }
      // An unreachable light is tried again each poll.
      if (light.state.reachable === false) {
        unreachable++
        continue
      }
      // Changed after it showed the state: it waits its minutes, counted from the first step
      // that saw it reachable and changed; null waits until the lock ends.
      if (settled && (shown.has(id) || !watched.has(room))) {
        const wait = shared.waitOf(id)
        if (wait !== 0) {
          const since = changedAt.get(id) ?? now
          changedAt.set(id, since)
          if (wait === null || now - since < wait * 60_000) {
            waiting++
            continue
          }
        }
      }
      const st = light.state
      const reading = JSON.stringify([st.on, st.colormode, st.xy, st.bri])
      const miss = misses.get(id)
      const count = miss?.reading === reading ? miss.count : 0
      if (count >= STUCK_AFTER) continue
      if (await put(bridge, id, t.body)) {
        set++
        shared.writtenNow.add(id)
        // Set back: a change seen after this write waits its minutes afresh.
        changedAt.delete(id)
        misses.set(id, { reading, count: count + 1 })
        if (count + 1 === STUCK_AFTER) ctx.log.info({ room }, 'a light does not take the lock')
      } else failed++
    }
    if (set > 0) ctx.log.info({ room, set, failed }, 'lock kept')
    else if (failed > 0 || unreachable > 0 || waiting > 0)
      ctx.log.debug({ room, failed, unreachable, waiting }, 'lock waits')
    return set
  }

  /**
   * Puts a room's lights back from its snapshot. The first pass sends every light that isn't
   * back; later passes only those still showing the lock's state, or whose last write failed, or
   * that were unreachable. A light someone changed after its restore is left as they set it.
   * The lock never wrote a white-only light that was off, so a restore doesn't either.
   * A light another active lock holds is left out (that lock puts it back from its own copy),
   * and so is one an earlier scope sent back in this same pass (`sentNow`): it goes back once.
   * A light a rule changed while it was held (#1257) goes to its snapshot with that kept state
   * over it (`kept`), and is sent even where the lock never wrote it.
   * Answers the lights sent back and those still waiting (sent now, failed, or unreachable).
   */
  async function restoreRoom(
    ctx: PluginContext,
    bridge: HueBridge,
    roomRow: RoomRow,
    rows: readonly Lock[],
    lights: Lights,
    heldElsewhere: (id: string) => boolean,
    sentNow: Set<string>,
    kept: ReadonlyMap<string, KeptState>,
  ): Promise<{ sent: number; waiting: number }> {
    const snapshot = snapshotOf(roomRow)
    const colour = rows.length > 0 ? oldest(rows).colour : '#ff0000'
    const before = restores.get(roomRow.room)
    const failed = new Map<string, SnapLight>()
    const sentTo = new Map<string, SnapLight>()
    let sent = 0
    let waiting = 0
    for (const [id, snap] of Object.entries(snapshot)) {
      const light = lights[id]
      if (light === undefined || heldElsewhere(id) || sentNow.has(id)) continue
      const goal = withKept(snap, kept.get(id))
      if (restored(light.state, goal)) continue
      const t = targetOf(snap, light, colour)
      if (t.kind === 'none' && !kept.has(id)) continue
      if (before !== undefined && !before.failed.has(id) && !shows(light.state, t)) continue
      waiting++
      const was = before?.failed.get(id) ?? snapOf(light.state)
      if (light.state.reachable !== false && (await put(bridge, id, restoreBody(goal)))) {
        sent++
        sentNow.add(id)
        sentTo.set(id, was)
      } else failed.set(id, was)
    }
    restores.set(roomRow.room, { failed, sent: sentTo, passes: (before?.passes ?? 0) + 1 })
    if (waiting > 0) ctx.log.info({ room: roomRow.room, sent, waiting }, 'room being put back')
    return { sent, waiting }
  }

  /**
   * The room's rows go, once it is back or its restore's time ran out. A light the restore was
   * still trying when it ran out keeps its saved state (#656) in the same batch, so the rows never
   * go without it. A light kept already keeps its older saved state but takes this last reading
   * and a new end: its old reading may be another lock's colour since shown on it, which would
   * read as a change by hand and drop the row.
   * A rule's kept state (#1257) goes in the same batch for each of the room's lights no other
   * lock's snapshot holds: this was its last lock, so it was applied or handed on above.
   */
  async function finish(
    ctx: PluginContext,
    room: string,
    gaveUp: boolean,
    keep: readonly { id: string; snap: SnapLight; seen: SnapLight }[] = [],
  ): Promise<void> {
    const now = ctx.now().getTime()
    const kept = keep.map(({ id, snap, seen }) => ({
      light: id,
      snapshot: snap,
      seen,
      keptAt: iso(now),
      until: iso(now + KEEP_MS),
    }))
    const scopes = await ctx.db.select().from(lockRooms)
    const others = scopes.filter((r) => r.room !== room).map(snapshotOf)
    const own = scopes.find((r) => r.room === room)
    const lastLock = Object.keys(own === undefined ? {} : snapshotOf(own)).filter(
      (id) => !others.some((s) => has(s, id)),
    )
    const [gone] = await ctx.db.batch([
      ctx.db.delete(lockRooms).where(eq(lockRooms.room, room)).returning({ room: lockRooms.room }),
      ctx.db.delete(locks).where(and(eq(locks.room, room), eq(locks.state, 'restoring'))),
      ...(lastLock.length === 0
        ? []
        : [ctx.db.delete(afterLock).where(inArray(afterLock.light, lastLock))]),
      ...(kept.length === 0
        ? []
        : [
            ctx.db
              .insert(keptLights)
              .values(kept)
              .onConflictDoUpdate({
                target: keptLights.light,
                set: { seen: sql`excluded."seen"`, until: sql`excluded."until"` },
              }),
          ]),
    ])
    restores.delete(room)
    watched.delete(room)
    if (!Array.isArray(gone) || gone.length === 0) return
    if (gaveUp) {
      ctx.log.warn({ room, kept: kept.length }, 'lock ended: the room was not all put back in time')
    } else ctx.log.info({ room }, 'lock ended: the room is back')
    ctx.emit(lockChanged, { roomId: room, locked: false, at: ctx.now().toISOString() })
  }

  /**
   * Ends one lock. With other locks on its room, its row goes and the room stays locked; else
   * the row is marked restoring first, so a failed write changes nothing. Answers whether the
   * room is now being put back.
   */
  async function release(ctx: PluginContext, row: Lock): Promise<boolean> {
    const others = await ctx.db
      .select({ key: locks.key })
      .from(locks)
      .where(and(eq(locks.room, row.room), ne(locks.key, row.key), ne(locks.state, 'restoring')))
    if (others.length > 0) {
      await ctx.db.delete(locks).where(eq(locks.key, row.key))
      return false
    }
    await ctx.db
      .update(locks)
      .set({ state: 'restoring', restoreUntil: iso(ctx.now().getTime() + RESTORE_MS) })
      .where(eq(locks.key, row.key))
    return true
  }

  /**
   * The kept lights (#656). A row past its end goes, and so does one that doesn't read (with a
   * warning). A light in any lock's snapshot is that lock's to put back and waits; so does one
   * this reading doesn't list (only its end drops a row) or that is unreachable. A light that
   * reads as its saved state is back, and one that reads neither so nor as it did when kept (what
   * the lock left on it) was changed since and is left as it is: either way its row goes. One
   * still reading as when kept is written its saved state and keeps its row, since an accepted
   * write is not an applied one (a lost radio message): only a later reading drops it. Every
   * write, refused or accepted, counts: after KEPT_TRIES in this process the light is left as it
   * is, and its row stays until it ends, so a later lock still takes the saved state, never the
   * lock's colour. Answers whether it wrote a light.
   */
  async function putBackKept(
    ctx: PluginContext,
    bridge: HueBridge,
    kept: readonly (typeof keptLights.$inferSelect)[],
    lights: Lights,
    inSnapshot: ReadonlySet<string>,
  ): Promise<boolean> {
    const now = ctx.now().getTime()
    const done: string[] = []
    let expired = 0
    let unreadable = 0
    let sent = 0
    let failed = 0
    for (const row of kept) {
      if (now >= Date.parse(row.until)) {
        done.push(row.light)
        expired++
        continue
      }
      const snap = keptSnapOf(row)
      const seen = SnapLightSchema.safeParse(row.seen)
      if (snap === undefined || !seen.success) {
        done.push(row.light)
        unreadable++
        continue
      }
      const light = lights[row.light]
      if (inSnapshot.has(row.light) || light === undefined || light.state.reachable === false) {
        continue
      }
      if (restored(light.state, snap) || !restored(light.state, snapOf(seen.data))) {
        done.push(row.light)
        continue
      }
      const tries = keptTries.get(row.light) ?? 0
      if (tries >= KEPT_TRIES) continue
      keptTries.set(row.light, tries + 1)
      if (await put(bridge, row.light, restoreBody(snap))) sent++
      else failed++
      if (tries + 1 === KEPT_TRIES) {
        ctx.log.info({ tries: KEPT_TRIES }, 'a kept light does not take its state')
      }
    }
    if (unreadable > 0) ctx.log.warn({ unreadable }, 'kept lights that do not read are dropped')
    if (sent > 0 || failed > 0) ctx.log.info({ sent, failed }, 'kept lights being put back')
    if (done.length === 0) return sent > 0
    try {
      await ctx.db.delete(keptLights).where(inArray(keptLights.light, done))
      for (const id of done) keptTries.delete(id)
      ctx.log.info({ dropped: done.length, expired }, 'kept lights done')
    } catch (err) {
      // The rows stay: the next poll reads those lights again and only drops them. The rest of
      // the poll's lock step still runs.
      ctx.log.warn({ error: err instanceof Error ? err.name : typeof err }, 'kept lights stay')
    }
    return sent > 0
  }

  /**
   * The rules' kept states (#1257), by light. One that doesn't read is left out, so its light
   * goes back to its snapshot; the row goes with its lock as any does.
   */
  async function keptNow(ctx: PluginContext): Promise<Map<string, KeptState>> {
    const out = new Map<string, KeptState>()
    for (const row of await ctx.db.select().from(afterLock)) {
      const st = keptRowOf(row)
      if (st !== undefined) out.set(row.light, st)
    }
    return out
  }

  /** Sends each restoring room its snapshot once, now; the poll does the rest. */
  async function restoreNow(ctx: PluginContext, rooms: readonly string[]): Promise<number> {
    try {
      const bridge = await bridgeFor(ctx)
      const lights = await bridge.lights()
      // Every scope's rows: a light another active lock holds stays as that lock keeps it.
      const rows = await ctx.db.select().from(locks)
      const roomRows = await ctx.db.select().from(lockRooms)
      const holding = holdingOf(roomRows, rows)
      const kept = await keptNow(ctx)
      const sentNow = new Set<string>()
      let sent = 0
      for (const rr of roomRows) {
        if (!rooms.includes(rr.room)) continue
        const mine = rows.filter((r) => r.room === rr.room)
        if (mine.some((r) => r.state !== 'restoring')) continue
        const others = (id: string) => holding.heldElsewhere(rr.room, id)
        sent += (await restoreRoom(ctx, bridge, rr, mine, lights, others, sentNow, kept)).sent
      }
      return sent
    } catch (err) {
      if (!(err instanceof ActionError)) throw err
      // The rows are still there: the next poll puts the room back.
      ctx.log.warn({ rooms: rooms.length }, 'room not put back yet: the bridge did not answer')
      return 0
    }
  }

  /** What a keep step outside the poll needs, from the rows as they are now. */
  async function sharedNow(ctx: PluginContext): Promise<Shared> {
    const holding = holdingOf(
      await ctx.db.select().from(lockRooms),
      await ctx.db.select().from(locks),
    )
    return { colourOf: holding.colourOf, waitOf: holding.waitOf, writtenNow: new Set<string>() }
  }

  /** Which rooms or zones a lock holds a light of, as a test on a group's id and lights. */
  async function lockedTest(ctx: PluginContext) {
    const rows = await ctx.db.select().from(lockRooms)
    const held = rows.map((r) => ({ room: r.room, snapshot: snapshotOf(r) }))
    return (id: string, lights: readonly string[]) =>
      held.some((h) => h.room === id || lights.some((l) => has(h.snapshot, l)))
  }

  /**
   * Send or keep (#1257, ADR-0068 decision 1 and condition 7): the one door every light-changing
   * action's writes go through, before any is sent. The owner's own call (`ctx.automation` null)
   * passes as it is. For an automation's call, each write to a light an active lock holds is held
   * back and its state lies over that light's kept one; a room's write that touches a held light
   * goes to its free lights one by one; a scene's, from the scene's light states, or to none of
   * the room when those don't read (a held light is never written). It runs as a lock step, so no
   * lock starts or ends between the reading and the kept row. Answers what to send now.
   */
  function gate(ctx: PluginContext, bridge: HueBridge, puts: readonly Put[]): Promise<Gated> {
    const all: Gated = { send: [...puts], kept: new Set(), whole: true }
    if (ctx.automation === null) return Promise.resolve(all)
    return serial(async (): Promise<Gated> => {
      const locked = holdingOf(
        await ctx.db.select().from(lockRooms),
        await ctx.db.select().from(locks),
      ).held()
      // A light a signal shows on (#1259) is held the same way, one level below a lock: a rule's
      // change to it lies over its kept state on the signal's row, for when the signal clears.
      const signalRows = await ctx.db.select().from(signalLights)
      const signalled = new Set(
        signalRows.filter((r) => r.snapshot !== null && !locked.has(r.light)).map((r) => r.light),
      )
      const held = { has: (id: string) => locked.has(id) || signalled.has(id) }
      if (locked.size === 0 && signalled.size === 0) return all
      const send: Put[] = []
      const keep = new Map<string, KeptState>()
      // Whether any write met a held light: else the writes go as given.
      let met = false
      const hold = (id: string, body: Readonly<Record<string, unknown>>) => {
        met = true
        const st = keptOf(body)
        const had = keep.get(id)
        if (st !== undefined) keep.set(id, had === undefined ? st : overKept(had, st))
      }
      let groups: Groups | undefined
      let lights: Lights | undefined
      let scenesUnread = 0
      for (const p of puts) {
        const lightId = LIGHT_PUT.exec(p.path)?.[1]
        if (lightId !== undefined) {
          if (held.has(lightId)) hold(lightId, p.body)
          else send.push(p)
          continue
        }
        const group = GROUP_PUT.exec(p.path)?.[1]
        if (group === undefined) {
          send.push(p)
          continue
        }
        const ids =
          group === '0'
            ? Object.keys((lights ??= await bridge.lights())).filter((id) => LIGHT_ID.test(id))
            : ((groups ??= await bridge.groups())[group]?.lights ?? [])
        if (!ids.some((id) => held.has(id))) {
          send.push(p)
          continue
        }
        met = true
        const { scene, ...body } = p.body
        if (scene === undefined) {
          for (const id of ids) {
            if (held.has(id)) hold(id, body)
            else send.push(lightPut(id, body))
          }
          continue
        }
        const states =
          typeof scene === 'string' ? (await bridge.scene(scene))?.lightstates : undefined
        if (states === undefined) {
          scenesUnread++
          continue
        }
        for (const [id, st] of Object.entries(states)) {
          if (!LIGHT_ID.test(id)) continue
          const look: Record<string, unknown> = {}
          for (const k of ['on', 'bri', 'xy', 'ct', 'hue', 'sat'] as const) {
            if (st[k] !== undefined) look[k] = st[k]
          }
          if (held.has(id)) hold(id, look)
          else if (Object.keys(look).length > 0) {
            send.push(lightPut(id, { ...look, transitiontime: SCENE_TT }))
          }
        }
      }
      if (scenesUnread > 0) {
        ctx.log.warn({ scenes: scenesUnread }, "a rule's scene was not shown: a lock holds a light")
      }
      const forLock = [...keep].filter(([light]) => locked.has(light))
      const forSignal = [...keep].filter(([light]) => !locked.has(light))
      if (forLock.length > 0) {
        const had = await ctx.db
          .select()
          .from(afterLock)
          .where(
            inArray(
              afterLock.light,
              forLock.map(([light]) => light),
            ),
          )
        const keptAt = ctx.now().toISOString()
        const rows = forLock.map(([light, st]) => {
          const old = had.find((r) => r.light === light)
          const was = old === undefined ? undefined : keptRowOf(old)
          return { light, state: was === undefined ? st : overKept(was, st), keptAt }
        })
        await ctx.db
          .insert(afterLock)
          .values(rows)
          .onConflictDoUpdate({
            target: afterLock.light,
            set: { state: sql`excluded."state"`, keptAt: sql`excluded."kept_at"` },
          })
        ctx.log.info(
          { kept: forLock.length, sent: send.length },
          "a rule's change waits for the lock",
        )
      }
      if (forSignal.length > 0) {
        const writes: BatchItem<'sqlite'>[] = forSignal.map(([light, st]) => {
          const was = keptStateOf(signalRows.find((r) => r.light === light)?.kept)
          return ctx.db
            .update(signalLights)
            .set({ kept: was === undefined ? st : overKept(was, st) })
            .where(eq(signalLights.light, light))
        })
        await ctx.db.batch(writes as Batch)
        ctx.log.info(
          { kept: forSignal.length, sent: send.length },
          "a rule's change waits for the signal",
        )
      }
      return met ? { send, kept: new Set(keep.keys()), whole: false } : all
    })
  }

  return {
    lockedTest,
    gate,
    /** The locks' queue: a signal's step runs in it too (#1259), so the two never interleave. */
    serial,

    /**
     * Every light in a lock's snapshot, active or being put back: a signal on one of these waits
     * until the lock's rows are gone (#1259).
     */
    lockLights: async (ctx: PluginContext) =>
      new Set((await ctx.db.select().from(lockRooms)).flatMap((r) => Object.keys(snapshotOf(r)))),

    /** The lights an active (not restoring) lock holds now: hue.lights' `locked`. */
    heldLights: async (ctx: PluginContext) =>
      holdingOf(await ctx.db.select().from(lockRooms), await ctx.db.select().from(locks)).held(),

    /** One breath (`select`) or 15 seconds (`lselect`): the bridge's alert, and no state field. */
    cue: async (room: string, strength: 'short' | 'long', ctx: PluginContext) => {
      const bridge = await bridgeFor(ctx)
      const g = (await bridge.groups())[room]
      if (g === undefined || (g.type !== 'Room' && g.type !== 'Zone')) {
        throw new ActionError('not_found', 'No such room or zone.', 404)
      }
      if ((await lockedTest(ctx))(room, g.lights)) return { cued: false }
      const error = await bridge.put(`/groups/${room}/action`, {
        alert: strength === 'long' ? 'lselect' : 'select',
      })
      if (error !== null) throw new ActionError('bridge_refused', error, 422)
      ctx.log.info({ room, strength }, 'room cued')
      return { cued: true }
    },

    lock: (input: LockInput, ctx: PluginContext) =>
      serial(async (): Promise<{ locked: boolean; lights: number }> => {
        const { room, key, fadeMinutes } = input
        const listed = input.lights
        const colour = input.colour.toLowerCase()
        // A lock given lights is a set of its own; one given only a room is that room's.
        const scope = listed !== undefined ? setScopeOf(key) : room
        if (scope === undefined) {
          throw new ActionError('invalid_input', 'Name a room or some lights.', 400)
        }
        const [existing] = await ctx.db.select().from(locks).where(eq(locks.key, key))
        if (existing !== undefined && existing.room !== scope) {
          throw new ActionError('key_busy', 'That key is in use for another lock.', 409)
        }
        if (existing !== undefined && existing.state !== 'restoring') {
          // The same key again (a caller's retry): nothing changes.
          const [rr] = await ctx.db
            .select()
            .from(lockRooms)
            .where(eq(lockRooms.room, existing.room))
          return { locked: true, lights: rr === undefined ? 0 : Object.keys(snapshotOf(rr)).length }
        }
        const bridge = await bridgeFor(ctx)
        const [groups, lights] = await Promise.all([bridge.groups(), bridge.lights()])
        const g = room === undefined ? undefined : groups[room]
        if (room !== undefined && (g === undefined || (g.type !== 'Room' && g.type !== 'Zone'))) {
          throw new ActionError('not_found', 'No such room or zone.', 404)
        }
        const roomRows = await ctx.db.select().from(lockRooms)
        // Rooms and zones share lights: no light is ever in two rooms' snapshots. A set may share
        // a light with anything: it copies that light's saved state below.
        const clash = isSet(scope)
          ? undefined
          : roomRows.find(
              (r) =>
                r.room !== scope &&
                !isSet(r.room) &&
                (g?.lights ?? []).some((l) => has(snapshotOf(r), l)),
            )
        if (clash !== undefined) {
          ctx.log.warn(
            { room, lockedRoom: clash.room },
            'lock refused: it shares a light with a locked room',
          )
          return { locked: false, lights: 0 }
        }
        const now = ctx.now()
        const row: Lock = {
          key,
          room: scope,
          startedAt: now.toISOString(),
          fadeMinutes,
          colour,
          state: 'locking',
          restoreUntil: null,
          // Kept on the row, so a restart keeps the choice (#672); the contract checked it.
          backAfter: input.backAfter === undefined ? null : { ...input.backAfter },
        }
        const mine = roomRows.find((r) => r.room === scope)
        if (mine !== undefined) {
          const snapshot = snapshotOf(mine)
          const lockRows = await ctx.db.select().from(locks).where(eq(locks.room, scope))
          if (lockRows.some((r) => r.state !== 'restoring')) {
            // A second lock on a locked room adds its row and changes nothing.
            await ctx.db.insert(locks).values(row)
            ctx.log.info({ room: scope, locks: lockRows.length + 1 }, 'room locked again')
            return { locked: true, lights: Object.keys(snapshot).length }
          }
          // The room (or set) is being put back: its snapshot stays (never one of the colour),
          // the restore stops, and the lock starts again.
          await ctx.db.batch([
            ctx.db.delete(locks).where(and(eq(locks.room, scope), eq(locks.state, 'restoring'))),
            ctx.db.insert(locks).values(row),
          ])
          restores.delete(scope)
          startFresh(scope, Object.keys(snapshot))
          ctx.log.info(
            { room: scope, lights: Object.keys(snapshot).length },
            'room locked while being put back',
          )
          const shared = await sharedNow(ctx)
          await keepRoom(ctx, bridge, scope, snapshot, [row], groups, lights, shared)
          return { locked: true, lights: Object.keys(snapshot).length }
        }
        // A room's lights; a set's listed lights the bridge has, in the order given, then the
        // room's when one is given too.
        const members = [...(listed ?? []), ...(g?.lights ?? [])]
        const kept = new Map<string, SnapLight>()
        let unreadable = 0
        for (const k of await ctx.db.select().from(keptLights)) {
          const snap = keptSnapOf(k)
          if (snap === undefined) unreadable++
          else if (Date.parse(k.until) > now.getTime()) kept.set(k.light, snap)
        }
        if (unreadable > 0) ctx.log.warn({ unreadable }, 'kept lights that do not read: left out')
        // The lights a signal shows on (#1259): the signal's saved state is their original, and
        // the signal waits for this lock to end.
        const signalRows = await ctx.db.select().from(signalLights)
        const signalled = new Map<string, SnapLight>()
        for (const r of signalRows) {
          const snap = signalSnapOf(r)
          if (snap !== undefined) signalled.set(r.light, snap)
        }
        const snapshot: Record<string, SnapLight> = {}
        const fromKept: string[] = []
        const fromSignal: string[] = []
        for (const id of members) {
          const l = lights[id]
          if (l === undefined || !LIGHT_ID.test(id) || has(snapshot, id)) continue
          // Red is never an original: a light another lock saved keeps that saved state, one a
          // signal shows on its state from before the signal, and one whose restore gave up keeps
          // its kept state (#656).
          const elsewhere = savedElsewhere(roomRows, scope, id)
          const saved = elsewhere ?? signalled.get(id) ?? kept.get(id)
          if (saved === undefined) snapshot[id] = snapOf(l.state)
          else {
            snapshot[id] = saved
            if (kept.has(id)) fromKept.push(id)
          }
          if (elsewhere === undefined && signalled.has(id)) fromSignal.push(id)
        }
        const count = Object.keys(snapshot).length
        if (count === 0) return { locked: false, lights: 0 }
        // A rule's change the signal kept for those lights is the lock's to give them now.
        const handed = fromSignal.flatMap((light) => {
          const st = keptStateOf(signalRows.find((r) => r.light === light)?.kept)
          return st === undefined ? [] : [{ light, state: st, keptAt: now.toISOString() }]
        })
        // A hue.lightFor hold on the room, or on a group sharing its lights, goes: its turn-off
        // would fight the lock.
        const holdRooms = Object.entries(groups)
          .filter(([id, other]) => id === scope || other.lights.some((l) => has(snapshot, l)))
          .map(([id]) => id)
        // The snapshot and the lock row land together, before any light changes; a kept state it
        // took goes in the same batch (the snapshot owes it now).
        await ctx.db.batch([
          ctx.db.delete(holds).where(inArray(holds.room, holdRooms)),
          ctx.db.insert(lockRooms).values({ room: scope, snapshot, takenAt: now.toISOString() }),
          ctx.db.insert(locks).values(row),
          ...(fromKept.length === 0
            ? []
            : [ctx.db.delete(keptLights).where(inArray(keptLights.light, fromKept))]),
          ...(fromSignal.length === 0
            ? []
            : [
                ctx.db
                  .update(signalLights)
                  .set({ snapshot: null, kept: null, shownAt: null })
                  .where(inArray(signalLights.light, fromSignal)),
              ]),
          ...(handed.length === 0
            ? []
            : [
                ctx.db
                  .insert(afterLock)
                  .values(handed)
                  .onConflictDoUpdate({
                    target: afterLock.light,
                    set: { state: sql`excluded."state"`, keptAt: sql`excluded."kept_at"` },
                  }),
              ]),
        ])
        if (fromSignal.length > 0) {
          ctx.log.info({ lights: fromSignal.length }, 'a signal waits for the lock')
        }
        startFresh(scope, Object.keys(snapshot))
        ctx.emit(lockChanged, { roomId: scope, locked: true, at: now.toISOString() })
        ctx.log.info({ room: scope, lights: count, fadeMinutes }, 'room locked')
        // A light an older lock holds too shows that lock's colour.
        const shared = await sharedNow(ctx)
        await keepRoom(ctx, bridge, scope, snapshot, [row], groups, lights, shared)
        return { locked: true, lights: count }
      }),

    unlock: (key: string, ctx: PluginContext) =>
      serial(async (): Promise<{ released: boolean; restored: number }> => {
        const [row] = await ctx.db.select().from(locks).where(eq(locks.key, key))
        // Unknown, or ended already: a retry is always safe.
        if (row === undefined || row.state === 'restoring') return { released: false, restored: 0 }
        if (!(await release(ctx, row))) {
          ctx.log.info({ room: row.room }, 'lock ended; the room has another')
          return { released: true, restored: 0 }
        }
        return { released: true, restored: await restoreNow(ctx, [row.room]) }
      }),

    unlockAll: (ctx: PluginContext) =>
      serial(async (): Promise<{ released: number }> => {
        const ended = await ctx.db
          .update(locks)
          .set({ state: 'restoring', restoreUntil: iso(ctx.now().getTime() + RESTORE_MS) })
          .where(ne(locks.state, 'restoring'))
          .returning({ room: locks.room })
        if (ended.length === 0) return { released: 0 }
        const rooms = [...new Set(ended.map((r) => r.room))]
        ctx.log.info({ locks: ended.length, rooms: rooms.length }, 'every lock ended')
        await restoreNow(ctx, rooms)
        return { released: ended.length }
      }),

    /**
     * The poll's step, after the holds and before the on-for times: ends locks older than 20
     * hours, keeps each locked room's due lights, and puts back each room whose last lock ended.
     * `seen` is the poll's own reading. Answers whether it changed a light.
     */
    step: (ctx: PluginContext, bridge: HueBridge, groups: Groups, seen: Lights) =>
      serial(async (): Promise<boolean> => {
        const roomRows = await ctx.db.select().from(lockRooms)
        const kept = await ctx.db.select().from(keptLights)
        if (roomRows.length === 0 && kept.length === 0) return false
        // With a lock's rows, read in turn, so a lock or an unlock that ran meanwhile is seen.
        // With kept lights only, the poll's reading does: a lock meanwhile would have rows.
        const lights = roomRows.length > 0 ? await bridge.lights() : seen
        const now = ctx.now().getTime()
        let changed = false
        if (kept.length > 0) {
          const inSnapshot = new Set(roomRows.flatMap((rr) => Object.keys(snapshotOf(rr))))
          changed = await putBackKept(ctx, bridge, kept, lights, inSnapshot)
        }
        let rows = await ctx.db.select().from(locks)
        const old = rows.filter(
          (r) => r.state !== 'restoring' && now - Date.parse(r.startedAt) >= LOCK_MAX_MS,
        )
        for (const r of old) {
          await release(ctx, r)
          const hours = Math.floor((now - Date.parse(r.startedAt)) / 3_600_000)
          ctx.log.warn({ room: r.room, hours }, 'lock ended: nobody ended it in 20 hours')
        }
        if (old.length > 0) rows = await ctx.db.select().from(locks)
        // What colour each shared light shows, which lights this step wrote, and which lights a
        // restore leaves to another lock.
        const holding = holdingOf(roomRows, rows)
        const shared: Shared = {
          colourOf: holding.colourOf,
          waitOf: holding.waitOf,
          writtenNow: new Set<string>(),
        }
        const sentNow = new Set<string>()
        // The rules' kept states (#1257), read once a step and only when a room is put back.
        let ruled: Map<string, KeptState> | undefined
        for (const rr of roomRows) {
          const mine = rows.filter((r) => r.room === rr.room)
          const active = mine.filter((r) => r.state !== 'restoring')
          if (active.length > 0) {
            // A restoring row beside a lock is no longer the room's last: it just goes.
            if (active.length < mine.length) {
              await ctx.db
                .delete(locks)
                .where(and(eq(locks.room, rr.room), eq(locks.state, 'restoring')))
            }
            const snapshot = snapshotOf(rr)
            if (
              (await keepRoom(ctx, bridge, rr.room, snapshot, active, groups, lights, shared)) > 0
            ) {
              changed = true
            }
            const faded = active.filter(
              (r) =>
                r.state === 'locking' && now >= Date.parse(r.startedAt) + r.fadeMinutes * 60_000,
            )
            if (faded.length > 0) {
              await ctx.db
                .update(locks)
                .set({ state: 'held' })
                .where(
                  and(
                    inArray(
                      locks.key,
                      faded.map((r) => r.key),
                    ),
                    eq(locks.state, 'locking'),
                  ),
                )
            }
            continue
          }
          const until =
            mine.length === 0
              ? Date.parse(rr.takenAt) + LOCK_MAX_MS + RESTORE_MS
              : Math.max(
                  ...mine.map((r) =>
                    r.restoreUntil === null
                      ? Date.parse(r.startedAt) + LOCK_MAX_MS + RESTORE_MS
                      : Date.parse(r.restoreUntil),
                  ),
                )
          // Past restore_until it gives up, but only after trying: a bridge, core or portal that
          // was down all that time gets its passes first.
          const others = (id: string) => holding.heldElsewhere(rr.room, id)
          ruled ??= await keptNow(ctx)
          const after = ruled
          if (now >= until && (restores.get(rr.room)?.passes ?? 0) >= MIN_PASSES) {
            // Each light the last pass was still trying (unreachable, refused, or sent and not
            // read back yet; reachable now or not) and not back keeps its saved state (#656); one
            // another lock holds is that lock's to put back. One that reads otherwise than when
            // the restore first tried it was changed since (by hand) and is left as it is set.
            // Its last reading (what the lock left on it, whichever lock's colour) is kept beside
            // it, to tell a change later. A rule's kept state (#1257) lies over the saved one.
            const trying = restores.get(rr.room)
            const keep = Object.entries(snapshotOf(rr)).flatMap(([id, saved]) => {
              const l = lights[id]
              const was = trying?.failed.get(id) ?? trying?.sent.get(id)
              if (l === undefined || was === undefined || others(id)) return []
              const snap = withKept(saved, after.get(id))
              if (restored(l.state, snap) || !restored(l.state, was)) return []
              return [{ id, snap, seen: snapOf(l.state) }]
            })
            await finish(ctx, rr.room, true, keep)
            continue
          }
          const { sent, waiting } = await restoreRoom(
            ctx,
            bridge,
            rr,
            mine,
            lights,
            others,
            sentNow,
            after,
          )
          if (sent > 0) changed = true
          if (waiting === 0) await finish(ctx, rr.room, false)
        }
        return changed
      }),
  }
}

export type Locks = ReturnType<typeof createLocks>
