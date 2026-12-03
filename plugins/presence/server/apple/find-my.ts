// Find My's asks (#1375, ADR-0084 decision 9), and what the body reads of them. Every minute the
// job `presence.phonePull` pulls the phone's last location from Find Devices when the owner's
// minutes between pulls have passed, and only while the portal is on and not paused, the phone
// account is signed in, a device is picked and a place is named. The pull goes through the fix
// path as a live update, so one stray location changes nothing. It never asks the phone to locate
// itself.
//
// Every minute the job `presence.itemsPoll` asks the Find My network for the items' newest reports
// (#1377) when their minutes (15 at least) have passed, only while on and not paused, the items
// account is signed in and a key is held. Each report goes to `takeItemReport()`.
//
// One ask at a time per account. The helper call runs outside the plugin's serial queue (it can
// take a minute, and must not hold up the network check); the fix it brings is taken inside it.
// A refused session reads `reauth_needed` (./sign-in.ts); any other failure puts the portal in
// `failing` by its kind until an ask works, or a pause or a sign-out ends it.
import { ActionError, type PluginContext } from '@silas/sdk'
import { gte } from 'drizzle-orm'
import {
  MAX_APPLE_DEVICES,
  type AppleAccount,
  type AppleDevice,
  type FindMy,
  type FindMyError,
} from '../../contract.ts'
import { takeFix, type Announce } from '../fixes.ts'
import { takeItemReport } from '../items.ts'
import { fixes } from '../schema.ts'
import {
  hasPlace,
  isPaused,
  iso,
  LIVE_AGREE_MS,
  lastPlaceChange,
  MINUTE_MS,
  RAW_KEEP_MS,
  readSettings,
  saveSettings,
} from '../store.ts'
import {
  helperErrorKind,
  type DevicesAnswer,
  type FindMyHelper,
  type ItemReportsAnswer,
  type VersionAnswer,
} from './helper.ts'
import { heldKeys, readKeys, writeKeys } from './item-keys.ts'
import { REAUTH_STEPS, SESSION_SECRETS, type AppleSignIns } from './sign-in.ts'

export interface FindMyDeps {
  helper: FindMyHelper
  signIns: AppleSignIns
  /** The plugin's one-at-a-time queue for its writes and publishes. */
  serial: <T>(run: () => Promise<T>) => Promise<T>
  announce: Announce
}

/** Whether `minutes` have passed since `last` (or it never ran, or the clock went back). */
const due = (last: string | null, minutes: number, now: number) =>
  last === null || Date.parse(last) > now || now - Date.parse(last) >= minutes * MINUTE_MS

export class FindMyAsks {
  readonly #d: FindMyDeps
  /** The kind of each account's last failed ask, until one works. In memory, like the probe's. */
  readonly #errors: Record<AppleAccount, FindMyError | null> = { phone: null, items: null }
  readonly #busy: Record<AppleAccount, boolean> = { phone: false, items: false }

  constructor(deps: FindMyDeps) {
    this.#d = deps
  }

  /** The kind of the account's last failed ask; null once one works. */
  error(account: AppleAccount): FindMyError | null {
    return this.#errors[account]
  }

  /** Forgets failed asks: on a pause, and on that account's sign-out. */
  clear(account?: AppleAccount): void {
    if (account === undefined || account === 'phone') this.#errors.phone = null
    if (account === undefined || account === 'items') this.#errors.items = null
  }

