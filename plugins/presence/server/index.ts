// Presence on the server (#508): a sense (ADR-0036) that says whether the owner is home. Every
// minute `presence.check` asks the probe whether a named device answers on the home network:
// home after one sighting, away after none for the away time. Every hour `presence.prune` deletes
// sightings older than 24 hours and arrivals and departures older than 400 days. Off until the
// owner switches it on; a paused portal looks for nothing, keeps nothing and publishes nothing.
// Device addresses live only in the secret `presence.devices`: the tables, events, logs and
// actions hold device ids, counts, switches and times.
//
// Set-up (O46, ADR-0086 decisions 2 and 3): the owner presses "Find my phone" in the body and the
// search (./search.ts) finds the phone on the home Wi-Fi; the owner keeps it under a short name,
// which writes it into the secret. When no named device answers the usual look, the check sweeps
// the hub's own network once (at most once a minute) and looks again, so a phone the router gave
// a new address is still seen, and its new address is stored.
//
// Places (#509): the owner names places in the widget, and core hands the portal each location
// the owner shares over Telegram through the internal `presence.fix` (ADR-0036 decision 6). The
// last fix is the one raw row it keeps (24 hours at most); entering and leaving a place are
// derived rows, and a place marked home sets the same home state the network check does.
//
// Apple (O46, ADR-0086): the owner signs in to Apple in the body (./apple/sign-in.ts), and the
// helper (./apple/helper.ts) does the Apple part: the owner's own devices, read only when the owner
// looks, and Play sound on the owner's press (./apple/devices.ts). Home or away never depends on
// Apple. Every Apple action is the owner's alone.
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
import { and, count, desc, eq, gte, inArray, lt, max, min } from 'drizzle-orm'
import {
  appleDevices,
  appleSignIn,
  appleSignOut,
  arrived,
  deletePlace,
  fix,
  forget,
  importItems,
  itemAtPlace,
  itemLeftPlace,
  items,
  kept,
  removeDevice,
  removeItem,
  renameItem,
  left,
  leftPlace,
  atPlace,
  MAX_ITEMS,
  MAX_NAMED_DEVICES,
  MAX_PLACES,
  MAX_RECENT,
  places as placesAction,
  playSound,
  savePlace,
  searchKeep,
  searchStart,
  searchStatus,
  setPaused,
  setSettings,
  state,
  status,
  updated,
  type Kept,
  type Status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { AppleDeviceReads, type HomePoint } from './apple/devices.ts'
import { FindMyAsks } from './apple/find-my.ts'
import { dropKey, importKeys, readKeys } from './apple/item-keys.ts'
import type { FindMyHelper } from './apple/helper.ts'
import { PER_ITEM_MS, processHelper } from './apple/process.ts'
import { AppleSignIns } from './apple/sign-in.ts'
import { takeFix } from './fixes.ts'
import * as itemRows from './items.ts'
import {
  devicesText,
  namedAmong,
  parseDevices,
  windowsProbe,
  type Device,
  type Probe,
} from './probe.ts'
import { changes, fixes, itemChanges, itemReports, places, sightings } from './schema.ts'
import { PhoneSearch, realClock, type SearchClock } from './search.ts'
import {
  currentPlace,
  currentState,
  DERIVED_KEEP_MS,
  hasPlace,
  isPaused,
  iso,
  MINUTE_MS,
  placeList,
  RAW_KEEP_MS,
  readSettings,
  saveSettings,
  type Settings,
} from './store.ts'

/** The secret (short name) that names the devices: `presence.devices`. */
export const DEVICES_SECRET = 'devices'

export const SETUP_STEP =
  'Press "Find my phone" in Presence to name the phone that means home on the home Wi-Fi.'
const BAD_SECRET_STEP =
  "presence.devices doesn't read as a list of devices: store it again with `cli secrets set presence.devices`."

export { DERIVED_KEEP_MS, RAW_KEEP_MS }

const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err)

