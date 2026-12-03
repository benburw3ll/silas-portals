// The timeline's backfill (#105, ADR-0086): a running portal's `timeline.backfill` hook, which
// rewrites its timeline rows from its own tables. Core runs it once per home for each portal that
// has one, in the background after it starts (`pending`), and records that in `settings` (owner
// `core`, key `timeline.backfilled.<id>`). A portal switched on for the first time runs at the
// start that switch brings, since it has no record yet. A failure is logged with the error's name
// and tried again at the next start. `cli timeline backfill <id>` runs it again (`run`).
import {
  ActionError,
  checkTimelineRange,
  type PluginAi,
  type PluginContext,
  type PluginDef,
  type TimelineCount,
  type TimelineRange,
} from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import { abortable } from '../abort.ts'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import { freshCause } from '../events/cause.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { Timeline } from './timeline.ts'

/** How long one portal's backfill may take before core stops waiting for it. */
export const BACKFILL_TIMEOUT_MS = 10 * 60_000

/** The `settings` row that says a portal's backfill ran in this home. */
export const backfilledRow = (id: string) =>
  ({ owner: 'core', key: `timeline.backfilled.${id}` }) as const

/** ctx.ai in a backfill: none. A backfill is deterministic, from the portal's own tables. */
const noAi = (ai: PluginAi): PluginAi => {
  const refuse = () =>
    Promise.reject(new ActionError('no_ai', 'A timeline backfill runs without AI (ADR-0086).', 409))
  return {
    ask: refuse,
    askJson: refuse,
    usage: () => ai.usage(),
    estimateUsd: (estimate) => ai.estimateUsd(estimate),
  }
}

export interface BackfillDeps {
  db: Db
  /** The running portals, and their contexts for the hook. */
  host: Pick<PluginHost, 'context'> & {
    readonly registry: { readonly plugins: readonly PluginDef[] }
  }
  timeline: Pick<Timeline, 'held'>
  log: Logger
  now?: () => Date
}

export class TimelineBackfill {
  readonly #db: Db
  readonly #host: BackfillDeps['host']
  readonly #timeline: BackfillDeps['timeline']
  readonly #log: Logger
  readonly #now: () => Date

  constructor(deps: BackfillDeps) {
    this.#db = deps.db
    this.#host = deps.host
    this.#timeline = deps.timeline
    this.#log = deps.log.child({ component: 'timeline' })
    this.#now = deps.now ?? (() => new Date())
  }

  /** Whether portal `id`'s backfill has run in this home. */
  async done(id: string): Promise<boolean> {
    const row = backfilledRow(id)
    const [found] = await this.#db.orm
      .select({ key: settings.key })
      .from(settings)
      .where(and(eq(settings.owner, row.owner), eq(settings.key, row.key)))
    return found !== undefined
  }

  /**
   * Each running portal's backfill that hasn't run in this home, one after another, in plugin
   * order. Answers the ids that ran; never rejects: a failure is logged and left for the next
   * start, and `signal` (core stopping) ends the run between portals and the writes inside one.
   */
  async pending(signal: AbortSignal): Promise<string[]> {
    const ran: string[] = []
    for (const def of this.#host.registry.plugins) {
      if (def.timeline === null) continue
      const id = def.manifest.id
      try {
        signal.throwIfAborted()
        if (await this.done(id)) continue
        await this.run(id, {}, signal)
        ran.push(id)
      } catch (err) {
        if (signal.aborted) break
        // The error's name only: a message could carry what the portal read.
        this.#log.warn(
          { portal: id, err: err instanceof Error ? err.name : 'unknown' },
          'timeline backfill failed; it runs again at the next start',
        )
      }
    }
    return ran
  }

  /**
   * Portal `id`'s backfill over `range` (every day it has with no ends), recorded once it ends,
   * within BACKFILL_TIMEOUT_MS. Answers the rows the portal then holds in the range. Throws for a
   * portal that isn't running or has no hook, and when the hook fails or runs out of time.
   */
  async run(id: string, range: TimelineRange, signal: AbortSignal): Promise<TimelineCount> {
    const def = this.#host.registry.plugins.find((p) => p.manifest.id === id)
    if (def === undefined) throw new Error(`No running portal "${id}".`)
    if (def.timeline === null) {
      throw new Error(`The ${def.manifest.name} portal writes nothing to the timeline.`)
    }
    checkTimelineRange(id, range)
    const limit = AbortSignal.any([signal, AbortSignal.timeout(BACKFILL_TIMEOUT_MS)])
    const t0 = performance.now()
    // As a job's: no one's ask, nothing handed over, and no AI.
    const base = this.#host.context(
      id,
      limit,
      undefined,
      freshCause('job'),
      `${id}.timelineBackfill`,
      'none',
    )
    const ctx: PluginContext = { ...base, ai: noAi(base.ai) }
    await abortable(def.timeline.backfill(ctx, range), limit)
    const held = await this.#timeline.held(id, range)
    const row = backfilledRow(id)
    const value = { at: this.#now().toISOString() }
    await this.#db.orm
      .insert(settings)
      .values({ ...row, value, updatedAt: value.at })
      .onConflictDoUpdate({
        target: [settings.owner, settings.key],
        set: { value, updatedAt: value.at },
      })
    this.#log.info(
      { portal: id, ...held, ms: Math.round(performance.now() - t0) },
      'timeline backfilled',
    )
    return held
  }
}