  /** Notes a failed ask by its kind alone, unless a pause or a sign-out came meanwhile. */
  async #failed(ctx: PluginContext, account: AppleAccount, err: unknown): Promise<void> {
    const kind = helperErrorKind(err)
    ctx.log.warn({ account, outcome: kind }, 'presence Find My ask failed')
    // A refused session reads reauth_needed instead.
    if (kind === 'apple-refused') return
    if (await isPaused(ctx)) return
    if (!(await ctx.secrets.has(SESSION_SECRETS[account]))) return
    // `gone` is the code step's alone: on a pull it is an answer that makes no sense.
    this.#errors[account] = kind === 'gone' ? 'bad-answer' : kind
  }

  /** The job: one pull of the phone's last location, when it is due. */
  async pullPhone(ctx: PluginContext): Promise<void> {
    if (this.#busy.phone) return
    const s = await readSettings(ctx)
    const deviceId = s.phoneDeviceId
    if (s.paused || deviceId === null) return
    if (!(await ctx.secrets.has(SESSION_SECRETS.phone))) return
    // With no place named, nothing could be kept: Apple isn't asked.
    if (!(await hasPlace(ctx))) return
    const now = ctx.now().getTime()
    if (!due(s.phonePulledAt, s.findMyMinutes, now)) return
    this.#busy.phone = true
    try {
      // Read again before the write.
      if (await isPaused(ctx)) return
      await saveSettings(ctx, { phonePulledAt: iso(now) })
      let answer: DevicesAnswer | null
      try {
        // Only the picked device's location comes back: no other's is read (ADR-0036 decision 3).
        answer = await this.#d.signIns.useSession(ctx, 'phone', (session) =>
          this.#d.helper.devices({ session, deviceId }, ctx.signal),
        )
      } catch (err) {
        await this.#failed(ctx, 'phone', err)
        return
      }
      if (answer === null) return
      this.#errors.phone = null
      // A device no longer listed, or one with no location: nothing is taken.
      const location = answer.devices.find((d) => d.id === deviceId)?.location ?? null
      if (location === null) {
        ctx.log.info({ account: 'phone', outcome: 'no_location' }, 'presence Find My pulled')
        return
      }
      const taken = await this.#d.serial(() =>
        takeFix(
          ctx,
          {
            lat: location.lat,
            lon: location.lon,
            accuracyM: location.accuracyM ?? undefined,
            live: true,
            at: location.at,
          },
          this.#d.announce,
          // Two pulls apart, with room for a late one.
          { agreeMs: LIVE_AGREE_MS + 2 * s.findMyMinutes * MINUTE_MS, pulled: true },
        ),
      )
      ctx.log.info(
        { account: 'phone', outcome: taken.kept ? 'taken' : 'dropped' },
        'presence Find My pulled',
      )
    } finally {
      this.#busy.phone = false
    }
  }

  /** The job: one ask for every keyed item's newest report, when it is due. */
  async pollItems(ctx: PluginContext): Promise<void> {
    if (this.#busy.items) return
    const s = await readSettings(ctx)
    if (s.paused) return
    if (!(await ctx.secrets.has(SESSION_SECRETS.items))) return
    const keys = await heldKeys(ctx)
    if (keys.size === 0) return
    const now = ctx.now().getTime()
    if (!due(s.itemsAskedAt, s.itemsMinutes, now)) return
    this.#busy.items = true
    try {
      // Read again before the write.
      if (await isPaused(ctx)) return
      await saveSettings(ctx, { itemsAskedAt: iso(now) })
      const asked = [...keys].map(([id, key]) => ({ id, key }))
      let answer: ItemReportsAnswer | null
      try {
        answer = await this.#d.signIns.useSession(ctx, 'items', (session) =>
          this.#d.helper.itemReports({ session, items: asked }, ctx.signal),
        )
      } catch (err) {
        await this.#failed(ctx, 'items', err)
        return
      }
      if (answer === null) return
      this.#errors.items = null
      let taken = 0
      for (const { id, report } of answer.reports) {
        if (report === null || !keys.has(id)) continue
        if ((await this.#d.serial(() => takeItemReport(ctx, id, report))).kept) taken++
      }
      // Where each key's index stands now goes into that item's key, unless paused meanwhile.
      const aligned = answer.reports.filter((r) => r.aligned !== null && keys.has(r.id))
      if (aligned.length > 0) {
        await this.#d.serial(async () => {
          if (await isPaused(ctx)) return
          const current = await readKeys(ctx)
          for (const { id, aligned: a } of aligned) {
            const key = current.get(id)
            if (key === undefined || a === null) continue
            current.set(id, { ...key, alignedAt: a.at, alignedIndex: a.index })
          }
          await writeKeys(ctx, current)
        })
      }
      ctx.log.info(
        {
          account: 'items',
          outcome: 'asked',
          items: asked.length,
          reports: answer.reports.filter((r) => r.report !== null).length,
          taken,
        },
        'presence Find My asked',
      )
    } finally {
      this.#busy.items = false
    }
  }

  /** `presence.appleDevices`: the phone account's devices, by id and name, for the owner to pick. */
  async devices(ctx: PluginContext): Promise<{ devices: AppleDevice[] }> {
    if (await isPaused(ctx)) {
      throw new ActionError('paused', 'Presence is paused: resume it to list the devices.', 409)
    }
    const signedOut = () =>
      new ActionError('signed_out', 'Sign in to Apple for the phone first.', 409)
    if (!(await ctx.secrets.has(SESSION_SECRETS.phone))) throw signedOut()
    let answer: DevicesAnswer | null
    try {
      // Names alone: no device's location is read for the list.
      answer = await this.#d.signIns.useSession(ctx, 'phone', (session) =>
        this.#d.helper.devices({ session, deviceId: null }, ctx.signal),
      )
    } catch (err) {
      const kind = helperErrorKind(err)
      ctx.log.warn({ account: 'phone', outcome: kind }, 'presence Apple devices failed')
      if (kind === 'apple-refused') {
        throw new ActionError('reauth_needed', `${REAUTH_STEPS.phone}.`, 409)
      }
      throw new ActionError(
        'find_my_failed',
        `Find My didn't answer (${kind}). Try again in a minute.`,
        503,
      )
    }
    if (answer === null) throw signedOut()
    ctx.log.info(
      { account: 'phone', outcome: 'listed', devices: answer.devices.length },
      'presence Apple devices listed',
    )
    // Ids and names only: the names are outside text (ADR-0059), shown and never followed.
    return {
      devices: answer.devices.slice(0, MAX_APPLE_DEVICES).map(({ id, name }) => ({ id, name })),
    }
  }

  /** `presence.findMy`: the states, settings, ids and times the body's Apple card shows. */
  async view(ctx: PluginContext): Promise<FindMy> {
    const s = await readSettings(ctx)
    let version: VersionAnswer | null = null
    let helper = true
    if (s.paused) {
      // Paused, the helper isn't started even to say what it is (ADR-0084 decision 4): what it
      // said before, else no sign-in until a resume.
      version = this.#d.signIns.knownVersion
    } else {
      try {
        version = await this.#d.signIns.version(ctx.signal)
      } catch (err) {
        helper = helperErrorKind(err) !== 'missing'
      }
    }
    // Not known while the helper can't say: the sign-in asks it again.
    const canSignIn = (account: AppleAccount) =>
      version?.canSignIn[account] ?? (helper && !s.paused)
    const last = await lastPlaceChange(ctx)
    const [fix] = await ctx.db
      .select({ takenAt: fixes.takenAt })
      .from(fixes)
      .where(gte(fixes.takenAt, iso(ctx.now().getTime() - RAW_KEEP_MS)))
    return {
      helper,
      phone: {
        state: await this.#d.signIns.state(ctx, 'phone', s),
        canSignIn: canSignIn('phone'),
        deviceId: s.phoneDeviceId,
        minutes: s.findMyMinutes,
        last:
          last === null
            ? null
            : { kind: last.kind === 'atPlace' ? 'at' : 'left', placeId: last.placeId, at: last.at },
        seenAt: fix?.takenAt ?? null,
        pulledAt: s.phonePulledAt,
        error: this.#errors.phone,
      },
      items: {
        state: await this.#d.signIns.state(ctx, 'items', s),
        canSignIn: canSignIn('items'),
        minutes: s.itemsMinutes,
        keys: (await heldKeys(ctx)).size,
        askedAt: s.itemsAskedAt,
        error: this.#errors.items,
      },
    }
  }
}