/** The secret's text with one more device, refused when it can't take that one. */
function withDevice(current: string | null, device: Device): string {
  const devices = current === null ? [] : parseDevices(current)
  if (devices === null) throw new ActionError('bad_devices', BAD_SECRET_STEP, 409)
  if (devices.some((d) => d.id === device.id)) {
    throw new ActionError('name_taken', 'A named device already has that name.', 409)
  }
  if (devices.some((d) => d.mac === device.mac)) {
    throw new ActionError('already_named', 'That device is already named.', 409)
  }
  if (devices.length >= MAX_NAMED_DEVICES) {
    throw new ActionError(
      'too_many_devices',
      `At most ${String(MAX_NAMED_DEVICES)} named devices.`,
      409,
    )
  }
  return devicesText([...devices, device])
}

/** Thrown inside a secret's rotation so nothing is saved. */
class NoChange extends Error {
  override name = 'NoChange'
}

/** Each named device's short name and its last sighting within the last 24 hours. */
async function namedDevices(
  ctx: PluginContext,
  devices: readonly Device[] | null,
): Promise<Status['devices']> {
  if (devices === null) return []
  const rows = await ctx.db
    .select({ deviceId: sightings.deviceId, seenAt: sightings.seenAt })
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
  const seen = new Map(rows.map((r) => [r.deviceId, r.seenAt]))
  return devices.map((d) => ({ id: d.id, seenAt: seen.get(d.id) ?? null }))
}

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
   * The Find My helper (ADR-0084); tests pass the fake. By default the one that ships with the
   * app (`processHelper()`), which starts nothing until it is asked and answers `missing` where
   * no helper is staged.
   */
  helper?: FindMyHelper
  /**
   * The point an Apple device's `here` is judged from (HERE_M). Core passes none: a portal
   * doesn't see the owner profile's location, so `here` is null; tests pass one.
   */
  home?: (ctx: PluginContext) => HomePoint
  /** The search's clock and timer; tests pass a fake they move by hand. */
  searchClock?: SearchClock
}

