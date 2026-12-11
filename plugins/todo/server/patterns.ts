// Patterns: deterministic, no AI (the list review, from the tasks alone, is review.ts). What the
// blocks in todo_sessions and the tasks say about how the
// owner works: findings (drift, repeats, quiet, choppy, best hours), time per area and
// per hour. The findings look back over fixed windows of their own (LOOKBACK_DAYS at most), so
// the board's one finding and the patterns' list agree whatever window the patterns show. Every
// text is plain and kind: never "overdue", never a count of what was missed. A kind that asks has
// the body's button that does it (#1095): drift, repeats, quiet (its taskId is the task to start)
// and choppy; bestHours only says what it sees.
import { clamp, type PluginContext } from '@silas/sdk'
import { and, asc, eq, gte, max, min, or } from 'drizzle-orm'
import {
  MAX_BLOCK_MINUTES,
  PATTERN_KINDS,
  type Finding,
  type FindingKind,
  type Patterns,
  type Settings,
} from '../contract.ts'
import { listNotes } from './notes.ts'
import { areas, sessions, tasks } from './schema.ts'
import { daysBetween, median } from './smarts-util.ts'
import { addDays } from './time.ts'

/** The furthest back any finding looks: a repeat needs a few gaps of up to a month. */
export const LOOKBACK_DAYS = 120
/** Drift and best hours read the last 30 days; a quiet area's usual gap the last 90. */
const DRIFT_DAYS = 30
const BEST_DAYS = 30
const GAP_DAYS = 90
/** No quiet finding until the timer has this many days of history. */
const QUIET_HISTORY_DAYS = 14
const MAX_PER_KIND = 3
/** The name a block or task in no area goes by, as the widget shows it. */
const ANYWHERE = 'Anywhere'

interface Block {
  taskId: string | null
  areaId: string | null
  day: string
  startedAt: string
  plannedMinutes: number
  endedAt: string | null
  outcome: string | null
}

interface TaskRow {
  id: string
  title: string
  areaId: string | null
  repeatDays: number | null
  /** The weekdays it repeats on, as stored; null unless it does. */
  repeatOn: string | null
  /** The owner day it is planned for; null is the Backlog. */
  day: string | null
  status: string
  createdAt: string
  doneAt: string | null
  /** The owner day it was done on, for a done task. */
  doneDay: string | null
  /** The owner day it was added on. */
  createdDay: string
}

interface Data {
  today: string
  /** Work blocks started on or after `since`, oldest first. */
  blocks: Block[]
  /** Open tasks, and the ones done on or after `since`. */
  tasks: TaskRow[]
  areas: { id: string; name: string }[]
  /** Each area's last day with a work block, all time (null: the blocks in no area). */
  lastWorked: Map<string | null, string>
  /** The first day with a work block, all time. */
  firstDay: string | null
  hourOf: (iso: string) => number
}

/** The hour of the owner's day (0 to 23) a UTC time falls in. */
function hourIn(timeZone: string): (iso: string) => number {
  const format = new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', hourCycle: 'h23' })
  return (iso) => {
    const hour = Number(format.formatToParts(new Date(iso)).find((p) => p.type === 'hour')?.value)
    return Number.isInteger(hour) ? hour % 24 : 0
  }
}

