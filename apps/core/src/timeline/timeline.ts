// The shared timeline (#105, ADR-0086): core's two tables behind every portal's ctx.timeline, and
// core's own reads across portals. A portal reaches only its own rows (`forPlugin`, which the
// host builds into each context, with the id the context's, never the caller's to choose).
// `series`, `events`, `eventCounts`, `subjects` and `kinds` read every running portal's rows and
// are core's alone: the query tools (#107), the daily summary (#108) and the rest of O6 read
// through them. Every write is checked against the portal's catalog entries with @silas/sdk's
// timeline checks, the ones fakeContext() runs too. Logs carry the portal, the kinds and counts,
// never a value.
import {
  checkTimelineAt,
  checkTimelineDay,
  checkTimelineRange,
  checkTimelineSubject,
  collectTimelineDay,
  isTimelineDay,
  TIMELINE_EVENT_KEEP_DAYS,
  timelineEntry,
  timelineEventRow,
  timelineKinds,
  timelineMetricRow,
  uuidv7,
  type DataClass,
  type DataEntry,
  type DataUnit,
  type PluginManifest,
  type PluginTimeline,
  type TimelineCount,
  type TimelineDay,
  type TimelineEventQuery,
  type TimelineEventRow,
  type TimelineMetricQuery,
  type TimelineMetricRow,
  type TimelineRange,
} from '@silas/sdk'
import { and, asc, count, countDistinct, eq, gte, lt, lte, max, min, type SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { timelineEvents, timelineMetrics } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'

/** What the timeline reads of a running portal: its id and master. A PluginDef is one. */
export interface TimelinePortal {
  readonly manifest: Pick<PluginManifest, 'id' | 'master'>
}

/** One day of a metric's series. */
export interface TimelinePoint {
  day: string
  value: number
}

/** One event, as core's reads answer it. */
export interface TimelineEvent {
  id: string
  subject: string
  at: string
  day: string
  value: number | null
  unit: DataUnit | null
}

/** One declared metric or event kind of a running portal, with what the timeline holds of it. */
export interface TimelineKind {
  portal: string
  /** The catalog entry's name, `<portal>.<name>`. */
  entry: string
  /** The short name its rows carry. */
  name: string
  type: 'metric' | 'event'
  unit: DataUnit
  class: DataClass
  about: string
  /** Rows held, and on how many owner days, from the first to the last; null when none. */
  rows: number
  days: number
  first: string | null
  last: string | null
}

/** How a portal's ctx.timeline is made: its entries, its owner's day and clock, its signal. */
export interface TimelineFor {
  entries: readonly DataEntry[]
  /** The owner's day of a time (ctx.dayOf). */
  dayOf: (at: Date) => string
  now: () => Date
  /** The context's signal: once it aborts, the portal writes nothing more. */
  signal?: AbortSignal
}

/** The most rows one INSERT carries, well inside SQLite's limit on bound values. */
const INSERT_ROWS = 200

function chunks<T>(rows: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < rows.length; i += INSERT_ROWS) out.push(rows.slice(i, i + INSERT_ROWS))
  return out
}

/** Throws unless `day` is a calendar day: core's reads take only real ones. */
function dayOrThrow(day: unknown, what: string): string {
  if (!isTimelineDay(day)) throw new Error(`The timeline's ${what} must be a day, YYYY-MM-DD.`)
  return day
}

export class Timeline {
  readonly #db: Db
  readonly #log: Logger
  readonly #plugins: () => readonly TimelinePortal[]
  readonly #now: () => Date

  constructor(deps: {
    db: Db
    log: Logger
    /** The running portals, for `kinds()`. */
    plugins: () => readonly TimelinePortal[]
    /** When a row was written (`updated_at`), and the prune's clock. */
    now?: () => Date
  }) {
    this.#db = deps.db
    this.#log = deps.log.child({ component: 'timeline' })
    this.#plugins = deps.plugins
    this.#now = deps.now ?? (() => new Date())
  }