/** The plugin, with its probe and helper passed in so tests use fakes. */
export function presencePlugin(options: PresenceOptions = {}) {
  const probe = options.probe ?? windowsProbe()
  const helper = options.helper ?? processHelper()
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
  /** The minute (of the epoch) the check last swept in: at most one sweep a minute. */
  let sweptMinute: number | null = null
  /** The presence.state this process last put on the bus ("home|since"); null for none. */
  let published: string | null = null
  /** The owner's search for the phone, in memory only. */
  const search = new PhoneSearch({
    sweep: probe.sweep?.bind(probe) ?? null,
    clock: options.searchClock ?? realClock,
  })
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

  /** The items' asks (until #1409). */
  const asks = new FindMyAsks({ helper, signIns, serial })
  /** The owner's Apple devices, Play sound and the daily touch. */
  const apple = new AppleDeviceReads({
    helper,
    signIns,
    ...(options.home === undefined ? {} : { home: options.home }),
  })

  /** The items, each with whether a key is held for it. */
  const itemList = async (ctx: PluginContext) =>
    itemRows.itemList(ctx, new Set((await readKeys(ctx)).keys()))

  /** Set up: a device the network check looks for, or a place a shared location can be in. */
  const setUp = async (ctx: PluginContext, devices: readonly Device[] | null) =>
    devices !== null || (await hasPlace(ctx))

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
      devices: await namedDevices(ctx, devices),
      apple: await signIns.apple(ctx, s),
    }
  }

  /** Stores the named devices' new addresses; a secret that changed meanwhile keeps its own. */
  const storeMoves = async (ctx: PluginContext, moved: readonly Device[]): Promise<void> => {
    try {
      await ctx.secrets.rotate(DEVICES_SECRET, (current) => {
        const stored = parseDevices(current)
        if (stored === null) return Promise.reject(new NoChange())
        const next = stored.map((d) => moved.find((m) => m.id === d.id && m.mac === d.mac) ?? d)
        return Promise.resolve(devicesText(next))
      })
      ctx.log.info({ devices: moved.length }, 'presence device address updated')
    } catch (err) {
      // The sighting still counts; the next sweep stores it again.
      if (!(err instanceof NoChange)) {
        ctx.log.warn({ error: errorName(err) }, 'presence device address not stored')
      }
    }
  }

  /**
   * When the usual look saw no named device: one sweep of the hub's own network (at most one a
   * minute, never while paused), and the named devices among what it read. One at a new address
   * counts as seen, and its new address is stored. Every other device is dropped where it is read.
   */
  const sweepFor = async (ctx: PluginContext, devices: readonly Device[]): Promise<string[]> => {
    if (probe.sweep === undefined) return []
    const minute = Math.floor(ctx.now().getTime() / MINUTE_MS)
    if (sweptMinute === minute || (await paused(ctx))) return []
    sweptMinute = minute
    let found: { seen: string[]; moved: Device[] }
    try {
      found = namedAmong(await probe.sweep(ctx.signal), devices)
    } catch (err) {
      // The usual look worked: a sweep that didn't is no failed check.
      ctx.log.warn({ error: errorName(err) }, 'presence sweep failed')
      return []
    }
    if (found.moved.length > 0 && !(await paused(ctx))) await storeMoves(ctx, found.moved)
    return found.seen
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
    if (seen.length === 0) seen = await sweepFor(ctx, devices)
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
        ctx.db.delete(itemReports).where(lt(itemReports.reportedAt, iso(now - RAW_KEEP_MS))),
        ctx.db.delete(itemChanges).where(lt(itemChanges.at, iso(now - DERIVED_KEEP_MS))),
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
    // Home or away never depends on Apple (ADR-0086 decision 1): an ended Apple sign-in or a list
    // that wasn't read shows in the body's Apple row, not here.
    if (pruneFailed)
      return failing("Old readings couldn't be deleted; the next hourly prune tries again.")
    if (probeFailed)
      return failing("The network check didn't run; the next one tries again in a minute.")
    const items = asks.error()
    if (items !== null) {
      return failing(`Find My didn't answer for the items (${items}); the next ask tries again.`)
    }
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
            // The items are the owner's settings, like the places: only their reports and moves go.
            ctx.db.delete(itemReports),
            ctx.db.delete(itemChanges),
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
          // The search ends, and what it held is forgotten.
          search.clear()
          asks.clear()
          apple.clear()
          // The helper stops with the pause (ADR-0084 decision 4); the next ask starts it.
          await helper.stop()
        }
        ctx.log.info({ paused: on }, on ? 'presence paused' : 'presence resumed')
        return view(ctx)
      }),
      // A patch: only the settings given are written.
      implement(setSettings, async (input, ctx) => {
        const patch: Partial<Settings> = {}
        if (input.awayAfterMinutes !== undefined) patch.awayAfterMinutes = input.awayAfterMinutes
        if (input.itemsMinutes !== undefined) patch.itemsMinutes = input.itemsMinutes
        if (Object.keys(patch).length > 0) await saveSettings(ctx, patch)
        ctx.log.info({ ...patch }, 'presence settings set')
        return view(ctx)
      }),
      implement(searchStart, async (_input, ctx) => {
        if (await paused(ctx)) {
          throw new ActionError('paused', 'Presence is paused: resume it to search.', 409)
        }
        return search.start(ctx)
      }),
      implement(searchStatus, () => search.status()),
      implement(searchKeep, ({ id }, ctx) =>
        serial(async () => {
          const device = search.found()
          if (device === null) {
            throw new ActionError(
              'nothing_found',
              'No device was found to keep: search again.',
              409,
            )
          }
          // Written beside the devices already named; a refusal saves nothing.
          await ctx.secrets.rotate(DEVICES_SECRET, (current) =>
            Promise.resolve(withDevice(current, { id, mac: device.mac, ip: device.ip })),
          )
          search.clear()
          ctx.log.info({}, 'presence device kept')
          if (!(await paused(ctx))) ctx.emit(updated, { at: ctx.now().toISOString() })
          return view(ctx)
        }),
      ),
      implement(removeDevice, ({ id }, ctx) =>
        serial(async () => {
          const devices = parseDevices(await ctx.secrets.get(DEVICES_SECRET))
          if (!devices?.some((d) => d.id === id)) {
            throw new ActionError('unknown_device', 'No named device has that name.', 404)
          }
          if (devices.length === 1) await ctx.secrets.delete(DEVICES_SECRET)
          else {
            await ctx.secrets.rotate(DEVICES_SECRET, (current) => {
              const stored = parseDevices(current)
              if (stored === null) {
                return Promise.reject(new ActionError('bad_devices', BAD_SECRET_STEP, 409))
              }
              return Promise.resolve(devicesText(stored.filter((d) => d.id !== id)))
            })
          }
          // Its sightings go with it.
          await ctx.db.delete(sightings).where(eq(sightings.deviceId, id))
          ctx.log.info({}, 'presence device removed')
          if (!(await paused(ctx))) ctx.emit(updated, { at: ctx.now().toISOString() })
          return view(ctx)
        }),
      ),
      implement(fix, (input, ctx) => serial(() => takeFix(ctx, input, announce))),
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
      implement(appleSignIn, async (input, ctx) => {
        const answer = await signIns.signIn(ctx, input)
        // A new sign-in may be another account: the last one's list goes.
        if (answer.status === 'signed_in') apple.clear()
        return answer
      }),
      implement(appleSignOut, async (_input, ctx) => {
        await signIns.signOut(ctx, 'phone')
        apple.clear()
        return view(ctx)
      }),
      implement(appleDevices, ({ fresh }, ctx) => apple.list(ctx, fresh)),
      implement(playSound, ({ deviceId }, ctx) => apple.playSound(ctx, deviceId)),
      implement(items, (_input, ctx) => itemList(ctx)),
      implement(renameItem, ({ id, label }, ctx) =>
        serial(async () => {
          await itemRows.renameItem(ctx, id, label)
          return itemList(ctx)
        }),
      ),
      implement(removeItem, ({ id }, ctx) =>
        serial(async () => {
          await itemRows.removeItem(ctx, id)
          // Its key goes with it.
          await dropKey(ctx, id)
          if (!(await paused(ctx))) ctx.emit(updated, { at: ctx.now().toISOString() })
          return itemList(ctx)
        }),
      ),
      // In the queue: an import, a removal and a poll's key update never write the keys at once.
      implement(importItems, (input, ctx) =>
        serial(async () => {
          const counts = await importKeys(ctx, input)
          if (!(await paused(ctx))) ctx.emit(updated, { at: ctx.now().toISOString() })
          return counts
        }),
      ),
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
        name: 'presence.appleTouch',
        description:
          "Once a day, while signed in to Apple and not paused, has the helper restore the sign-in's session and saves the refreshed one. Reads no device and no location.",
        // A quiet minute of the owner's night.
        schedule: '23 4 * * *',
        quiet: true,
        // The helper's own minute for a touch ends it first, also behind another request.
        timeoutMs: 5 * MINUTE_MS,
        run: (ctx) => apple.touch(ctx),
      }),
      defineJob({
        name: 'presence.itemsPoll',
        description:
          "Every minute, asks the Find My network for the items' newest reports when their minutes have passed: only while signed in with a key held.",
        schedule: '* * * * *',
        catchUp: false,
        quiet: true,
        // Longer than the helper's own limit for the most items (its minute, plus PER_ITEM_MS
        // for each), with four minutes to spare for a sign-in or a pull ahead of it in the
        // helper's queue, so the helper ends a slow ask first.
        timeoutMs: 60_000 + PER_ITEM_MS * MAX_ITEMS + 4 * MINUTE_MS,
        run: (ctx) => asks.pollItems(ctx),
      }),
      defineJob({
        name: 'presence.prune',
        description:
          "Every hour, deletes sightings, the last fix and the items' reports older than 24 hours, and arrivals and departures older than 400 days.",
        schedule: '17 * * * *',
        timeoutMs: 60_000,
        run: prune,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default presencePlugin()
