// ctx.timeline in memory, for fakeContext() (#105, ADR-0086): the same semantics and refusals as
// core's (apps/core/src/timeline/timeline.ts), from the same checks (../timeline.ts), over the
// portal's own `knows.data` from the manifest the test passes. `FakeTimeline` is what a test reads
// back: every row the portal holds now, as core would hold it.
import type { DataEntry } from '../data-catalog.ts'
import {
  checkTimelineAt,
  checkTimelineDay,
  checkTimelineRange,
  checkTimelineSubject,
  collectTimelineDay,
  inTimelineRange,
  timelineEntry,
  timelineEventRow,
  timelineMetricRow,
  type PluginTimeline,
  type TimelineCount,
  type TimelineEventQuery,
  type TimelineEventRow,
  type TimelineMetricQuery,
  type TimelineMetricRow,
  type TimelineRange,
} from '../timeline.ts'

/** The rows a portal's ctx.timeline holds now, sorted; each read is a fresh copy. */
export interface FakeTimeline {
  /** Every metric row: by day, then metric, then subject. */
  readonly metrics: TimelineMetricRow[]
  /** Every event row: by time, then in the order written. */
  readonly events: TimelineEventRow[]
}

interface Store {
  metrics: TimelineMetricRow[]
  events: TimelineEventRow[]
}

/** Each FakeTimeline's rows, so a second fakeContext can share them. */
const stores = new WeakMap<FakeTimeline, Store>()

const byMetric = (a: TimelineMetricRow, b: TimelineMetricRow) =>
  a.day.localeCompare(b.day) ||
  a.metric.localeCompare(b.metric) ||
  a.subject.localeCompare(b.subject)

const byTime = (a: TimelineEventRow, b: TimelineEventRow) => a.at.localeCompare(b.at)

/** Removes the rows `gone` picks from `list`; answers how many went. */
function drop<T>(list: T[], gone: (row: T) => boolean): number {
  const kept = list.filter((r) => !gone(r))
  const count = list.length - kept.length
  list.splice(0, list.length, ...kept)
  return count
}

/** A store of its own, or `shared`'s. */
function storeOf(shared: FakeTimeline | undefined): { store: Store; rows: FakeTimeline } {
  const found = shared === undefined ? undefined : stores.get(shared)
  if (shared !== undefined && found !== undefined) return { store: found, rows: shared }
  const store: Store = { metrics: [], events: [] }
  const rows: FakeTimeline = {
    get metrics() {
      return store.metrics.map((r) => ({ ...r })).sort(byMetric)
    },
    get events() {
      return store.events.map((r) => ({ ...r })).sort(byTime)
    },
  }
  stores.set(rows, store)
  return { store, rows }
}

export function fakeTimeline(opts: {
  /** The portal's id, from the manifest the test passed; null when it passed none. */
  id: string | null
  entries: readonly DataEntry[]
  dayOf: (at: Date) => string
  now: () => Date
  /** Another fake's rows, to share; a new store when not given. */
  shared?: FakeTimeline
}): { timeline: PluginTimeline; rows: FakeTimeline } {
  const { store, rows } = storeOf(opts.shared)
  const { id, entries } = opts
  if (id === null) {
    const none = () =>
      Promise.reject(
        new Error(
          "fakeContext: ctx.timeline needs the portal's manifest; pass { manifest } so it reads the master's knows.data",
        ),
      )
    return {
      timeline: { rewriteDay: none, metric: none, event: none, read: none, clear: none },
      rows,
    }
  }
  const range = (from: unknown, to: unknown): TimelineRange => ({
    from: checkTimelineDay(id, from, 'range start'),
    to: checkTimelineDay(id, to, 'range end'),
  })
  const subjectOf = (subject: unknown) =>
    subject === undefined ? undefined : checkTimelineSubject(id, subject)
  const readMetrics = (q: TimelineMetricQuery): TimelineMetricRow[] => {
    timelineEntry(id, entries, 'metric', q.metric)
    const days = range(q.from, q.to)
    const subject = subjectOf(q.subject)
    return rows.metrics.filter(
      (r) =>
        r.metric === q.metric &&
        inTimelineRange(r.day, days) &&
        (subject === undefined || r.subject === subject),
    )
  }
  const readEvents = (q: TimelineEventQuery): TimelineEventRow[] => {
    timelineEntry(id, entries, 'event', q.kind)
    const days = range(q.from, q.to)
    const subject = subjectOf(q.subject)
    return rows.events.filter(
      (r) =>
        r.kind === q.kind &&
        inTimelineRange(r.day, days) &&
        (subject === undefined || r.subject === subject),
    )
  }
  // Every method answers a promise, and a refusal rejects it, as core's do.
  const later = <T>(run: () => T) =>
    new Promise<T>((resolve) => {
      resolve(run())
    })
  const timeline: PluginTimeline = {
    rewriteDay: async (day, write) => {
      const next = await collectTimelineDay(id, entries, day, write)
      drop(store.metrics, (r) => r.day === day)
      drop(store.events, (r) => r.day === day)
      store.metrics.push(...next.metrics)
      store.events.push(...next.events)
      return { metrics: next.metrics.length, events: next.events.length }
    },
    metric: (name, day, value, more) =>
      later(() => {
        const row = timelineMetricRow(id, entries, name, day, value, more?.subject)
        drop(store.metrics, (r) => r.metric === name && r.subject === row.subject && r.day === day)
        store.metrics.push(row)
      }),
    event: (kind, more = {}) =>
      later(() => {
        const at = checkTimelineAt(id, more.at ?? opts.now())
        store.events.push(timelineEventRow(id, entries, kind, at, opts.dayOf(new Date(at)), more))
      }),
    read: ((q: TimelineMetricQuery | TimelineEventQuery) =>
      later(() => ('metric' in q ? readMetrics(q) : readEvents(q)))) as PluginTimeline['read'],
    clear: (days: TimelineRange = {}) =>
      later((): TimelineCount => {
        checkTimelineRange(id, days)
        return {
          metrics: drop(store.metrics, (r) => inTimelineRange(r.day, days)),
          events: drop(store.events, (r) => inTimelineRange(r.day, days)),
        }
      }),
  }
  return { timeline, rows }
}
