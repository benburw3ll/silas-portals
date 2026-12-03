// Find My's items (#1377, ADR-0084 decision 9), until #1409 removes them. Every minute the job
// `presence.itemsPoll` asks the Find My network for the items' newest reports when their minutes
// (15 at least) have passed, only while on and not paused, the items account is signed in and a
// key is held. Each report goes to `takeItemReport()`. No action signs the items in since the one
// Apple sign-in (ADR-0086 decision 6), so the poll asks nothing unless a session was held before.
//
// One ask at a time. The helper call runs outside the plugin's serial queue (it can take a
// minute, and must not hold up the network check); the reports it brings are taken inside it. A
// refused session reads `reauth` (./sign-in.ts); any other failure puts the portal in `failing`
// by its kind until an ask works, or a pause or a sign-out ends it.
import type { PluginContext } from '@silas/sdk'
import { takeItemReport } from '../items.ts'
import { isPaused, iso, MINUTE_MS, readSettings, saveSettings } from '../store.ts'
import {
  helperErrorKind,
  type FindMyHelper,
  type HelperErrorKind,
  type ItemReportsAnswer,
} from './helper.ts'
import { heldKeys, readKeys, writeKeys } from './item-keys.ts'
import { SESSION_SECRETS, type AppleSignIns } from './sign-in.ts'

export interface FindMyDeps {
  helper: FindMyHelper
  signIns: AppleSignIns
  /** The plugin's one-at-a-time queue for its writes and publishes. */
  serial: <T>(run: () => Promise<T>) => Promise<T>
}

/** Why the items' last ask failed, by its kind alone: never `apple-refused`, which reads reauth. */
export type ItemsError = Exclude<HelperErrorKind, 'apple-refused' | 'gone'>

/** Whether `minutes` have passed since `last` (or it never ran, or the clock went back). */
const due = (last: string | null, minutes: number, now: number) =>
  last === null || Date.parse(last) > now || now - Date.parse(last) >= minutes * MINUTE_MS

export class FindMyAsks {
  readonly #d: FindMyDeps
  /** The kind of the items' last failed ask, until one works. In memory, like the probe's. */
  #error: ItemsError | null = null
  #busy = false

  constructor(deps: FindMyDeps) {
    this.#d = deps
  }

  /** The kind of the items' last failed ask; null once one works. */
  error(): ItemsError | null {
    return this.#error
  }

  /** Forgets a failed ask: on a pause. */
  clear(): void {
    this.#error = null
  }

  /** Notes a failed ask by its kind alone, unless a pause or a sign-out came meanwhile. */
  async #failed(ctx: PluginContext, err: unknown): Promise<void> {
    const kind = helperErrorKind(err)
    ctx.log.warn({ account: 'items', outcome: kind }, 'presence Find My ask failed')
    // A refused session reads reauth instead.
    if (kind === 'apple-refused') return
    if (await isPaused(ctx)) return
    if (!(await ctx.secrets.has(SESSION_SECRETS.items))) return
    // `gone` is the code step's alone: on an ask it is an answer that makes no sense.
    this.#error = kind === 'gone' ? 'bad-answer' : kind
  }

  /** The job: one ask for every keyed item's newest report, when it is due. */
  async pollItems(ctx: PluginContext): Promise<void> {
    if (this.#busy) return
    const s = await readSettings(ctx)
    if (s.paused) return
    if (!(await ctx.secrets.has(SESSION_SECRETS.items))) return
    const keys = await heldKeys(ctx)
    if (keys.size === 0) return
    const now = ctx.now().getTime()
    if (!due(s.itemsAskedAt, s.itemsMinutes, now)) return
    this.#busy = true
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
        await this.#failed(ctx, err)
        return
      }
      if (answer === null) return
      this.#error = null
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
      this.#busy = false
    }
  }
}