/** Four small queries, each bounded to the window or grouped: well under a second on a year. */
async function load(ctx: PluginContext, span: number): Promise<Data> {
  const today = ctx.dayOf()
  const since = addDays(today, -(span - 1))
  // A day early, so a time zone ahead of UTC loses nothing; the owner day filters below.
  const doneSince = `${addDays(since, -1)}T00:00:00.000Z`
  const [blocks, taskRows, areaRows, spans] = await Promise.all([
    ctx.db
      .select({
        taskId: sessions.taskId,
        areaId: sessions.areaId,
        day: sessions.day,
        startedAt: sessions.startedAt,
        plannedMinutes: sessions.plannedMinutes,
        endedAt: sessions.endedAt,
        outcome: sessions.outcome,
      })
      .from(sessions)
      .where(and(gte(sessions.day, since), eq(sessions.kind, 'work')))
      .orderBy(asc(sessions.startedAt)),
    ctx.db
      .select({
        id: tasks.id,
        title: tasks.title,
        areaId: tasks.areaId,
        repeatDays: tasks.repeatDays,
        repeatOn: tasks.repeatOn,
        day: tasks.day,
        status: tasks.status,
        createdAt: tasks.createdAt,
        doneAt: tasks.doneAt,
      })
      .from(tasks)
      .where(or(eq(tasks.status, 'open'), gte(tasks.doneAt, doneSince))),
    ctx.db
      .select({ id: areas.id, name: areas.name })
      .from(areas)
      .orderBy(asc(areas.sort), asc(areas.name)),
    ctx.db
      .select({ areaId: sessions.areaId, first: min(sessions.day), last: max(sessions.day) })
      .from(sessions)
      .where(eq(sessions.kind, 'work'))
      .groupBy(sessions.areaId),
  ])
  // A block whose category was deleted counts with the ones in none, as history.ts and review.ts
  // count its tasks: deleteArea moves the tasks to none but leaves the blocks' area id behind.
  const known = new Set(areaRows.map((a) => a.id))
  const areaOf = (id: string | null) => (id !== null && known.has(id) ? id : null)
  const lastWorked = new Map<string | null, string>()
  let firstDay: string | null = null
  for (const s of spans) {
    const key = areaOf(s.areaId)
    const was = lastWorked.get(key)
    if (s.last !== null && (was === undefined || s.last > was)) lastWorked.set(key, s.last)
    if (s.first !== null && (firstDay === null || s.first < firstDay)) firstDay = s.first
  }
  const withDays: TaskRow[] = []
  for (const t of taskRows) {
    const doneDay = t.doneAt === null ? null : ctx.dayOf(new Date(t.doneAt))
    if (t.status !== 'open' && (doneDay === null || doneDay < since)) continue
    withDays.push({ ...t, doneDay, createdDay: ctx.dayOf(new Date(t.createdAt)) })
  }
  return {
    today,
    blocks: blocks.map((b) => ({ ...b, areaId: areaOf(b.areaId) })),
    tasks: withDays,
    areas: areaRows,
    lastWorked,
    firstDay,
    hourOf: hourIn(ctx.owner().timeZone),
  }
}

/** A block's actual minutes, or null while it runs. */
const actualOf = (b: Block): number | null =>
  b.endedAt === null
    ? null
    : Math.max(0, (Date.parse(b.endedAt) - Date.parse(b.startedAt)) / 60_000)

const normalise = (title: string) => title.trim().toLowerCase().replace(/\s+/g, ' ')

const finding = (
  kind: FindingKind,
  text: string,
  ids: { areaId?: string | null; taskId?: string | null },
  value: number | null,
): Finding => ({
  kind,
  text,
  areaId: ids.areaId ?? null,
  taskId: ids.taskId ?? null,
  value,
})

/** Areas whose blocks run well over or under the plan: value is the block worth planning. */
function drift(data: Data): Finding[] {
  const since = addDays(data.today, -(DRIFT_DAYS - 1))
  const names = new Map<string | null, string>([[null, ANYWHERE]])
  for (const a of data.areas) names.set(a.id, a.name)
  const byArea = new Map<string | null, { actual: number[]; planned: number[] }>()
  for (const b of data.blocks) {
    const actual = actualOf(b)
    if (b.day < since || actual === null || actual < 1 || !names.has(b.areaId)) continue
    const entry = byArea.get(b.areaId) ?? { actual: [], planned: [] }
    entry.actual.push(actual)
    entry.planned.push(b.plannedMinutes)
    byArea.set(b.areaId, entry)
  }
  const found: { f: Finding; how: number }[] = []
  for (const [areaId, { actual, planned }] of byArea) {
    if (actual.length < 5) continue
    const ratio = median(actual.map((a, i) => a / Math.max(1, planned[i] ?? 1))) ?? 1
    if (ratio < 1.4 && ratio > 0.6) continue
    const plan = Math.round(median(planned) ?? 0)
    const value = clamp(Math.round((median(actual) ?? 0) / 5) * 5, 5, MAX_BLOCK_MINUTES)
    if (value === plan) continue
    const name = names.get(areaId) ?? ANYWHERE
    const times = `${ratio.toFixed(1)}×`
    const text =
      ratio >= 1.4
        ? `${name} blocks run about ${times} the plan. Plan ${String(value)} instead of ${String(plan)}?`
        : `${name} blocks usually end early, at about ${times} the plan. Plan ${String(value)} instead of ${String(plan)}?`
    found.push({ f: finding('drift', text, { areaId }, value), how: Math.abs(Math.log(ratio)) })
  }
  return found
    .sort((a, b) => b.how - a.how)
    .slice(0, MAX_PER_KIND)
    .map((x) => x.f)
}

