// Presence on the server (#508): a sense (ADR-0036) that says whether the owner is home. Every
// minute `presence.check` asks the probe whether a named device answers on the home network:
// home after one sighting, away after none for the away time. Every hour `presence.prune` deletes
// sightings older than 24 hours and arrivals and departures older than 400 days. Off until the
// owner switches it on; a paused portal looks for nothing, keeps nothing and publishes nothing.
// Device addresses live only in the secret `presence.devices`: the tables, events, logs and
// actions hold device ids, counts, switches and times.
import { randomUUIDv7 } from 'node:crypto'
import {
  defineJob,
  definePlugin,
  failing,
  implement,
  needsSetup,
  READY,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import { and, count, desc, gte, inArray, lt, max, min } from 'drizzle-orm'
import {
  arrived,
  DEFAULT_AWAY_AFTER_MINUTES,
  forget,
  kept,
  left,
  MAX_RECENT,
  setPaused,
  setSettings,
  state,
  status,
  updated,
  type Kept,
  type Status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { parseDevices, windowsProbe, type Device, type Probe } from './probe.ts'
import { changes, settings, SETTINGS_ROW, sightings } from './schema.ts'

/** The secret (short name) that names the devices: `presence.devices`. */
export const DEVICES_SECRET = 'devices'

export const SETUP_STEP =
  'Name the devices that mean home with `cli secrets set presence.devices`, as the README says.'
const BAD_SECRET_STEP =
  "presence.devices doesn't read as a list of devices: store it again with `cli secrets set presence.devices`."

const MINUTE_MS = 60_000
/** Raw readings: a day at most (ADR-0036 decision 3). Reads ignore older ones whatever the prune did. */
export const RAW_KEEP_MS = 24 * 60 * MINUTE_MS
/** Derived rows: 400 days. */
export const DERIVED_KEEP_MS = 400 * 24 * 60 * MINUTE_MS

const iso = (ms: number) => new Date(ms).toISOString()
const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err)

interface Settings {
  awayAfterMinutes: number
  paused: boolean
}

/** The settings row, or the defaults before the owner changed one. */
async function readSettings(ctx: PluginContext): Promise<Settings> {
  const [row] = await ctx.db
    .select({ awayAfterMinutes: settings.awayAfterMinutes, paused: settings.paused })
    .from(settings)
  return row ?? { awayAfterMinutes: DEFAULT_AWAY_AFTER_MINUTES, paused: false }
}

async function saveSettings(ctx: PluginContext, patch: Partial<Settings>): Promise<void> {
  const at = ctx.now().toISOString()
  const values = { ...(await readSettings(ctx)), ...patch }
  await ctx.db
    .insert(settings)
    .values({ id: SETTINGS_ROW, ...values, createdAt: at, updatedAt: at })
    .onConflictDoUpdate({ target: settings.id, set: { ...patch, updatedAt: at } })
}

/** Home or away from the last arrival or departure; away with no `since` before the first. */
async function currentState(ctx: PluginContext): Promise<{ home: boolean; since: string | null }> {
  const [last] = await ctx.db
    .select({ kind: changes.kind, at: changes.at })
    .from(changes)
    // A departure dated at the last sighting can share its arrival's `at`: the later write wins.
    .orderBy(desc(changes.at), desc(changes.createdAt), desc(changes.id))
    .limit(1)
  return last === undefined
    ? { home: false, since: null }
    : { home: last.kind === 'arrived', since: last.at }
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
  return { sightings: held(s), changes: held(c), recent }
}

export interface PresenceOptions {
  /** How it looks for the devices; the Windows probe by default. */
  probe?: Probe
}

/** The plugin, with its probe passed in so tests use a fake. */
export function presencePlugin(options: PresenceOptions = {}) {
  const probe = options.probe ?? windowsProbe()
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

  const paused = async (ctx: PluginContext) => (await readSettings(ctx)).paused

  /** Puts the stored state on the bus when it isn't there yet: after a start, a resume or a change. */
  const announce = (ctx: PluginContext, now: { home: boolean; since: string | null }) => {
    if (now.since === null) return
    const key = `${String(now.home)}|${now.since}`
    if (key === published) return
    ctx.emit(state, { home: now.home, since: now.since })
    published = key
  }

  const view = async (ctx: PluginContext): Promise<Status> => {
    const s = await readSettings(ctx)
    const devices = parseDevices(await ctx.secrets.get(DEVICES_SECRET))
    const now = await currentState(ctx)
    return { ...now, ...s, setup: devices === null ? SETUP_STEP : null }
  }

  const check = async (ctx: PluginContext): Promise<void> => {
    // Nothing runs while paused: the probe isn't asked (ADR-0036 decision 1).
    if (await paused(ctx)) {
      lookingSince = null
      return
    }
    const devices = parseDevices(await ctx.secrets.get(DEVICES_SECRET))
    if (devices === null) return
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
    const now = ctx.now()
    const at = now.toISOString()
    lookingSince ??= now.getTime()
    const s = await readSettings(ctx)
    const before = await currentState(ctx)
    let change: { kind: 'arrived' | 'left'; at: string } | null = null
    if (seen.length > 0) {
      if (!before.home) change = { kind: 'arrived', at }
    } else if (before.home) {
      // Away only after no sighting for the away time while looking; it left at the last sighting.
      const last = await lastSighting(ctx, devices)
      const from = Math.max(last === null ? 0 : Date.parse(last), lookingSince)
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
    try {
      await ctx.db.batch([
        ctx.db.delete(sightings).where(lt(sightings.seenAt, iso(now - RAW_KEEP_MS))),
        ctx.db.delete(changes).where(lt(changes.at, iso(now - DERIVED_KEEP_MS))),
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
    if (parseDevices(text) === null) return needsSetup(text === null ? SETUP_STEP : BAD_SECRET_STEP)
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
        if (on) probeFailed = false
        ctx.log.info({ paused: on }, on ? 'presence paused' : 'presence resumed')
        return view(ctx)
      }),
      implement(setSettings, async ({ awayAfterMinutes }, ctx) => {
        await saveSettings(ctx, { awayAfterMinutes })
        ctx.log.info({ awayAfterMinutes }, 'presence away time set')
        return view(ctx)
      }),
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
