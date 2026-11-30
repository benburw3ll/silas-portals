// The `automations` table (#109): one row per automation, its spec, the owner's param values and
// switch, and its skip counters (#158). Every write is one statement, so a failed one leaves the
// row as it was. The run log (`automation_runs`, #158) holds metadata only: ids, kinds, outcome
// codes and durations, never a payload, an input, an output, alert text or a param's value. A run
// parked at a wait (`automation_waits`, ADR-0068) keeps the same kind of metadata, and its cause.
import {
  AutomationSpec,
  clamp,
  COOLDOWN_SECONDS,
  MAX_AUTOMATION_ITEMS,
  MAX_RUNS_PER_HOUR,
  MAX_WAIT_MINUTES,
  type AutomationSpec as Spec,
} from '@silas/sdk'
import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import {
  automationRuns,
  automations,
  automationWaits,
  type AutomationRunAction,
} from '../db/schema/core.ts'
import { MAX_DEPTH, type Cause, type CauseKind } from '../events/cause.ts'

export type AutomationSource = 'default' | 'owner' | 'proposal'

/** Why a trigger didn't start a run (#158): counters on the row, never run-log rows. */
export const SKIP_REASONS = ['condition', 'cooldown', 'hourly', 'global', 'running'] as const
export type SkipReason = (typeof SKIP_REASONS)[number]
export type Skips = Record<SkipReason, number>

export const noSkips = (): Skips => ({
  condition: 0,
  cooldown: 0,
  hourly: 0,
  global: 0,
  running: 0,
})

/** One stored automation. `spec` is null when the stored one no longer parses. */
export interface AutomationRow {
  n: number
  id: string
  owner: string
  source: AutomationSource
  title: string
  description: string
  spec: Spec | null
  params: Record<string, unknown>
  on: boolean
  gone: boolean
  lastFiredAt: string | null
  createdAt: string
  updatedAt: string
  /** Triggers skipped, by reason, as last written. */
  skips: Skips
  lastSkipAt: string | null
  lastSkipReason: SkipReason | null
  /** The owner's OK as given (ADR-0082): the stamp it covers, or null with none. */
  okStamp: string | null
}

export type TriggerKind = 'event' | 'schedule' | 'at' | 'sun' | 'answer'
export type RunOutcome = 'done' | 'failed' | 'loop' | 'timeout'

/** One run, as the run log keeps it. */
export interface RunRow {
  at: string
  trigger: TriggerKind
  topic: string | null
  causeId: string
  depth: number
  outcome: RunOutcome
  actions: AutomationRunAction[]
}

/** How long runs are kept, and the most kept per automation. */
export const RUN_DAYS = 30
export const MAX_RUNS_KEPT = 500

/**
 * How a wait step ended, as the run log names it (ADR-0068): its minutes came, its event came
 * and the run carried on, its event stopped the run, or the run was ended (a new run replaced
 * it, or the automation was switched off, changed or removed).
 */
export type WaitOutcome = 'time' | 'event' | 'stopped' | 'ended'

/** A run parked at a wait (`automation_waits`): ids, kinds, outcomes and times only. */
export interface WaitRow {
  id: number
  /** The automation's short number. */
  automation: number
  /** The automation row's `updatedAt` when the run parked. */
  automationAt: string
  step: number
  /** Epoch ms. */
  parkedAt: number
  resumeAt: number
  topic: string | null
  startedAt: Date
  trigger: TriggerKind
  triggerTopic: string | null
  cause: Cause
  done: AutomationRunAction[]
}

const TRIGGER_KINDS: readonly TriggerKind[] = ['event', 'schedule', 'at', 'sun', 'answer']
const CAUSE_KINDS: readonly CauseKind[] = [
  'http',
  'command',
  'assistant',
  'mcp',
  'automation',
  'job',
]
const MINUTE_MS = 60_000

const oneOf = <T extends string>(v: unknown, list: readonly T[], or: T): T =>
  list.includes(v as T) ? (v as T) : or