  /** ctx.timeline for portal `id`: its own rows only, each write checked against `entries`. */
  forPlugin(id: string, opts: TimelineFor): PluginTimeline {
    const { entries, signal } = opts
    const log = this.#log
    const live = () => {
      signal?.throwIfAborted()
    }
    const readMetrics = async (q: TimelineMetricQuery): Promise<TimelineMetricRow[]> => {
      timelineEntry(id, entries, 'metric', q.metric)
      const from = checkTimelineDay(id, q.from, 'range start')
      const to = checkTimelineDay(id, q.to, 'range end')
      const subject = q.subject === undefined ? undefined : checkTimelineSubject(id, q.subject)
      const m = timelineMetrics
      return await this.#db.orm
        .select({ metric: m.metric, subject: m.subject, day: m.day, value: m.value, unit: m.unit })
        .from(m)
        .where(
          and(
            eq(m.portal, id),
            eq(m.metric, q.metric),
            gte(m.day, from),
            lte(m.day, to),
            subject === undefined ? undefined : eq(m.subject, subject),
          ),
        )
        .orderBy(asc(m.day), asc(m.subject))
    }
    const readEvents = async (q: TimelineEventQuery): Promise<TimelineEventRow[]> => {
      timelineEntry(id, entries, 'event', q.kind)
      const from = checkTimelineDay(id, q.from, 'range start')
      const to = checkTimelineDay(id, q.to, 'range end')
      const subject = q.subject === undefined ? undefined : checkTimelineSubject(id, q.subject)
      const e = timelineEvents
      return await this.#db.orm
        .select({
          kind: e.kind,
          subject: e.subject,
          at: e.at,
          day: e.day,
          value: e.value,
          unit: e.unit,
        })
        .from(e)
        .where(
          and(
            eq(e.portal, id),
            eq(e.kind, q.kind),
            gte(e.day, from),
            lte(e.day, to),
            subject === undefined ? undefined : eq(e.subject, subject),
          ),
        )
        .orderBy(asc(e.at), asc(e.id))
    }
    return {
      rewriteDay: async (day, write) => {
        live()
        const rows = await collectTimelineDay(id, entries, day, write)
        live()
        this.#replaceDay(id, day, rows)
        const written = { metrics: rows.metrics.length, events: rows.events.length }
        log.debug({ portal: id, kinds: timelineKinds(rows), ...written }, 'timeline day rewritten')
        return written
      },
      metric: async (name, day, value, more) => {
        live()
        const row = timelineMetricRow(id, entries, name, day, value, more?.subject)
        const updatedAt = this.#now().toISOString()
        const m = timelineMetrics
        await this.#db.orm
          .insert(m)
          .values({ portal: id, ...row, updatedAt })
          .onConflictDoUpdate({
            target: [m.portal, m.metric, m.subject, m.day],
            set: { value: row.value, unit: row.unit, updatedAt },
          })
        log.debug({ portal: id, kinds: [name], metrics: 1 }, 'timeline metric set')
      },
      event: async (kind, more = {}) => {
        live()
        const at = checkTimelineAt(id, more.at ?? opts.now())
        const row = timelineEventRow(id, entries, kind, at, opts.dayOf(new Date(at)), more)
        // Its id from its time, not the write's, so it sorts by when it happened (ADR-0020 rule 4).
        await this.#db.orm.insert(timelineEvents).values({
          id: uuidv7(new Date(at)),
          portal: id,
          ...row,
          updatedAt: this.#now().toISOString(),
        })
        log.debug({ portal: id, kinds: [kind], events: 1 }, 'timeline event added')
      },
      read: (async (q: TimelineMetricQuery | TimelineEventQuery) =>
        'metric' in q ? await readMetrics(q) : await readEvents(q)) as PluginTimeline['read'],
      // Synchronous inside (one SQLite transaction); a refusal still comes back as a rejection.
      clear: (range = {}) => {
        try {
          live()
          checkTimelineRange(id, range)
          const gone = this.#clear(id, range)
          log.info({ portal: id, ...gone }, 'timeline rows cleared')
          return Promise.resolve(gone)
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(String(err)))
        }
      },
    }
  }

  /** Replaces everything portal `id` holds for `day` with `rows`, in one transaction. */
  #replaceDay(id: string, day: string, rows: TimelineDay): void {
    const updatedAt = this.#now().toISOString()
    const m = timelineMetrics
    const e = timelineEvents
    this.#db.orm.transaction(
      (tx) => {
        tx.delete(m)
          .where(and(eq(m.portal, id), eq(m.day, day)))
          .run()
        tx.delete(e)
          .where(and(eq(e.portal, id), eq(e.day, day)))
          .run()
        for (const part of chunks(rows.metrics)) {
          tx.insert(m)
            .values(part.map((r) => ({ portal: id, ...r, updatedAt })))
            .run()
        }
        for (const part of chunks(rows.events)) {
          tx.insert(e)
            .values(part.map((r) => ({ id: uuidv7(new Date(r.at)), portal: id, ...r, updatedAt })))
            .run()
        }
      },
      { behavior: 'immediate' },
    )
  }

  /** Deletes portal `id`'s rows in `range` (all of them with no ends), in one transaction. */
  #clear(id: string, range: TimelineRange): TimelineCount {
    const m = timelineMetrics
    const e = timelineEvents
    return this.#db.orm.transaction(
      (tx) => ({
        metrics: tx
          .delete(m)
          .where(and(eq(m.portal, id), ...this.#days(m.day, range)))
          .returning({ day: m.day })
          .all().length,
        events: tx
          .delete(e)
          .where(and(eq(e.portal, id), ...this.#days(e.day, range)))
          .returning({ id: e.id })
          .all().length,
      }),
      { behavior: 'immediate' },
    )
  }

  /** The conditions that keep a day column inside `range`. */
  #days(column: typeof timelineMetrics.day | typeof timelineEvents.day, range: TimelineRange) {
    const conditions: SQL[] = []
    if (range.from !== undefined) conditions.push(gte(column, range.from))
    if (range.to !== undefined) conditions.push(lte(column, range.to))
    return conditions
  }

  /**
   * A metric's daily series for one portal, oldest day first: `subject` '' (the portal's own)
   * unless one is given. Core's own read, across portals: never a portal's.
   */
  async series(q: {
    portal: string
    metric: string
    subject?: string
    from: string
    to: string
  }): Promise<TimelinePoint[]> {
    const m = timelineMetrics
    return await this.#db.orm
      .select({ day: m.day, value: m.value })
      .from(m)
      .where(
        and(
          eq(m.portal, q.portal),
          eq(m.metric, q.metric),
          eq(m.subject, q.subject ?? ''),
          gte(m.day, dayOrThrow(q.from, 'start')),
          lte(m.day, dayOrThrow(q.to, 'end')),
        ),
      )
      .orderBy(asc(m.day))
  }

  /**
   * One portal's events of a kind, oldest first: every subject unless one is given, at most
   * `limit` when given. Core's own read, across portals: never a portal's.
   */
  async events(q: {
    portal: string
    kind: string
    subject?: string
    from: string
    to: string
    limit?: number
  }): Promise<TimelineEvent[]> {
    const e = timelineEvents
    const query = this.#db.orm
      .select({ id: e.id, subject: e.subject, at: e.at, day: e.day, value: e.value, unit: e.unit })
      .from(e)
      .where(
        and(
          eq(e.portal, q.portal),
          eq(e.kind, q.kind),
          gte(e.day, dayOrThrow(q.from, 'start')),
          lte(e.day, dayOrThrow(q.to, 'end')),
          q.subject === undefined ? undefined : eq(e.subject, q.subject),
        ),
      )
      .orderBy(asc(e.at), asc(e.id))
    return q.limit === undefined ? await query : await query.limit(q.limit)
  }

  /**
   * How many of one portal's events of a kind fall on each owner day from `from` to `to`, oldest
   * day first, a day with none left out: every subject unless one is given. Counts only, for the
   * query tools (#107), which read an event kind as its count per day. Core's own read.
   */
  async eventCounts(q: {
    portal: string
    kind: string
    subject?: string
    from: string
    to: string
  }): Promise<TimelinePoint[]> {
    const e = timelineEvents
    return await this.#db.orm
      .select({ day: e.day, value: count() })
      .from(e)
      .where(
        and(
          eq(e.portal, q.portal),
          eq(e.kind, q.kind),
          gte(e.day, dayOrThrow(q.from, 'start')),
          lte(e.day, dayOrThrow(q.to, 'end')),
          q.subject === undefined ? undefined : eq(e.subject, q.subject),
        ),
      )
      .groupBy(e.day)
      .orderBy(asc(e.day))
  }

  /**
   * The subjects one portal's metric or event kind has rows for from `from` to `to`, each once in
   * order (`''` is the portal's own), at most `limit`. Ids only: core's query tools (#107) ask
   * which subject a question means. Core's own read, across portals: never a portal's.
   */
  async subjects(q: {
    portal: string
    type: 'metric' | 'event'
    name: string
    from: string
    to: string
    limit?: number
  }): Promise<string[]> {
    const from = dayOrThrow(q.from, 'start')
    const to = dayOrThrow(q.to, 'end')
    const limit = q.limit ?? 50
    if (q.type === 'metric') {
      const m = timelineMetrics
      const rows = await this.#db.orm
        .selectDistinct({ subject: m.subject })
        .from(m)
        .where(and(eq(m.portal, q.portal), eq(m.metric, q.name), gte(m.day, from), lte(m.day, to)))
        .orderBy(asc(m.subject))
        .limit(limit)
      return rows.map((r) => r.subject)
    }
    const e = timelineEvents
    const rows = await this.#db.orm
      .selectDistinct({ subject: e.subject })
      .from(e)
      .where(and(eq(e.portal, q.portal), eq(e.kind, q.name), gte(e.day, from), lte(e.day, to)))
      .orderBy(asc(e.subject))
      .limit(limit)
    return rows.map((r) => r.subject)
  }

  /**
   * Every metric and event kind the running portals declare, in plugin and entry order, each with
   * its unit, class and `about`, and the rows the timeline holds of it: how many, on how many
   * owner days, the first and the last. A kind with no rows yet is listed with none.
   */
  async kinds(): Promise<TimelineKind[]> {
    const m = timelineMetrics
    const e = timelineEvents
    const [metrics, events] = await Promise.all([
      this.#db.orm
        .select({
          portal: m.portal,
          name: m.metric,
          rows: count(),
          days: countDistinct(m.day),
          first: min(m.day),
          last: max(m.day),
        })
        .from(m)
        .groupBy(m.portal, m.metric),
      this.#db.orm
        .select({
          portal: e.portal,
          name: e.kind,
          rows: count(),
          days: countDistinct(e.day),
          first: min(e.day),
          last: max(e.day),
        })
        .from(e)
        .groupBy(e.portal, e.kind),
    ])
    const held = new Map([
      ...metrics.map((s) => [`metric\u0000${s.portal}\u0000${s.name}`, s] as const),
      ...events.map((s) => [`event\u0000${s.portal}\u0000${s.name}`, s] as const),
    ])
    return this.#plugins().flatMap(({ manifest }) =>
      (manifest.master?.knows?.data ?? []).flatMap((entry): TimelineKind[] => {
        if (entry.kind === 'table' || entry.unit === undefined) return []
        const name = entry.name.slice(manifest.id.length + 1)
        const s = held.get(`${entry.kind}\u0000${manifest.id}\u0000${name}`)
        return [
          {
            portal: manifest.id,
            entry: entry.name,
            name,
            type: entry.kind,
            unit: entry.unit,
            class: entry.class,
            about: entry.about,
            rows: s?.rows ?? 0,
            days: s?.days ?? 0,
            first: s?.first ?? null,
            last: s?.last ?? null,
          },
        ]
      }),
    )
  }

  /** How many metric and event rows portal `id` holds in `range` (all of them with no ends). */
  async held(id: string, range: TimelineRange = {}): Promise<TimelineCount> {
    const m = timelineMetrics
    const e = timelineEvents
    const [[metrics], [events]] = await Promise.all([
      this.#db.orm
        .select({ n: count() })
        .from(m)
        .where(and(eq(m.portal, id), ...this.#days(m.day, range))),
      this.#db.orm
        .select({ n: count() })
        .from(e)
        .where(and(eq(e.portal, id), ...this.#days(e.day, range))),
    ])
    return { metrics: metrics?.n ?? 0, events: events?.n ?? 0 }
  }

  /**
   * `core.auditTrim`: drops events that happened more than TIMELINE_EVENT_KEEP_DAYS before `now`.
   * Metrics stay. Answers how many went.
   */
  async trim(now = this.#now()): Promise<number> {
    const before = new Date(now.getTime() - TIMELINE_EVENT_KEEP_DAYS * 86_400_000).toISOString()
    const gone = await this.#db.orm
      .delete(timelineEvents)
      .where(lt(timelineEvents.at, before))
      .returning({ id: timelineEvents.id })
    return gone.length
  }
}
