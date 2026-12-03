// The owner's Apple devices (#1406, ADR-0086 decisions 4 to 6): the list read only when the
// owner looks, Play sound only on the owner's press, and the daily touch that keeps the sign-in's
// session fresh. Nothing of a device is kept: not in the database, a log line or an event. The
// last good list is held in memory for a minute so a second look asks Apple nothing: a timer
// drops it when the minute is up, and a pause, a sign-out, a new sign-in or Apple ending the
// session drops it sooner. The ids of the last list stay (no name, no coordinate) so Play sound
// refuses any other id before the helper is asked.
import { ActionError, type PluginContext } from '@silas/sdk'
import {
  HERE_M,
  MAX_APPLE_DEVICES,
  type AppleDevice,
  type AppleDevices,
  type AppleFailure,
} from '../../contract.ts'
import { isPaused, readSettings } from '../store.ts'
import { helperErrorKind, type FindMyHelper, type HelperDevice } from './helper.ts'
import { SESSION_SECRETS, type AppleSignIns } from './sign-in.ts'

/** How long the last list answers a second look without asking Apple. */
export const REUSE_MS = 60_000

/** A point to judge "here" from, or null when there is none. */
export type HomePoint = { lat: number; lon: number } | null

/** The Earth's mean radius in metres. */
const EARTH_M = 6_371_008.8

const rad = (deg: number) => (deg * Math.PI) / 180