/** One-offs done again and again at a steady gap: value is the repeat worth setting, in days. */
function repeats(data: Data): Finding[] {
  const groups = new Map<string, TaskRow[]>()
  for (const t of data.tasks) {
    const key = normalise(t.title)
    if (key === '') continue
    groups.set(key, [...(groups.get(key) ?? []), t])
  }
  const found: { f: Finding; last: string }[] = []
  for (const group of groups.values()) {
    if (group.some((t) => t.repeatDays !== null || t.repeatOn !== null)) continue
    const done = group
      .filter((t) => t.status === 'done' && t.doneDay !== null)
      .sort((a, b) => (a.doneAt ?? '').localeCompare(b.doneAt ?? ''))
    // One a day at most, and the last six: the rhythm as it is now.
    const days = [...new Set(done.map((t) => t.doneDay ?? ''))].slice(-6)
    if (days.length < 3) continue
    const gaps = days.slice(1).map((d, i) => daysBetween(days[i] ?? d, d))
    const gap = median(gaps) ?? 0
    if (gap < 1 || gaps.some((g) => g < gap * 0.7 || g > gap * 1.3)) continue
    const value = clamp(Math.round(gap), 1, 365)
    const latest = done.at(-1)
    const open = group.find((t) => t.status === 'open')
    const task = open ?? latest
    if (task === undefined || latest === undefined) continue
    const every = value === 1 ? 'every day' : `every ~${String(value)} days`
    found.push({
      f: finding(
        'repeats',
        `${task.title} looks like ${every}. Make it repeat?`,
        { areaId: task.areaId, taskId: task.id },
        value,
      ),
      last: latest.doneAt ?? '',
    })
  }
  return found
    .sort((a, b) => b.last.localeCompare(a.last))
    .slice(0, MAX_PER_KIND)
    .map((x) => x.f)
}

/** Areas with tasks waiting and no block for a while: value is the days since. */
function quiet(data: Data): Finding[] {
  if (data.firstDay === null || daysBetween(data.firstDay, data.today) < QUIET_HISTORY_DAYS) {
    return []
  }
  const gapSince = addDays(data.today, -(GAP_DAYS - 1))
  const found: { f: Finding; how: number }[] = []
  for (const area of data.areas) {
    const waiting = data.tasks.filter(
      (t) =>
        t.areaId === area.id &&
        t.status === 'open' &&
        // On today's list or in the Backlog: a task planned for a day to come is not waiting.
        (t.day === null || t.day <= data.today),
    )
    // The oldest waiting task: the one the body's "Start a 10-minute one" starts (`taskId`).
    const first = [...waiting].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    )[0]
    if (first === undefined) continue
    const since = data.lastWorked.get(area.id) ?? first.createdDay
    const days = daysBetween(since, data.today)
    const worked = [
      ...new Set(
        data.blocks.filter((b) => b.areaId === area.id && b.day >= gapSince).map((b) => b.day),
      ),
    ]
    const usual = median(worked.slice(1).map((d, i) => daysBetween(worked[i] ?? d, d))) ?? 7
    const threshold = Math.max(7, 2 * usual)
    if (days < threshold) continue
    found.push({
      f: finding(
        'quiet',
        `${area.name} hasn't had a block in ${String(days)} days. Start a 10-minute one?`,
        { areaId: area.id, taskId: first.id },
        days,
      ),
      how: days / threshold,
    })
  }
  return found
    .sort((a, b) => b.how - a.how)
    .slice(0, MAX_PER_KIND)
    .map((x) => x.f)
}

/** Lots of very short blocks today: value is the block worth trying tomorrow. */
function choppy(data: Data): Finding[] {
  const today = data.blocks
    .filter((b) => b.day === data.today)
    .map(actualOf)
    .filter((m) => m !== null)
  if (today.length < 6) return []
  const average = today.reduce((sum, m) => sum + m, 0) / today.length
  if (average >= 8) return []
  return [finding('choppy', 'Lots of short blocks today. Try 15 tomorrow?', {}, 15)]
}

