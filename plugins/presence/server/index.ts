// Presence on the server (#508): a sense (ADR-0036) that says whether the owner is home. Every
// minute `presence.check` asks the probe whether a named device answers on the home network:
// home after one sighting, away after none for the away time. Every hour `presence.prune` deletes
// sightings older than 24 hours and arrivals and departures older than 400 days. Off until the
// owner switches it on; a paused portal looks for nothing, keeps nothing and publishes nothing.
// Device addresses live only in the secret `presence.devices`: the tables, events, logs and
// actions hold device ids, counts, switches and times.
//
// Places (#509): the owner names places in the widget, and core hands the portal each location
// the owner shares over Telegram through the internal `presence.fix` (ADR-0036 decision 6). The
// last fix is the one raw row it keeps (24 hours at most); entering and leaving a place are
// derived rows, and a place marked home sets the same home state the network check does.
//
// Find My (O45, ADR-0084): the owner signs in to Apple in the body (./apple/sign-in.ts), and the
// helper (./apple/helper.ts) does the Apple part. Every Find My action is the owner's alone.
import { randomUUIDv7 } from 'node:crypto'
import {
  ActionError,
  defineJob,
  definePlugin,
  failing,
  implement,
  needsSetup,
  READY,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import { and, asc, count, desc, eq, gte, inArray, lt, max, min } from 'drizzle-orm'
import {
  appleSignIn,
  appleSignOut,
  arrived,
  atPlace,
  deletePlace,
  fix,
  forget,
  itemAtPlace,
  itemLeftPlace,
  kept,
  left,
  leftPlace,
  MAX_PLACES,
  MAX_RECENT,
  places as placesAction,
  savePlace,
  setPaused,
  setSettings,
  state,
  status,
  updated,
  type Kept,
  type Place,
  type Status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { missingHelper, type FindMyHelper } from './apple/helper.ts'
import { ACCOUNTS, AppleSignIns, REAUTH_STEPS } from './apple/sign-in.ts'
import { parseDevices, windowsProbe, type Device, type Probe } from './probe.ts'
import { placeOf } from './places.ts'
import {
  changes,
  FIX_ROW,
  fixes,
  HOME_KINDS,
  itemChanges,
  itemReports,
  places,
  sightings,
} from './schema.ts'
import { isPaused, readSettings, saveSettings } from './store.ts'

/** The secret (short name) that names the devices: `presence.devices`. */
export const DEVICES_SECRET = 'devices'

export const SETUP_STEP =
  'Name the devices that mean home with `cli secrets set presence.devices`, or add a place in the widget.'
const BAD_SECRET_STEP =
  "presence.devices doesn't read as a list of devices: store it again with `cli secrets set presence.devices`."

const MINUTE_MS = 60_000
/** Raw readings: a day at most (ADR-0036 decision 3). Reads ignore older ones whatever the prune did. */
export const RAW_KEEP_MS = 24 * 60 * MINUTE_MS
/** How much older the fix before a live update may be and still agree with it (#509). */
const LIVE_AGREE_MS = 30 * MINUTE_MS
/** Derived rows: 400 days. */
export const DERIVED_KEEP_MS = 400 * 24 * 60 * MINUTE_MS

const iso = (ms: number) => new Date(ms).toISOString()
const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err)

/** Home or away from the last arrival or departure; away with no `since` before the first. */
async function currentState(ctx: PluginContext): Promise<{ home: boolean; since: string | null }> {
  const [last] = await ctx.db
    .select({ kind: changes.kind, at: changes.at })
    .from(changes)
    .where(inArray(changes.kind, [...HOME_KINDS]))
    // A departure dated at the last sighting can share its arrival's `at`: the later write wins.
    .orderBy(desc(changes.at), desc(changes.createdAt), desc(changes.id))
    .limit(1)
  return last === undefined
    ? { home: false, since: null }
    : { home: last.kind === 'arrived', since: last.at }
}

/** The named place the owner is at, from the last place change; null when none. */
async function currentPlace(ctx: PluginContext): Promise<string | null> {
  const [last] = await ctx.db
    .select({ kind: changes.kind, placeId: changes.placeId })
    .from(changes)
    .where(inArray(changes.kind, ['atPlace', 'leftPlace']))
    .orderBy(desc(changes.at), desc(changes.createdAt), desc(changes.id))
    .limit(1)
  return last?.kind === 'atPlace' ? last.placeId : null
}

const placeList = async (ctx: PluginContext): Promise<{ places: Place[] }> => ({
  places: await ctx.db
    .select({
      id: places.id,
      label: places.label,
      lat: places.lat,
      lon: places.lon,
      radiusM: places.radiusM,
      home: places.home,
    })
    .from(places)
    .orderBy(asc(places.label), asc(places.id)),
})

/** The newest sighting of a named device within the last 24 hours, or null. */
async function lastSighting(
  ctx: PluginContext,
  devices: readonly Device[],
): Promise<string | null> {
  const [row] = await ctx.db
    .select({ at: max(sightings.seenAt) })
    .from(sightings)
    .where(
      and(
        inArray(
          sightings.deviceId,
          devices.map((d) => d.id),
        ),
        gte(sightings.seenAt, iso(ctx.now().getTime() - RAW_KEEP_MS)),
      ),
    )
  return row?.at ?? null
}

async function keptOf(ctx: PluginContext): Promise<Kept> {
  // Every row the tables hold, ones a failed prune left included: this is "show what is kept".
  // Counts and times only, never a value.
  const [s] = await ctx.db
    .select({ count: count(), oldest: min(sightings.seenAt), newest: max(sightings.seenAt) })
    .from(sightings)
  const [c] = await ctx.db
    .select({ count: count(), oldest: min(changes.at), newest: max(changes.at) })
    .from(changes)
  const [f] = await ctx.db
    .select({ count: count(), oldest: min(fixes.takenAt), newest: max(fixes.takenAt) })
    .from(fixes)
  const [ir] = await ctx.db
    .select({
      count: count(),
      oldest: min(itemReports.reportedAt),
      newest: max(itemReports.reportedAt),
    })
    .from(itemReports)
  const [ic] = await ctx.db
    .select({ count: count(), oldest: min(itemChanges.at), newest: max(itemChanges.at) })
    .from(itemChanges)
  const held = (r: typeof s) => ({
    count: r?.count ?? 0,
    oldest: r?.oldest ?? null,
    newest: r?.newest ?? null,
  })
  // The derived rows themselves (ADR-0036 decision 4), the newest first.
  const recent = await ctx.db
    .select({ kind: changes.kind, at: changes.at, placeId: changes.placeId })
    .from(changes)
    .orderBy(desc(changes.at), desc(changes.createdAt), desc(changes.id))
    .limit(MAX_RECENT)
  return {
    sightings: held(s),
    changes: held(c),
    fix: held(f),
    itemReports: held(ir),
    itemChanges: held(ic),
    recent,
  }
}

export interface PresenceOptions {
  /** How it looks for the devices; the Windows probe by default. */
  probe?: Probe
  /**
   * The Find My helper (ADR-0084); tests pass the fake. With none given it is `missingHelper()`
   * until the staged one (#1373) takes that place.
   */
  helper?: FindMyHelper
}

/** The plugin, with its probe and helper passed in so tests use fakes. */
export function presencePlugin(options: PresenceOptions = {}) {
  const probe = options.probe ?? windowsProbe()
  const helper = options.helper ?? missingHelper()
  const signIns = new AppleSignIns(helper)
  // What the last check and prune left, for the status hook (#206). In memory: a database that
  // fails can't hold that it failed.
  let probeFailed = false
  let pruneFailed = false
  /**
   * Since when the check has looked without a break (no restart, pause or failed look): the away
   * time counts from here at the earliest, so time it couldn't look is never "no sighting".
   */
  let lookingSince: number | null = null
  /** The presence.state this process last put on the bus ("home|since"); null for none. */
  let published: string | null = null
  // The check and the delete run one at a time, so a delete never lands between a check's
  // write and its publish. The pause is read again instead: it never waits for a check.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run)
    queue = next.catch(() => undefined)
    return next
  }

  const paused = isPaused

  /** Puts the stored state on the bus when it isn't there yet: after a start, a resume or a change. */
  const announce = (ctx: PluginContext, now: { home: boolean; since: string | null }) => {
    if (now.since === null) return
    const key = `${String(now.home)}|${now.since}`
    if (key === published) return
    ctx.emit(state, { home: now.home, since: now.since })
    published = key
  }

  /** Set up: a device the network check looks for, or a place a shared location can be in. */
  const setUp = async (ctx: PluginContext, devices: readonly Device[] | null) =>
    devices !== null || (await ctx.db.select({ id: places.id }).from(places).limit(1)).length > 0

  const view = async (ctx: PluginContext): Promise<Status> => {
    const s = await readSettings(ctx)
    const devices = parseDevices(await ctx.secrets.get(DEVICES_SECRET))
    const now = await currentState(ctx)
    return {
      ...now,
      // Named one by one: Silas reads this answer, and the settings row holds Find My's too.
      awayAfterMinutes: s.awayAfterMinutes,
      paused: s.paused,
      setup: (await setUp(ctx, devices)) ? null : SETUP_STEP,
      apple: {
        phone: await signIns.state(ctx, 'phone', s),
        items: await signIns.state(ctx, 'items', s),
      },
    }
  }

  const check = async (ctx: PluginContext): Promise<void> => {
    // Nothing runs while paused: the probe isn't asked (ADR-0036 decision 1).
    if (await paused(ctx)) {
      lookingSince = null
      return
    }
    const stored = await currentState(ctx)
    // Read again before each publish: a paused portal publishes nothing new.
    if (!(await paused(ctx))) announce(ctx, stored)
    const devices = parseDevices(await ctx.secrets.get(DEVICES_SECRET))
    if (devices === null) return
    let seen: string[]
    try {
      seen = await probe.look(devices, ctx.signal)
      probeFailed = false
    } catch (err) {
      probeFailed = true
      lookingSince = null
      ctx.log.warn({ error: errorName(err) }, 'presence probe failed')
      return
    }
    const now = ctx.now()
    const at = now.toISOString()
    lookingSince ??= now.getTime()
    const s = await readSettings(ctx)
    const before = await currentState(ctx)
    let change: { kind: 'arrived' | 'left'; at: string } | null = null
    if (seen.length > 0) {
      if (!before.home) change = { kind: 'arrived', at }
    } else if (before.home) {
      // Away only after no sighting for the away time while looking, and since home began (a
      // place may have set it, #509); it left at the last sighting.
      const last = await lastSighting(ctx, devices)
      const since = before.since === null ? 0 : Date.parse(before.since)
      const from = Math.max(last === null ? 0 : Date.parse(last), lookingSince, since)
      if (now.getTime() - from >= s.awayAfterMinutes * MINUTE_MS) {
        const since = before.since ?? at
        change = { kind: 'left', at: last === null || last < since ? at : last }
      }
    }
    const writes = seen.map((deviceId) =>
      ctx.db
        .insert(sightings)
        .values({ id: randomUUIDv7(), deviceId, seenAt: at, createdAt: at, updatedAt: at })
        .onConflictDoUpdate({ target: sightings.deviceId, set: { seenAt: at, updatedAt: at } }),
    )
    const recorded =
      change === null
        ? []
        : [
            ctx.db.insert(changes).values({
              id: randomUUIDv7(),
              kind: change.kind,
              at: change.at,
              day: ctx.dayOf(new Date(change.at)),
              createdAt: at,
              updatedAt: at,
            }),
          ]
    const batch = [...writes, ...recorded]
    // Read again just before the write: a reading that comes back while paused is dropped.
    if (await paused(ctx)) {
      lookingSince = null
      return
    }
    // The sightings and the change land together, or neither does.
    if (batch.length > 0) await ctx.db.batch(batch)
    // And before publishing. What was written stays, and goes on the bus with the first check
    // after a resume.
    if (change === null || (await paused(ctx))) return
    announce(ctx, { home: change.kind === 'arrived', since: change.at })
    ctx.emit(change.kind === 'arrived' ? arrived : left, { at: change.at })
    ctx.emit(updated, { at })
    ctx.log.info({ kind: change.kind, devices: seen.length }, 'presence changed')
  }

  /**
   * A location fix from core (#509). Kept only while on and not paused, with a place named, and
   * when it was taken within the last day. A single share counts at once; a live share's update
   * moves the owner only when the fix before it was live, in the same place and at most half an
   * hour older, so one stray fix changes nothing; a fix less sure than the place's radius moves
   * nothing either. Entering or leaving a place marked home sets home or away, as the network
   * check does: one state, whichever sees the change first. The fix replaces the one before it.
   */
  const takeFix = async (
    input: { lat: number; lon: number; accuracyM?: number | undefined; live: boolean; at: string },
    ctx: PluginContext,
  ): Promise<{ kept: boolean; placeId: string | null }> => {
    const none = { kept: false, placeId: null }
    // Core gave up on a call that waited too long: it told the owner nothing was kept.
    ctx.signal.throwIfAborted()
    if (await paused(ctx)) return none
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
    const stored = await currentPlace(ctx)
    // A place deleted since is no longer one the owner is at.
    const p = named.some((pl) => pl.id === stored) ? stored : null
    const agrees =
      prev !== undefined &&
      prev.live &&
      prev.placeId === q &&
      takenMs - Date.parse(prev.takenAt) <= LIVE_AGREE_MS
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
    if (await paused(ctx)) return none
    // The fix and the changes it makes land together, or none of them does.
    await ctx.db.batch(rows)
    // And before publishing: a paused portal publishes nothing new.
    if (!moved || (await paused(ctx))) return { kept: true, placeId: q }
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

  /** One arrival or departure row, as the owner's change to a place writes it. */
  const stayRow = (
    ctx: PluginContext,
    kind: 'arrived' | 'left' | 'leftPlace',
    placeId: string | null,
    at: string,
    id: string,
  ) =>
    ctx.db
      .insert(changes)
      .values({ id, kind, at, day: ctx.dayOf(new Date(at)), placeId, createdAt: at, updatedAt: at })

  /** Publishes what an owner's change to a place ended, unless paused. */
  const told = async (
    ctx: PluginContext,
    home: 'arrived' | 'left' | null,
    leftId: string | null,
    at: string,
  ) => {
    if (await paused(ctx)) return
    if (home !== null) {
      announce(ctx, { home: home === 'arrived', since: at })
      ctx.emit(home === 'arrived' ? arrived : left, { at })
    }
    if (leftId !== null) ctx.emit(leftPlace, { placeId: leftId, at })
    ctx.emit(updated, { at })
  }

  const prune = async (ctx: PluginContext): Promise<void> => {
    const now = ctx.now().getTime()
    try {
      await ctx.db.batch([
        ctx.db.delete(sightings).where(lt(sightings.seenAt, iso(now - RAW_KEEP_MS))),
        ctx.db.delete(changes).where(lt(changes.at, iso(now - DERIVED_KEEP_MS))),
        ctx.db.delete(fixes).where(lt(fixes.takenAt, iso(now - RAW_KEEP_MS))),
      ])
      pruneFailed = false
    } catch (err) {
      // The portal is failing until a prune works (ADR-0036 decision 3); reads still ignore
      // sightings older than 24 hours.
      pruneFailed = true
      throw new Error(`The prune of old readings failed (${errorName(err)}).`, { cause: err })
    }
  }

  const portalStatus = async (ctx: PluginContext): Promise<PortalStatus> => {
    const text = await ctx.secrets.get(DEVICES_SECRET)
    if (text !== null && parseDevices(text) === null) return needsSetup(BAD_SECRET_STEP)
    if (!(await setUp(ctx, parseDevices(text)))) return needsSetup(SETUP_STEP)
    const s = await readSettings(ctx)
    for (const account of ACCOUNTS) {
      if ((await signIns.state(ctx, account, s)) === 'reauth_needed') {
        return needsSetup(REAUTH_STEPS[account])
      }
    }
    if (pruneFailed)
      return failing("Old readings couldn't be deleted; the next hourly prune tries again.")
    if (probeFailed)
      return failing("The network check didn't run; the next one tries again in a minute.")
    return READY
  }

  return definePlugin({
    manifest,
    status: portalStatus,
    knows: {
      // No daily line until a sense's lines can be deleted from the daily summary (ADR-0036
      // decision 4): until then the summary holds nothing of this portal's.
      dailyLine: () => null,
    },
    actions: [
      implement(status, (_input, ctx) => view(ctx)),
      implement(kept, (_input, ctx) => keptOf(ctx)),
      implement(forget, (_input, ctx) =>
        serial(async () => {
          // The places are the owner's settings: they stay.
          await ctx.db.batch([
            ctx.db.delete(sightings),
            ctx.db.delete(changes),
            ctx.db.delete(fixes),
          ])
          // The rows are gone first: the retained state goes after them.
          ctx.dropRetained(state)
          published = null
          ctx.log.info({}, 'presence forgotten')
          if (!(await paused(ctx))) ctx.emit(updated, { at: ctx.now().toISOString() })
          return keptOf(ctx)
        }),
      ),
      implement(setPaused, async ({ paused: on }, ctx) => {
        await saveSettings(ctx, { paused: on })
        // A pause is a break in looking, and ends a failed look's `failing`.
        lookingSince = null
        if (on) {
          probeFailed = false
          // The helper stops with the pause (ADR-0084 decision 4); the next ask starts it.
          await helper.stop()
        }
        ctx.log.info({ paused: on }, on ? 'presence paused' : 'presence resumed')
        return view(ctx)
      }),
      implement(setSettings, async ({ awayAfterMinutes }, ctx) => {
        if (awayAfterMinutes !== undefined) await saveSettings(ctx, { awayAfterMinutes })
        ctx.log.info({ awayAfterMinutes }, 'presence away time set')
        return view(ctx)
      }),
      implement(fix, (input, ctx) => serial(() => takeFix(input, ctx))),
      implement(placesAction, (_input, ctx) => placeList(ctx)),
      implement(savePlace, ({ id, ...place }, ctx) =>
        serial(async () => {
          const at = ctx.now().toISOString()
          if (id === null) {
            const [{ n } = { n: 0 }] = await ctx.db.select({ n: count() }).from(places)
            if (n >= MAX_PLACES) {
              throw new ActionError('too_many_places', `At most ${String(MAX_PLACES)} places.`, 409)
            }
            await ctx.db
              .insert(places)
              .values({ id: randomUUIDv7(), ...place, createdAt: at, updatedAt: at })
            ctx.log.info({ home: place.home }, 'presence place added')
            return placeList(ctx)
          }
          const [old] = await ctx.db
            .select({ home: places.home })
            .from(places)
            .where(eq(places.id, id))
          if (old === undefined) throw new ActionError('unknown_place', 'No such place.', 404)
          // The place the owner is at now counts as home, or no longer does: home agrees.
          const here = (await currentPlace(ctx)) === id
          const before = await currentState(ctx)
          const home =
            here && old.home && !place.home && before.home
              ? 'left'
              : here && !old.home && place.home && !before.home
                ? 'arrived'
                : null
          await ctx.db.batch([
            ctx.db
              .update(places)
              .set({ ...place, updatedAt: at })
              .where(eq(places.id, id)),
            ...(home === null ? [] : [stayRow(ctx, home, null, at, randomUUIDv7())]),
          ])
          ctx.log.info({ home: place.home }, 'presence place changed by the owner')
          if (home !== null) await told(ctx, home, null, at)
          return placeList(ctx)
        }),
      ),
      implement(deletePlace, ({ id }, ctx) =>
        serial(async () => {
          const [old] = await ctx.db
            .select({ home: places.home })
            .from(places)
            .where(eq(places.id, id))
          if (old === undefined) throw new ActionError('unknown_place', 'No such place.', 404)
          // Deleting the place the owner is at ends the stay there, and home when it made it.
          const at = ctx.now().toISOString()
          const here = (await currentPlace(ctx)) === id
          const home = here && old.home && (await currentState(ctx)).home ? 'left' : null
          const ids = [randomUUIDv7(), randomUUIDv7()].sort()
          await ctx.db.batch([
            ctx.db.delete(places).where(eq(places.id, id)),
            ...(here ? [stayRow(ctx, 'leftPlace', id, at, ids[0] ?? randomUUIDv7())] : []),
            ...(home === null ? [] : [stayRow(ctx, home, null, at, ids[1] ?? randomUUIDv7())]),
          ])
          ctx.log.info({ here }, 'presence place deleted')
          if (here) await told(ctx, home, id, at)
          return placeList(ctx)
        }),
      ),
      implement(appleSignIn, (input, ctx) => signIns.signIn(ctx, input)),
      implement(appleSignOut, async ({ account }, ctx) => {
        await signIns.signOut(ctx, account)
        return view(ctx)
      }),
    ],
    events: [updated, arrived, left, state, atPlace, leftPlace, itemAtPlace, itemLeftPlace],
    jobs: [
      defineJob({
        name: 'presence.check',
        description:
          'Looks for the named devices every minute: home after one sighting, away after none for the away time.',
        schedule: '* * * * *',
        catchUp: false,
        quiet: true,
        timeoutMs: 30_000,
        run: (ctx) => serial(() => check(ctx)),
      }),
      defineJob({
        name: 'presence.prune',
        description:
          'Every hour, deletes sightings older than 24 hours and arrivals and departures older than 400 days.',
        schedule: '17 * * * *',
        timeoutMs: 60_000,
        run: prune,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default presencePlugin()
