// Presence on the server (#508): a sense (ADR-0036) that says whether the owner is home. Every
// minute `presence.check` asks the probe whether a named device answers on the home network:
// home after one sighting, away after none for the away time. Every hour `presence.prune` deletes
// sightings older than 24 hours and arrivals and departures older than 400 days. Off until the
// owner switches it on; a paused portal looks for nothing, keeps nothing and publishes nothing.
// Device addresses live only in the secret `presence.devices`: the tables, events, logs and
// actions hold device ids, counts, switches and times.
//
// Set-up (O46, ADR-0087 decisions 2 and 3): the owner presses "Find my phone" in the body and the
// search (./search.ts) finds the phone on the home Wi-Fi; the owner keeps it under a short name,
// which writes it into the secret. When no named device answers the usual look, the check sweeps
// the hub's own network once (at most once a minute) and looks again, so a phone the router gave
// a new address is still seen, and its new address is stored.
//
// Apple (O46, ADR-0087): the owner signs in to Apple in the body (./apple/sign-in.ts), and the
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
  forget,
  kept,
  removeDevice,
  left,
  MAX_NAMED_DEVICES,
  MAX_RECENT,
  nowCheck,
  playSound,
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
import type { FindMyHelper } from './apple/helper.ts'
import { processHelper } from './apple/process.ts'
import { AppleSignIns } from './apple/sign-in.ts'
import {
  devicesText,
  namedAmong,
  parseDevices,
  windowsProbe,
  type Device,
  type Probe,
} from './probe.ts'
import { changes, sightings } from './schema.ts'
import { PhoneSearch, realClock, type SearchClock } from './search.ts'
import {
  currentState,
  DERIVED_KEEP_MS,
  isPaused,
  iso,
  MINUTE_MS,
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

/** The longest gap between two looks that still counts as looking without a break. */
const LOOK_GAP_MS = 3 * MINUTE_MS

/**
 * The secrets the removed items left (#1409, ADR-0087): their keys and their sign-in's session.
 * The first state read or check after a start deletes them when held.
 */
export const RETIRED_SECRETS = ['item-keys', 'apple-items'] as const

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
  const held = (r: typeof s) => ({
    count: r?.count ?? 0,
    oldest: r?.oldest ?? null,
    newest: r?.newest ?? null,
  })
  // The derived rows themselves (ADR-0036 decision 4), the newest first.
  const recent = await ctx.db
    .select({ kind: changes.kind, at: changes.at })
    .from(changes)
    .orderBy(desc(changes.at), desc(changes.createdAt), desc(changes.id))
    .limit(MAX_RECENT)
  return {
    sightings: held(s),
    changes: held(c),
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
  /** When the check last looked: a longer gap than LOOK_GAP_MS (the hub slept) is a break. */
  let lastLook: number | null = null
  /** The minute (of the epoch) the check last swept in: at most one sweep a minute. */
  let sweptMinute: number | null = null
  /** Whether this process has deleted the retired secrets yet. */
  let retired = false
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

  /** The owner's Apple devices, Play sound and the daily touch. */
  const apple = new AppleDeviceReads({
    helper,
    signIns,
    ...(options.home === undefined ? {} : { home: options.home }),
  })

  /**
   * Home or away as stored, while a named device is there to look for. With none, nothing is
   * known: the last arrival stays in the history, and no departure is made up for it.
   */
  const stateOf = async (
    ctx: PluginContext,
    devices: readonly Device[] | null,
  ): Promise<{ home: boolean; since: string | null }> =>
    devices === null ? { home: false, since: null } : await currentState(ctx)

  /** Takes presence.state off the bus while no named device is left to look for. */
  const unannounce = (ctx: PluginContext) => {
    if (published === null) return
    ctx.dropRetained(state)
    published = null
  }

  const view = async (ctx: PluginContext): Promise<Status> => {
    const s = await readSettings(ctx)
    const devices = parseDevices(await ctx.secrets.get(DEVICES_SECRET))
    const now = await stateOf(ctx, devices)
    return {
      ...now,
      // Named one by one: Silas reads this answer, and the settings row holds the sign-in's too.
      awayAfterMinutes: s.awayAfterMinutes,
      paused: s.paused,
      setup: devices === null ? SETUP_STEP : null,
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
      // The named devices' stored addresses say which adapter is the home network's.
      const stored = devices.flatMap((d) => (d.ip === null ? [] : [d.ip]))
      found = namedAmong(await probe.sweep(ctx.signal, stored), devices)
    } catch (err) {
      // The usual look worked: a sweep that didn't is no failed check.
      ctx.log.warn({ error: errorName(err) }, 'presence sweep failed')
      return []
    }
    if (found.moved.length > 0 && !(await paused(ctx))) await storeMoves(ctx, found.moved)
    return found.seen
  }

  /** Deletes the retired secrets when held, once a process; a failure tries again next check. */
  const retire = async (ctx: PluginContext): Promise<void> => {
    if (retired) return
    try {
      let deleted = 0
      for (const name of RETIRED_SECRETS) {
        if (!(await ctx.secrets.has(name))) continue
        await ctx.secrets.delete(name)
        deleted++
      }
      retired = true
      if (deleted > 0) ctx.log.info({ deleted }, 'presence retired secrets deleted')
    } catch (err) {
      ctx.log.warn({ error: errorName(err) }, 'presence retired secrets not deleted')
    }
  }

  const check = async (ctx: PluginContext): Promise<void> => {
    await retire(ctx)
    // Nothing runs while paused: the probe isn't asked (ADR-0036 decision 1).
    if (await paused(ctx)) {
      lookingSince = null
      return
    }
    const devices = parseDevices(await ctx.secrets.get(DEVICES_SECRET))
    if (devices === null) {
      // Nothing to look for: a state from before the last device went isn't put back.
      lookingSince = null
      unannounce(ctx)
      return
    }
    const stored = await currentState(ctx)
    // Read again before each publish: a paused portal publishes nothing new.
    if (!(await paused(ctx))) announce(ctx, stored)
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
    // The check runs each minute: a longer gap (the hub slept, or the job was held up) is time it
    // couldn't look, never "no sighting".
    if (lastLook !== null && now.getTime() - lastLook > LOOK_GAP_MS) lookingSince = null
    lastLook = now.getTime()
    lookingSince ??= now.getTime()
    const s = await readSettings(ctx)
    const before = await currentState(ctx)
    let change: { kind: 'arrived' | 'left'; at: string } | null = null
    if (seen.length > 0) {
      if (!before.home) change = { kind: 'arrived', at }
    } else if (before.home) {
      // Away only after no sighting for the away time while looking, and since home began; it
      // left at the last sighting.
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

  const prune = async (ctx: PluginContext): Promise<void> => {
    const now = ctx.now().getTime()
    const cutoff = iso(now - DERIVED_KEEP_MS)
    try {
      // Home for longer than the limit: the arrival goes like any older row, and an arrival
      // dated at the limit takes its place, so the state holds and the next check sees no new
      // one (ADR-0036 decision 3: no row older than the limit is kept). Nothing is published.
      const last = await currentState(ctx)
      const carried = last.home && last.since !== null && last.since < cutoff
      const at = iso(now)
      await ctx.db.batch([
        ctx.db.delete(sightings).where(lt(sightings.seenAt, iso(now - RAW_KEEP_MS))),
        ctx.db.delete(changes).where(lt(changes.at, cutoff)),
        ...(carried
          ? [
              ctx.db.insert(changes).values({
                id: randomUUIDv7(),
                kind: 'arrived',
                at: cutoff,
                day: ctx.dayOf(new Date(cutoff)),
                createdAt: at,
                updatedAt: at,
              }),
            ]
          : []),
      ])
      // The state on the bus already says home: the moved arrival isn't put there again.
      if (carried && published === `true|${String(last.since)}`) published = `true|${cutoff}`
      pruneFailed = false
    } catch (err) {
      // The portal is failing until a prune works (ADR-0036 decision 3); reads still ignore
      // sightings older than 24 hours.
      pruneFailed = true
      throw new Error(`The prune of old readings failed (${errorName(err)}).`, { cause: err })
    }
  }

  const portalStatus = async (ctx: PluginContext): Promise<PortalStatus> => {
    // Core reads the state at start: the retired secrets go then, or at the first check.
    await retire(ctx)
    const text = await ctx.secrets.get(DEVICES_SECRET)
    if (text !== null && parseDevices(text) === null) return needsSetup(BAD_SECRET_STEP)
    if (text === null) return needsSetup(SETUP_STEP)
    // Home or away never depends on Apple (ADR-0087 decision 1): an ended Apple sign-in or a list
    // that wasn't read shows in the body's Apple row, not here.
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
      // A rule's check (#1419): the stored state as presence.status answers it, as switches only.
      // Known once a first arrival is stored, while a named device is there to look for; it asks
      // nothing of the network.
      implement(nowCheck, async (_input, ctx) => {
        const now = await stateOf(ctx, parseDevices(await ctx.secrets.get(DEVICES_SECRET)))
        const known = now.since !== null
        return { known, home: known && now.home, paused: await isPaused(ctx) }
      }),
      implement(kept, (_input, ctx) => keptOf(ctx)),
      implement(forget, (_input, ctx) =>
        serial(async () => {
          // The named devices and the settings stay.
          await ctx.db.batch([ctx.db.delete(sightings), ctx.db.delete(changes)])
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
        if (Object.keys(patch).length > 0) await saveSettings(ctx, patch)
        ctx.log.info({ ...patch }, 'presence settings set')
        return view(ctx)
      }),
      implement(searchStart, async (_input, ctx) => {
        if (await paused(ctx)) {
          throw new ActionError('paused', 'Presence is paused: resume it to search.', 409)
        }
        // The kept devices' stored addresses: a search for another one asks the adapter the
        // check asks.
        const named = parseDevices(await ctx.secrets.get(DEVICES_SECRET)) ?? []
        return search.start(
          ctx,
          named.flatMap((d) => (d.ip === null ? [] : [d.ip])),
        )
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
          if (devices.length === 1) {
            await ctx.secrets.delete(DEVICES_SECRET)
            unannounce(ctx)
          } else {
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
    ],
    events: [updated, arrived, left, state],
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
        name: 'presence.prune',
        description:
          'Every hour, deletes sightings older than 24 hours, and arrivals and departures older than 400 days.',
        schedule: '17 * * * *',
        timeoutMs: 60_000,
        run: prune,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default presencePlugin()