/** The great-circle distance in metres between two points (haversine). */
export function distanceM(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Whether a device reads as here: within HERE_M of the home point. Null when the device or the
 * home point has no location.
 */
export function hereOf(device: Pick<HelperDevice, 'lat' | 'lon'>, home: HomePoint): boolean | null {
  if (home === null || device.lat === null || device.lon === null) return null
  return distanceM({ lat: device.lat, lon: device.lon }, home) <= HERE_M
}

/** The answer when Apple was not asked, or its answer can't be shown. */
const empty = (failed: AppleFailure | null = null): AppleDevices => ({
  devices: [],
  readAt: null,
  failed,
})

export interface AppleDevicesDeps {
  helper: FindMyHelper
  signIns: AppleSignIns
  /**
   * The point "here" is judged from. Portals don't see the owner profile's location (OwnerInfo is
   * the name, time zone and units), so core passes none today and every device's `here` is null.
   */
  home?: (ctx: PluginContext) => HomePoint
}

export class AppleDeviceReads {
  readonly #d: AppleDevicesDeps
  /** The last good list and when it was read; in memory only, for REUSE_MS. */
  #last: { at: number; answer: AppleDevices } | null = null
  /** Drops #last when its minute is up, so names and coordinates never outstay it. */
  #expiry: ReturnType<typeof setTimeout> | null = null
  /** The ids in the last list this process read: the only ones Play sound takes. */
  #ids: ReadonlySet<string> = new Set()
  #sounding = false

  constructor(deps: AppleDevicesDeps) {
    this.#d = deps
  }

  /** Drops the held list and its ids: on a pause, a sign-out, a sign-in and Apple's refusal. */
  clear(): void {
    this.#drop()
    this.#ids = new Set()
  }

  /** Drops the held list (not the ids Play sound checks) and its timer. */
  #drop(): void {
    this.#last = null
    if (this.#expiry !== null) clearTimeout(this.#expiry)
    this.#expiry = null
  }

  /** Holds a list for REUSE_MS: a timer that never keeps core running drops it after. */
  #hold(last: { at: number; answer: AppleDevices }): void {
    this.#drop()
    this.#last = last
    const timer = setTimeout(() => {
      if (this.#last === last) this.#drop()
    }, REUSE_MS)
    timer.unref()
    this.#expiry = timer
  }

  /** `presence.appleDevices`: the account's own devices, asked only when called. */
  async list(ctx: PluginContext, fresh: boolean): Promise<AppleDevices> {
    // Paused or signed out, Apple isn't asked (ADR-0084 decision 4) and nothing is held.
    if ((await isPaused(ctx)) || !(await ctx.secrets.has(SESSION_SECRETS.phone))) {
      this.clear()
      return empty()
    }
    const now = ctx.now().getTime()
    const last = this.#last
    if (!fresh && last !== null && now >= last.at && now - last.at < REUSE_MS) return last.answer
    this.#drop()
    let answer
    try {
      answer = await this.#d.signIns.useSession(ctx, 'phone', (session) =>
        this.#d.helper.devices({ session }, ctx.signal),
      )
    } catch (err) {
      const kind = helperErrorKind(err)
      ctx.log.warn({ outcome: kind }, 'presence Apple devices failed')
      // A refused session is gone and reads reauth: the answer is the empty one.
      if (kind === 'apple-refused') {
        this.clear()
        return empty()
      }
      return empty(kind === 'missing' ? 'no_helper' : 'no_answer')
    }
    // Signed out or in again while it ran, or paused: nothing is shown or held.
    if (answer === null || (await isPaused(ctx))) return empty()
    await this.#d.signIns.held(ctx, await readSettings(ctx))
    const home = this.#d.home?.(ctx) ?? null
    const devices: AppleDevice[] = answer.devices
      .slice(0, MAX_APPLE_DEVICES)
      .map((d) => ({ ...d, here: hereOf(d, home) }))
    const result: AppleDevices = { devices, readAt: ctx.now().toISOString(), failed: null }
    this.#hold({ at: now, answer: result })
    this.#ids = new Set(devices.map((d) => d.id))
    // A count only: never a name, an id or a coordinate.
    ctx.log.info({ outcome: 'listed', devices: devices.length }, 'presence Apple devices listed')
    return result
  }

  /** `presence.playSound`: one at a time, only for an id in the last list read. */
  async playSound(ctx: PluginContext, deviceId: string): Promise<{ ok: boolean }> {
    if (await isPaused(ctx)) {
      throw new ActionError('paused', 'Presence is paused: resume it to play a sound.', 409)
    }
    if (!(await ctx.secrets.has(SESSION_SECRETS.phone))) {
      throw new ActionError('signed_out', 'Sign in to Apple first.', 409)
    }
    if (this.#sounding) {
      throw new ActionError('busy', 'A sound is being played already: try again in a moment.', 409)
    }
    // Before the helper is asked: the helper checks the account's own list again before Apple.
    if (!this.#ids.has(deviceId)) {
      throw new ActionError('unknown_device', 'That device isn’t in the list: refresh it.', 409)
    }
    this.#sounding = true
    let outcome: string
    try {
      const answer = await this.#d.signIns.useSession(ctx, 'phone', (session) =>
        this.#d.helper.playSound({ session, deviceId }, ctx.signal),
      )
      outcome = answer === null ? 'signed_out' : 'played'
    } catch (err) {
      outcome = helperErrorKind(err)
      if (outcome === 'apple-refused') this.clear()
    } finally {
      this.#sounding = false
    }
    // Neither the device's id nor its name: the outcome alone.
    ctx.log.info({ outcome }, 'presence Apple sound asked')
    return { ok: outcome === 'played' }
  }

  /**
   * The daily job `presence.appleTouch`: while signed in and not paused, the helper restores the
   * session and the refreshed one is saved. It reads no device and no location.
   */
  async touch(ctx: PluginContext): Promise<void> {
    if (await isPaused(ctx)) return
    if (!(await ctx.secrets.has(SESSION_SECRETS.phone))) return
    let outcome: string
    try {
      const answer = await this.#d.signIns.useSession(ctx, 'phone', (session) =>
        this.#d.helper.touch({ session }, ctx.signal),
      )
      outcome = answer === null ? 'signed_out' : 'touched'
      if (answer !== null) await this.#d.signIns.held(ctx, await readSettings(ctx))
    } catch (err) {
      outcome = helperErrorKind(err)
      if (outcome === 'apple-refused') this.clear()
    }
    ctx.log.info({ outcome }, 'presence Apple session touched')
  }
}