/**
 * A stored wait as the engine reads it, checked again: its minutes back within 1 to
 * MAX_WAIT_MINUTES of when it parked, its depth within MAX_DEPTH, and only well-formed steps, so
 * a row edited by hand can lift no limit. A time it can't read is now: it carries on at once.
 */
function waitFromRaw(r: typeof automationWaits.$inferSelect): WaitRow {
  const at = (s: string) => {
    const ms = Date.parse(s)
    return Number.isNaN(ms) ? 0 : ms
  }
  const parkedAt = at(r.parkedAt)
  const resumeAt = clamp(
    at(r.resumeAt),
    parkedAt + MINUTE_MS,
    parkedAt + MAX_WAIT_MINUTES * MINUTE_MS,
  )
  const chain: unknown = r.chain
  const done: unknown = r.done
  return {
    id: r.id,
    automation: r.automation,
    automationAt: r.automationAt,
    step: Math.max(0, Math.trunc(r.step)),
    parkedAt,
    resumeAt,
    topic: r.topic,
    startedAt: new Date(at(r.startedAt) || parkedAt),
    trigger: oneOf(r.trigger, TRIGGER_KINDS, 'event'),
    triggerTopic: r.triggerTopic,
    cause: {
      origin: r.causeId,
      kind: oneOf(r.causeKind, CAUSE_KINDS, 'job'),
      depth: clamp(Math.trunc(r.depth), 0, MAX_DEPTH),
      chain: Array.isArray(chain) ? chain.filter((s): s is string => typeof s === 'string') : [],
    },
    done: (Array.isArray(done) ? (done as unknown[]) : [])
      .filter(
        (d): d is AutomationRunAction =>
          isRecord(d) &&
          typeof d.name === 'string' &&
          typeof d.outcome === 'string' &&
          typeof d.ms === 'number',
      )
      .slice(0, MAX_AUTOMATION_ITEMS)
      .map((d) => ({ name: d.name, outcome: d.outcome, ms: d.ms })),
  }
}

type Raw = typeof automations.$inferSelect

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A stored number bound to `range` as a whole one; anything else is left for the spec's check. */
const bound = (v: unknown, range: { min: number; max: number }): unknown =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(Math.trunc(v), range.min, range.max) : v

/**
 * A stored spec with its rate limits pulled back into their ranges, so a row edited by hand can
 * neither lift them nor make the spec unreadable. Missing ones take their defaults.
 */
function clamped(raw: unknown): unknown {
  if (!isRecord(raw)) return raw
  const out = { ...raw }
  if ('cooldownSeconds' in raw) out.cooldownSeconds = bound(raw.cooldownSeconds, COOLDOWN_SECONDS)
  if ('maxRunsPerHour' in raw) out.maxRunsPerHour = bound(raw.maxRunsPerHour, MAX_RUNS_PER_HOUR)
  return out
}

const isReason = (v: unknown): v is SkipReason =>
  typeof v === 'string' && (SKIP_REASONS as readonly string[]).includes(v)

function fromRaw(r: Raw): AutomationRow {
  const spec = AutomationSpec.safeParse(clamped(r.spec))
  return {
    n: r.id,
    id: r.key,
    owner: r.owner,
    source: r.source,
    title: r.title,
    description: r.description,
    spec: spec.success ? spec.data : null,
    params: isRecord(r.params) ? r.params : {},
    on: r.on,
    gone: r.gone,
    lastFiredAt: r.lastFiredAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    skips: {
      condition: r.skipsCondition,
      cooldown: r.skipsCooldown,
      hourly: r.skipsHourly,
      global: r.skipsGlobal,
      running: r.skipsRunning,
    },
    lastSkipAt: r.lastSkipAt,
    lastSkipReason: isReason(r.lastSkipReason) ? r.lastSkipReason : null,
    okStamp: r.okStamp,
  }
}

