// The shared timeline (#105, ADR-0086): every portal's numbers per owner day (metrics) and its
// moments (events) in one shape, so Silas and core's query tools compare portals without reading
// their tables. It is a copy, never the source of truth: a portal derives one owner day's rows
// from its own tables and rewrites that day whole (`ctx.timeline.rewriteDay`) in the action or
// job that changed them, and its `timeline.backfill` hook runs the same function over every day
// it has, so a correction, an undo and a re-run all leave the same rows.
//
// A row holds numbers, ids and kinds only: never text, a name or media. Each metric and event
// kind is declared first in the master's `knows.data` (`kind: 'metric'` or `'event'`, named
// `<id>.<name>`), and its unit is the entry's: a portal converts to that standard unit before it
// writes. The checks here are core's and fakeContext()'s alike. Data only: no Node.
import type { PluginContext } from './context.ts'
import type { DataEntry, DataUnit } from './data-catalog.ts'

/** A subject: `''` for the portal as a whole, or an id (a habit's, a camera's), never a name. */
export const TIMELINE_SUBJECT = /^[A-Za-z0-9_-]{1,64}$/

/** A metric's or an event kind's short name: what follows "<id>." in its catalog entry. */
export const TIMELINE_NAME = /^[a-z][a-zA-Z0-9_]*$/

/** Events older than this many days are pruned (`core.auditTrim`); metrics are kept. */
export const TIMELINE_EVENT_KEEP_DAYS = 400

/** One metric's value on one owner day, as the timeline holds it. */
export interface TimelineMetricRow {
  /** The short name (`weight`); its catalog entry is `<id>.weight`. */
  metric: string
  subject: string
  /** The owner's day, YYYY-MM-DD. */
  day: string
  value: number
  /** The catalog entry's unit. */
  unit: DataUnit
}

/** One moment, as the timeline holds it. */
export interface TimelineEventRow {
  /** The short name (`logged`); its catalog entry is `<id>.logged`. */
  kind: string
  subject: string
  /** When it happened: UTC, ISO 8601 with milliseconds. */
  at: string
  /** The owner's day it counts on: the day the portal gave, else the day of `at`. */
  day: string
  value: number | null
  /** The catalog entry's unit when the event has a value; null when it has none. */
  unit: DataUnit | null
}

/**
 * What `rewriteDay`'s function writes the day with. Each call is checked at once and throws on a
 * name with no catalog entry, a value that isn't a finite number, a malformed subject or time,
 * and a metric written twice for the same subject.
 */
export interface TimelineDayWriter {
  /** The day's value of a metric, in its entry's unit, for the portal (`subject` '') or an id. */
  metric(name: string, value: number, opts?: { subject?: string }): void
  /** A moment on that day. Its `day` is the day being rewritten, whatever day `at` falls on. */
  event(kind: string, opts: { at: Date | string; subject?: string; value?: number }): void
}

/** A range of owner days, both ends included; a missing end is open. */
export interface TimelineRange {
  from?: string
  to?: string
}

/** How many metric and event rows a write left, or a clear removed. */
export interface TimelineCount {
  metrics: number
  events: number
}

/** A read of the plugin's own metric rows, oldest day first. */
export interface TimelineMetricQuery {
  metric: string
  from: string
  to: string
  /** One subject only (`''` for the portal's own rows); every subject when left out. */
  subject?: string
}

/** A read of the plugin's own events, oldest first. */
export interface TimelineEventQuery {
  kind: string
  from: string
  to: string
  /** One subject only; every subject when left out. */
  subject?: string
}

/**
 * `ctx.timeline`: the plugin's own rows on the shared timeline. All of it is async and touches
 * only rows of the plugin's own id; reading another portal's rows is core's alone.
 */
