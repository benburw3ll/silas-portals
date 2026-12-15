// Ring on the shared timeline (#105, #1402, ADR-0086): each doorbell ring, person and other motion
// as a moment by camera id (`ding`, `person`, `motion`; a live view writes nothing), and each
// camera's counts of them on an owner day it had any (`dings`, `persons`, `motions`). Ids and
// counts only: never a camera name, a clip, a snapshot or a recording link. A copy rewritten whole
// from ring_events by owner day, so a poll, a second read and the backfill leave the same rows.
//
// ring_events keeps 90 days (KEEP_MS); the timeline keeps the counts longer. Neither the writer nor
// the backfill rewrites the day of the 90-day line or one before it, the days the prune thins, so
// a pruned day keeps the counts it was last written with. Logs hold days and counts, never a name.
import {
  inTimelineRange,
  isTimelineDay,
  type PluginContext,
  type TimelineDayWriter,
  type TimelineRange,
} from '@silas/sdk'
import { and, asc, gte, lt } from 'drizzle-orm'
import { isPerson } from './format.ts'
import { events } from './schema.ts'

/** Events (and their clips) older than this are dropped (index.ts's prune). */
export const KEEP_MS = 90 * 24 * 60 * 60_000

const DAY_MS = 24 * 60 * 60_000

type Moment = 'ding' | 'person' | 'motion'

const held = {
  cameraId: events.cameraId,
  kind: events.kind,
  detection: events.detection,
  at: events.at,
}

interface Held {
  cameraId: string
  kind: string
  detection: string | null
  at: string
}

/** A row's moment: a ring, a person or other motion; null for a live view or any other kind. */
export function momentOf(row: Pick<Held, 'kind' | 'detection'>): Moment | null {
  if (row.kind === 'ding') return 'ding'
  if (row.kind === 'motion') return isPerson(row.detection) ? 'person' : 'motion'
  return null
}

/** The owner day `n` days after `day`. */
const shift = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

/** The owner day of the 90-day line: it and the days before it are never rewritten. */
const lineDay = (ctx: PluginContext): string => ctx.dayOf(new Date(ctx.now().getTime() - KEEP_MS))

function writeRows(w: TimelineDayWriter, rows: readonly Held[]): void {
  const counts = new Map<string, Record<Moment, number>>()
  for (const r of rows) {
    const moment = momentOf(r)
    if (moment === null) continue
    w.event(moment, { at: r.at, subject: r.cameraId })
    const c = counts.get(r.cameraId) ?? { ding: 0, person: 0, motion: 0 }
    c[moment] += 1
    counts.set(r.cameraId, c)
  }
  for (const [subject, c] of counts) {
    w.metric('dings', c.ding, { subject })
    w.metric('persons', c.person, { subject })
    w.metric('motions', c.motion, { subject })
  }
}

/** The events on one owner day, oldest first. */
async function rowsOn(ctx: PluginContext, day: string): Promise<Held[]> {
  // A day in any time zone starts within a day of its UTC midnight: read the days around it.
  const rows = await ctx.db
    .select(held)
    .from(events)
    .where(
      and(
        gte(events.at, `${shift(day, -1)}T00:00:00.000Z`),
        lt(events.at, `${shift(day, 2)}T00:00:00.000Z`),
      ),
    )
    .orderBy(asc(events.at), asc(events.id))
  return rows.filter((r) => ctx.dayOf(new Date(r.at)) === day)
}

/**
 * After a poll kept new events: the owner days they fell on, each rewritten whole. A failure never
 * fails the poll: it is logged with counts, and the day waits for its next event or
 * `cli timeline backfill ring`.
 */
export async function keepDays(ctx: PluginContext, days: Iterable<string>): Promise<void> {
  const line = lineDay(ctx)
  const list = [...new Set(days)].filter((d) => isTimelineDay(d) && d > line).sort()
  let failed = 0
  let kind = ''
  for (const day of list) {
    try {
      const rows = await rowsOn(ctx, day)
      await ctx.timeline.rewriteDay(day, (w) => {
        writeRows(w, rows)
      })
    } catch (err) {
      failed += 1
      kind = (err as Error).name
    }
  }
  if (failed > 0) ctx.log.warn({ days: list.length, failed, kind }, 'Ring timeline not written')
}

/** The timeline's backfill: every owner day ring_events holds within `range`, after the line. */
export async function backfill(ctx: PluginContext, range: TimelineRange): Promise<void> {
  const line = lineDay(ctx)
  const rows = await ctx.db.select(held).from(events).orderBy(asc(events.at), asc(events.id))
  const byDay = new Map<string, Held[]>()
  for (const r of rows) {
    const at = new Date(r.at)
    if (Number.isNaN(at.getTime())) continue
    const day = ctx.dayOf(at)
    const list = byDay.get(day)
    if (list === undefined) byDay.set(day, [r])
    else list.push(r)
  }
  const days = [...byDay.keys()]
    .filter((d) => isTimelineDay(d) && d > line && inTimelineRange(d, range))
    .sort()
  for (const day of days) {
    await ctx.timeline.rewriteDay(day, (w) => {
      writeRows(w, byDay.get(day) ?? [])
    })
  }
  ctx.log.info({ days: days.length, events: rows.length }, 'Ring timeline backfilled')
}
