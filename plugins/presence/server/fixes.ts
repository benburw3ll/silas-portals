// A location fix (#509): one the owner shared over Telegram, handed over by core through the
// internal `presence.fix`, or the phone's last location from a Find My pull (#1375). Both take the
// same path: one raw row, the place it falls in, and the arrivals and departures it makes.
import { randomUUIDv7 } from 'node:crypto'
import type { PluginContext } from '@silas/sdk'
import { gte } from 'drizzle-orm'
import { arrived, atPlace, left, leftPlace, updated } from '../contract.ts'
import { placeOf } from './places.ts'
import { changes, FIX_ROW, fixes } from './schema.ts'
import {
  currentPlace,
  currentState,
  isPaused,
  iso,
  LIVE_AGREE_MS,
  placeList,
  RAW_KEEP_MS,
} from './store.ts'

export interface FixInput {
  lat: number
  lon: number
  accuracyM?: number | undefined
  live: boolean
  at: string
}

/** Puts the home state on the bus when it isn't there yet; the plugin keeps what it last put. */
export type Announce = (ctx: PluginContext, now: { home: boolean; since: string | null }) => void

export interface FixOptions {
  /** How much older the fix before a live update may be and still agree with it. */
  agreeMs?: number
  /**
   * A Find My pull: a location older than the fix already kept is dropped, so a stale one never
   * undoes a newer share. The same location pulled again agrees with itself.
   */
  pulled?: boolean
}

/**
 * Takes a fix. Kept only while on and not paused, with a place named, and when it was taken
 * within the last day. A single share counts at once; a live share's update moves the owner only
 * when the fix before it was live, in the same place and at most `agreeMs` older (half an hour
 * for a share), so one stray fix changes nothing; a fix less sure than the place's radius moves
 * nothing either. Entering or leaving a place marked home sets home or away, as the network check
 * does: one state, whichever sees the change first. The fix replaces the one before it.
 */
export async function takeFix(
  ctx: PluginContext,
  input: FixInput,
  announce: Announce,
  options: FixOptions = {},
): Promise<{ kept: boolean; placeId: string | null }> {
  const none = { kept: false, placeId: null }
  // Core gave up on a call that waited too long: it told the owner nothing was kept.
  ctx.signal.throwIfAborted()
  if (await isPaused(ctx)) return none
  const named = (await placeList(ctx)).places
  if (named.length === 0) return none
  const now = ctx.now()
  const takenMs = Math.min(Date.parse(input.at), now.getTime())
  if (now.getTime() - takenMs > RAW_KEEP_MS) return none
  const at = now.toISOString()
  const q = placeOf(input, named)?.id ?? null
  const [prev] = await ctx.db
    .select({ live: fixes.live, placeId: fixes.placeId, takenAt: fixes.takenAt })
    .from(fixes)
    .where(gte(fixes.takenAt, iso(now.getTime() - RAW_KEEP_MS)))
  if (options.pulled === true && prev !== undefined && takenMs < Date.parse(prev.takenAt)) {
    return none
  }
  const stored = await currentPlace(ctx)
  // A place deleted since is no longer one the owner is at.
  const p = named.some((pl) => pl.id === stored) ? stored : null
  const agrees =
    prev !== undefined &&
    prev.live &&
    prev.placeId === q &&
    takenMs - Date.parse(prev.takenAt) <= (options.agreeMs ?? LIVE_AGREE_MS)
  const area = named.find((pl) => pl.id === (q ?? p))
  const sure =
    input.accuracyM === undefined || area === undefined || input.accuracyM <= area.radiusM
  const moved = q !== p && sure && (!input.live || agrees)
  const homes = new Set(named.filter((pl) => pl.home).map((pl) => pl.id))
  const before = await currentState(ctx)
  let home: 'arrived' | 'left' | null = null
  if (moved) {
    const isHome = q !== null && homes.has(q)
    if (isHome && !before.home) home = 'arrived'
    else if (p !== null && homes.has(p) && !isHome && before.home) home = 'left'
  }
  const fixRow = {
    lat: input.lat,
    lon: input.lon,
    accuracyM: input.accuracyM ?? null,
    live: input.live,
    placeId: q,
    takenAt: iso(takenMs),
    updatedAt: at,
  }
  // Ids sorted, so a departure and an arrival written in one millisecond keep their order.
  const ids = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()].sort()
  const change = (kind: 'arrived' | 'left' | 'atPlace' | 'leftPlace', placeId: string | null) =>
    ctx.db.insert(changes).values({
      id: ids.shift() ?? randomUUIDv7(),
      kind,
      at,
      day: ctx.dayOf(now),
      placeId,
      createdAt: at,
      updatedAt: at,
    })
  const rows = [
    ctx.db
      .insert(fixes)
      .values({ id: FIX_ROW, ...fixRow, createdAt: at })
      .onConflictDoUpdate({ target: fixes.id, set: fixRow }),
    ...(moved && p !== null ? [change('leftPlace', p)] : []),
    ...(moved && q !== null ? [change('atPlace', q)] : []),
    ...(home === null ? [] : [change(home, null)]),
  ]
  // Read again just before the write: a fix that comes while paused is dropped unread.
  ctx.signal.throwIfAborted()
  if (await isPaused(ctx)) return none
  // The fix and the changes it makes land together, or none of them does.
  await ctx.db.batch(rows)
  // And before publishing: a paused portal publishes nothing new.
  if (!moved || (await isPaused(ctx))) return { kept: true, placeId: q }
  if (home !== null) {
    announce(ctx, { home: home === 'arrived', since: at })
    ctx.emit(home === 'arrived' ? arrived : left, { at })
  }
  if (p !== null) ctx.emit(leftPlace, { placeId: p, at })
  if (q !== null) ctx.emit(atPlace, { placeId: q, at })
  ctx.emit(updated, { at })
  ctx.log.info({ entered: q !== null, left: p !== null, home }, 'presence place changed')
  return { kept: true, placeId: q }
}