export interface PluginTimeline {
  /**
   * Replaces everything the plugin holds for `day` (its metrics and its events) with what `write`
   * gives, in one transaction: the normal way to write. Derive the rows from your own tables, so
   * running it again gives the same rows. Nothing is written when `write` throws.
   */
  rewriteDay(
    day: string,
    write: (day: TimelineDayWriter) => void | Promise<void>,
  ): Promise<TimelineCount>
  /** Sets one metric's value on one day, keeping the day's other rows. */
  metric(name: string, day: string, value: number, opts?: { subject?: string }): Promise<void>
  /**
   * Appends one moment, for a portal with no table to derive its day from; `at` is now when left
   * out, and its day is `ctx.dayOf(at)`. A later `rewriteDay` of that day replaces it.
   */
  event(
    kind: string,
    opts?: { at?: Date | string; subject?: string; value?: number },
  ): Promise<void>
  /** The plugin's own rows of one metric, or of one event kind, from `from` to `to`. */
  read(query: TimelineMetricQuery): Promise<TimelineMetricRow[]>
  read(query: TimelineEventQuery): Promise<TimelineEventRow[]>
  /** Removes the plugin's own metrics and events in the range of days; all of them with none. */
  clear(range?: TimelineRange): Promise<TimelineCount>
}

/**
 * A plugin's timeline hook (`definePlugin({ timeline })`). `backfill` rewrites the plugin's rows
 * from its own tables for every day it has data on within `range` (all of them when it has no
 * ends), by calling the same write-a-day function its actions call, so running it twice leaves
 * the same rows. Core runs it once per home after the plugin first runs (in the background, after
 * start), and `cli timeline backfill <id>` runs it again. Deterministic: no AI.
 */
export interface PortalTimeline {
  backfill: (ctx: PluginContext, range: TimelineRange) => Promise<void>
}

/** A real calendar day written YYYY-MM-DD. */
export function isTimelineDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const at = new Date(`${day}T12:00:00Z`)
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day
}

/** Whether `day` is inside `range` (both ends included; a missing end is open). */
export const inTimelineRange = (day: string, range: TimelineRange): boolean =>
  (range.from === undefined || day >= range.from) && (range.to === undefined || day <= range.to)

const where = (id: string) => `ctx.timeline (${id})`

/** Throws unless `day` is a real YYYY-MM-DD day. */
export function checkTimelineDay(id: string, day: unknown, what = 'day'): string {
  if (!isTimelineDay(day)) {
    throw new Error(`${where(id)}: the ${what} must be a calendar day, YYYY-MM-DD`)
  }
  return day
}

/** Throws unless each end of `range` is a real day. */
export function checkTimelineRange(id: string, range: TimelineRange = {}): TimelineRange {
  if (range.from !== undefined) checkTimelineDay(id, range.from, 'range start')
  if (range.to !== undefined) checkTimelineDay(id, range.to, 'range end')
  return range
}

/** The subject, `''` when none is given; throws for one that isn't an id. */
export function checkTimelineSubject(id: string, subject: unknown): string {
  if (subject === undefined || subject === '') return ''
  if (typeof subject !== 'string' || !TIMELINE_SUBJECT.test(subject)) {
    throw new Error(
      `${where(id)}: a subject is an id of letters, digits, "-" and "_" (1 to 64), never a name`,
    )
  }
  return subject
}

function checkValue(id: string, name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${where(id)}: "${id}.${name}" takes a finite number`)
  }
  return value
}

/** A time as core stores it (UTC ISO 8601), from a Date or a string Date can read. */
export function checkTimelineAt(id: string, at: unknown): string {
  const date =
    at instanceof Date ? at : typeof at === 'string' && at !== '' ? new Date(at) : undefined
  if (date === undefined || Number.isNaN(date.getTime())) {
    throw new Error(`${where(id)}: an event's "at" must be a Date or an ISO 8601 time`)
  }
  return date.toISOString()
}

/**
 * The catalog entry a write or a read names (`<id>.<name>`, of `kind`), with its unit. Throws an
 * Error naming the entry it lacks: a plugin declares each metric and event kind in its master's
 * `knows.data` before it writes it, and core refuses the rest.
 */