/** The two- or three-hour band whose blocks get finished most: value is its first hour. */
function bestHours(data: Data): Finding[] {
  const since = addDays(data.today, -(BEST_DAYS - 1))
  const started = Array.from({ length: 24 }, () => 0)
  const finished = Array.from({ length: 24 }, () => 0)
  let total = 0
  let done = 0
  for (const b of data.blocks) {
    if (b.day < since || b.endedAt === null) continue
    const hour = data.hourOf(b.startedAt)
    started[hour] = (started[hour] ?? 0) + 1
    total += 1
    if (b.outcome === 'done') {
      finished[hour] = (finished[hour] ?? 0) + 1
      done += 1
    }
  }
  if (total < 20 || done === 0) return []
  const average = done / total
  let best: { from: number; to: number; rate: number; done: number } | null = null
  for (const width of [2, 3]) {
    for (let from = 0; from + width <= 24; from++) {
      let n = 0
      let d = 0
      for (let h = from; h < from + width; h++) {
        n += started[h] ?? 0
        d += finished[h] ?? 0
      }
      if (n < 5 || d < 3) continue
      const rate = d / n
      if (best === null || rate > best.rate || (rate === best.rate && d > best.done)) {
        best = { from, to: from + width, rate, done: d }
      }
    }
  }
  if (best === null || best.rate < average * 1.5) return []
  return [
    finding(
      'bestHours',
      `Blocks started ${String(best.from)}–${String(best.to)} get finished most often.`,
      {},
      best.from,
    ),
  ]
}

/** Every finding, most useful first: drift, repeats, quiet, choppy, best hours. */
function allFindings(data: Data): Finding[] {
  return [...drift(data), ...repeats(data), ...quiet(data), ...choppy(data), ...bestHours(data)]
}

/** The patterns over the last `days` owner days, today included. */
export async function findPatterns(ctx: PluginContext, days: number): Promise<Patterns> {
  const span = Math.max(1, Math.round(days))
  const data = await load(ctx, Math.max(span, LOOKBACK_DAYS))
  const from = addDays(data.today, -(span - 1))
  const stats = new Map<
    string | null,
    { blocks: number; minutes: number; planned: number; done: number }
  >()
  const statsOf = (areaId: string | null) => {
    const found = stats.get(areaId)
    if (found !== undefined) return found
    const fresh = { blocks: 0, minutes: 0, planned: 0, done: 0 }
    stats.set(areaId, fresh)
    return fresh
  }
  const byHour = Array.from({ length: 24 }, () => 0)
  const totals = { blocks: 0, minutes: 0, done: 0 }
  for (const b of data.blocks) {
    if (b.day < from) continue
    const s = statsOf(b.areaId)
    const actual = actualOf(b)
    s.blocks += 1
    totals.blocks += 1
    if (actual !== null) {
      s.minutes += actual
      s.planned += b.plannedMinutes
      totals.minutes += actual
    }
    const hour = data.hourOf(b.startedAt)
    byHour[hour] = (byHour[hour] ?? 0) + 1
  }
  for (const t of data.tasks) {
    if (t.doneDay === null || t.doneDay < from) continue
    statsOf(t.areaId).done += 1
    totals.done += 1
  }
  const row = (areaId: string | null) => {
    const s = stats.get(areaId) ?? { blocks: 0, minutes: 0, planned: 0, done: 0 }
    return {
      areaId,
      blocks: s.blocks,
      minutes: Math.round(s.minutes),
      done: s.done,
      plannedMinutes: s.planned,
      lastWorked: data.lastWorked.get(areaId) ?? null,
    }
  }
  const byArea = data.areas.map((a) => row(a.id))
  if (stats.has(null)) byArea.push(row(null))
  return {
    days: span,
    from,
    to: data.today,
    totals: { ...totals, minutes: Math.round(totals.minutes) },
    byArea,
    byHour,
    findings: allFindings(data),
    notes: await listNotes(ctx),
  }
}

/**
 * The one finding worth showing on the board now, the muted kinds left out, or null. The board
 * asks on every read: four small bounded queries and some arithmetic.
 */
export async function topFinding(ctx: PluginContext, settings: Settings): Promise<Finding | null> {
  const today = ctx.dayOf()
  const muted = new Set(settings.muted.filter((m) => m.until >= today).map((m) => m.kind))
  if (PATTERN_KINDS.every((k) => muted.has(k))) return null
  const data = await load(ctx, LOOKBACK_DAYS)
  return allFindings(data).find((f) => !muted.has(f.kind)) ?? null
}