const add = (column: typeof automations.skipsCondition, n: number) => sql<number>`${column} + ${n}`

export class AutomationStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async list(): Promise<AutomationRow[]> {
    const rows = await this.#db.orm.select().from(automations).orderBy(asc(automations.id))
    return rows.map(fromRaw)
  }

  async get(id: string): Promise<AutomationRow | undefined> {
    const [row] = await this.#db.orm.select().from(automations).where(eq(automations.key, id))
    return row === undefined ? undefined : fromRaw(row)
  }

  async insert(row: {
    id: string
    owner: string
    source: AutomationSource
    title: string
    description: string
    spec: Spec
    params: Record<string, unknown>
    on: boolean
    at: Date
  }): Promise<void> {
    const at = row.at.toISOString()
    await this.#db.orm.insert(automations).values({
      key: row.id,
      owner: row.owner,
      source: row.source,
      title: row.title,
      description: row.description,
      spec: row.spec,
      params: row.params,
      on: row.on,
      createdAt: at,
      updatedAt: at,
    })
  }

  /** Changes some fields of one row, in one statement. */
  async update(
    id: string,
    fields: Partial<{
      title: string
      description: string
      spec: Spec
      params: Record<string, unknown>
      on: boolean
      gone: boolean
    }>,
    at: Date,
  ): Promise<void> {
    await this.#db.orm
      .update(automations)
      .set({ ...fields, updatedAt: at.toISOString() })
      .where(eq(automations.key, id))
  }

  /**
   * Writes or clears the owner's OK (ADR-0082), in one statement: only the engine's giveOk() and
   * takeOk() call it. `update()` never touches it, so no other write gives or carries it.
   */
  async setOk(id: string, stamp: string | null): Promise<boolean> {
    const done = await this.#db.orm
      .update(automations)
      .set({ okStamp: stamp })
      .where(eq(automations.key, id))
      .returning({ id: automations.id })
    return done.length > 0
  }

  /**
   * Switches one off in one statement, only if it is on: answers whether this call did it, so
   * two loop stops at once raise one alert.
   */
  async switchOff(id: string, at: Date): Promise<boolean> {
    const done = await this.#db.orm
      .update(automations)
      .set({ on: false, updatedAt: at.toISOString() })
      .where(and(eq(automations.key, id), eq(automations.on, true)))
      .returning({ id: automations.id })
    return done.length > 0
  }

  async fired(id: string, at: Date): Promise<void> {
    await this.#db.orm
      .update(automations)
      .set({ lastFiredAt: at.toISOString() })
      .where(eq(automations.key, id))
  }

  /** Adds skips to the row's counters, with the last one's time and reason, in one statement. */
  async skipped(id: string, more: Skips, last: { at: Date; reason: SkipReason }): Promise<void> {
    await this.#db.orm
      .update(automations)
      .set({
        skipsCondition: add(automations.skipsCondition, more.condition),
        skipsCooldown: add(automations.skipsCooldown, more.cooldown),
        skipsHourly: add(automations.skipsHourly, more.hourly),
        skipsGlobal: add(automations.skipsGlobal, more.global),
        skipsRunning: add(automations.skipsRunning, more.running),
        lastSkipAt: last.at.toISOString(),
        lastSkipReason: last.reason,
      })
      .where(eq(automations.key, id))
  }

  async remove(id: string): Promise<boolean> {
    const gone = await this.#db.orm
      .delete(automations)
      .where(eq(automations.key, id))
      .returning({ n: automations.id })
    return gone.length > 0
  }

  /** Deletes one automation's runs (its number is never reused: AUTOINCREMENT). */
  async removeRuns(n: number): Promise<void> {
    await this.#db.orm.delete(automationRuns).where(eq(automationRuns.automation, n))
  }

  /** One run-log row. */
  async logRun(n: number, run: RunRow): Promise<void> {
    await this.#db.orm.insert(automationRuns).values({ automation: n, ...run })
  }

  /** The newest runs of one automation first, at most `limit` (1 to MAX_RUNS_KEPT). */
  async runs(n: number, limit: number): Promise<RunRow[]> {
    const rows = await this.#db.orm
      .select({
        at: automationRuns.at,
        trigger: automationRuns.trigger,
        topic: automationRuns.topic,
        causeId: automationRuns.causeId,
        depth: automationRuns.depth,
        outcome: automationRuns.outcome,
        actions: automationRuns.actions,
      })
      .from(automationRuns)
      .where(eq(automationRuns.automation, n))
      .orderBy(desc(automationRuns.id))
      .limit(Math.min(Math.max(1, Math.trunc(limit)), MAX_RUNS_KEPT))
    return rows as RunRow[]
  }

  /**
   * When one automation's runs since `since` started (epoch ms), oldest first: its loop stops,
   * or the runs that weren't one.
   */
  async runTimes(n: number, since: Date, kind: 'loop' | 'ran'): Promise<number[]> {
    const rows = await this.#db.orm
      .select({ at: automationRuns.at, outcome: automationRuns.outcome })
      .from(automationRuns)
      .where(and(eq(automationRuns.automation, n), gte(automationRuns.at, since.toISOString())))
      .orderBy(asc(automationRuns.id))
    return rows
      .filter((r) => (kind === 'loop') === (r.outcome === 'loop'))
      .map((r) => Date.parse(r.at))
  }

  /**
   * Parks a run at a wait (ADR-0068): one row, at most one per automation, so a row of a run that
   * has ended and is still being dropped goes first. Answers its id.
   */
  async park(w: Omit<WaitRow, 'id'>): Promise<number> {
    await this.#db.orm.delete(automationWaits).where(eq(automationWaits.automation, w.automation))
    const [row] = await this.#db.orm
      .insert(automationWaits)
      .values({
        automation: w.automation,
        automationAt: w.automationAt,
        step: w.step,
        parkedAt: new Date(w.parkedAt).toISOString(),
        resumeAt: new Date(w.resumeAt).toISOString(),
        topic: w.topic,
        startedAt: w.startedAt.toISOString(),
        trigger: w.trigger,
        triggerTopic: w.triggerTopic,
        causeId: w.cause.origin,
        causeKind: w.cause.kind,
        depth: w.cause.depth,
        chain: [...w.cause.chain],
        done: w.done,
      })
      .returning({ id: automationWaits.id })
    if (row === undefined) throw new Error('no row')
    return row.id
  }

  /** Every parked run, checked again (waitFromRaw). */
  async waits(): Promise<WaitRow[]> {
    const rows = await this.#db.orm.select().from(automationWaits).orderBy(asc(automationWaits.id))
    return rows.map(waitFromRaw)
  }

  /** A parked run carries on or ends: its row goes. */
  async unpark(id: number): Promise<void> {
    await this.#db.orm.delete(automationWaits).where(eq(automationWaits.id, id))
  }

  /** A parked run put off to the next tick: it waits for no event any more. */
  async putOff(id: number, resumeAt: number): Promise<void> {
    await this.#db.orm
      .update(automationWaits)
      .set({ resumeAt: new Date(resumeAt).toISOString(), topic: null })
      .where(eq(automationWaits.id, id))
  }

  /** Drops runs older than RUN_DAYS, then all but each automation's newest MAX_RUNS_KEPT. */
  async trimRuns(now: Date): Promise<number> {
    const before = new Date(now.getTime() - RUN_DAYS * 86_400_000).toISOString()
    const old = await this.#db.orm
      .delete(automationRuns)
      .where(lt(automationRuns.at, before))
      .returning({ id: automationRuns.id })
    const over = this.#db.orm.all<{ id: number }>(
      sql`DELETE FROM automation_runs WHERE id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY automation ORDER BY id DESC) AS k FROM automation_runs) WHERE k > ${MAX_RUNS_KEPT}) RETURNING id`,
    )
    return old.length + over.length
  }
}