export function timelineEntry(
  id: string,
  entries: readonly DataEntry[],
  kind: 'metric' | 'event',
  name: unknown,
): DataEntry & { unit: DataUnit } {
  if (typeof name !== 'string' || !TIMELINE_NAME.test(name)) {
    const full = typeof name === 'string' && name.startsWith(`${id}.`)
    throw new Error(
      full
        ? `${where(id)}: write "${name.slice(id.length + 1)}", the short name of the entry "${name}"`
        : `${where(id)}: a ${kind} is named by the short name of its entry "${id}.<name>", not "${String(name)}"`,
    )
  }
  const full = `${id}.${name}`
  const entry = entries.find((e) => e.name === full)
  if (entry?.kind !== kind) {
    throw new Error(
      `${where(id)}: "${full}" has no data catalog entry of kind '${kind}'; declare it in the master's knows.data first (#105)`,
    )
  }
  if (entry.unit === undefined) {
    throw new Error(`${where(id)}: the data catalog entry "${full}" has no unit`)
  }
  return { ...entry, unit: entry.unit }
}

/** One metric row, checked: its entry, day, value and subject. */
export function timelineMetricRow(
  id: string,
  entries: readonly DataEntry[],
  name: string,
  day: string,
  value: number,
  subject?: string,
): TimelineMetricRow {
  const entry = timelineEntry(id, entries, 'metric', name)
  return {
    metric: name,
    subject: checkTimelineSubject(id, subject),
    day: checkTimelineDay(id, day),
    value: checkValue(id, name, value),
    unit: entry.unit,
  }
}

/** One event row, checked: its entry, time, day, subject and value. */
export function timelineEventRow(
  id: string,
  entries: readonly DataEntry[],
  kind: string,
  at: unknown,
  day: string,
  opts: { subject?: string; value?: number } = {},
): TimelineEventRow {
  const entry = timelineEntry(id, entries, 'event', kind)
  const value = opts.value === undefined ? null : checkValue(id, kind, opts.value)
  return {
    kind,
    subject: checkTimelineSubject(id, opts.subject),
    at: checkTimelineAt(id, at),
    day: checkTimelineDay(id, day),
    value,
    unit: value === null ? null : entry.unit,
  }
}

/** The rows one `rewriteDay` replaces its day with. */
export interface TimelineDay {
  metrics: TimelineMetricRow[]
  events: TimelineEventRow[]
}

/**
 * Runs `write` with a writer for `day` and answers the rows it gave, every one checked. A metric
 * written twice for the same subject throws, and so does a writer used after `write` ended.
 */
export async function collectTimelineDay(
  id: string,
  entries: readonly DataEntry[],
  day: string,
  write: (day: TimelineDayWriter) => void | Promise<void>,
): Promise<TimelineDay> {
  checkTimelineDay(id, day)
  const metrics = new Map<string, TimelineMetricRow>()
  const events: TimelineEventRow[] = []
  let open = true
  const live = () => {
    if (!open) throw new Error(`${where(id)}: the day's writer was used after rewriteDay ended`)
  }
  const writer: TimelineDayWriter = {
    metric: (name, value, opts) => {
      live()
      const row = timelineMetricRow(id, entries, name, day, value, opts?.subject)
      const key = `${row.metric}\u0000${row.subject}`
      if (metrics.has(key)) {
        const of = row.subject === '' ? '' : ` of "${row.subject}"`
        throw new Error(`${where(id)}: "${id}.${name}"${of} is written twice for ${day}`)
      }
      metrics.set(key, row)
    },
    event: (kind, opts) => {
      live()
      events.push(timelineEventRow(id, entries, kind, opts.at, day, opts))
    },
  }
  try {
    await write(writer)
  } finally {
    open = false
  }
  return { metrics: [...metrics.values()], events }
}

/** The short names a set of rows carries, each once: what a log line says, never a value. */
export function timelineKinds(rows: TimelineDay): string[] {
  return [...new Set([...rows.metrics.map((r) => r.metric), ...rows.events.map((r) => r.kind)])]
}
