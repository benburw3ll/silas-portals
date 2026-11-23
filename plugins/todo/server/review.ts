// The list review: deterministic, no AI. What the tasks themselves say about how the list is
// organised and where the doing goes, read from todo_tasks alone (open, done and dropped), so it
// works for a list that never ran a timer. One finding of each kind at most, the ones the owner
// can act on first, and every text plain and kind: a dropped task is a decision, never a failure.
// Silas reads it (todo.review), the body shows the first one or two under the numbers, and the
// weekly line (todo.listReview, off until the owner turns it on) sends the same.
// Only `loose` asks (#1095): it names one task and the body's button gives that task a category.
// Every other kind has no button that does what it would ask, so it says what it sees and never
// ends in a question.
import { defineAlert, type AlertDef, type PluginContext } from '@silas/sdk'
import { asc, eq, gte, or, sql } from 'drizzle-orm'
import {
  DEFAULT_AREA_NAME,
  type Finding,
  type FindingKind,
  type Review,
  type Settings,
} from '../contract.ts'
import { areaKey } from '../quick.ts'
import { areas, tasks } from './schema.ts'
import { getSettings } from './settings.ts'
import { shiftDay } from './smarts-util.ts'

/** "Done lately": the last 30 owner days, today included. */
export const DONE_DAYS = 30
/** Dropping is rarer than doing, so it looks back further. */
export const DROPPED_DAYS = 60
/** A task added and let go again and again: how far back the drops count. */
const COMES_BACK_DAYS = 120
/** A backlog: this many tasks open for three weeks, in a category with none done in that time. */
const WAITING_DAYS = 21
const MANY_WAITING = 4
/** More open tasks than this in one category is a lot to scan. */
const TOO_BIG = 12
/** "Other" earns a line from this many tasks; a task in no category at all, from one. */
const LOOSE_FROM = 4
/** A new category gets two weeks to fill before it counts as holding one task. */
const MERGE_AFTER_DAYS = 14
/** The most a category must have for "most done" and "most dropped" to mean something. */
const MOST_FROM = 3
const DONE_FROM = 5
/** The name tasks in no category go by, as the widget shows it. */
const NO_CATEGORY = 'No category'
/** How many findings the weekly line carries. */
const WEEKLY_LINES = 2

interface Row {
  id: string
  title: string
  /** Null: in no category, or in one that was deleted. */
  areaId: string | null
  status: 'open' | 'done' | 'dropped'
  /** The owner day it is planned for; null is the Backlog. */
  day: string | null
  createdAt: string
  createdDay: string
  /** The owner day it was done or dropped on; null while open. */
  endedDay: string | null
  /** When it was done or dropped, to tell the latest. */
  endedAt: string
}

interface Data {
  today: string
  areas: { id: string; name: string; createdDay: string }[]
  /** Open tasks, and the ones done or dropped in the last COMES_BACK_DAYS days. */
  rows: Row[]
  /** How many tasks each category ever held, in any status. */
  ever: Map<string, number>
}

/** Three small queries, two bounded to the window and one grouped. */
async function load(ctx: PluginContext): Promise<Data> {
  const today = ctx.dayOf()
  const since = shiftDay(today, -(COMES_BACK_DAYS - 1))
  // A day early, so a time zone ahead of UTC loses nothing; the owner day filters below.
  const from = `${shiftDay(since, -1)}T00:00:00.000Z`
  const [areaRows, taskRows, counts] = await Promise.all([
    ctx.db
      .select({ id: areas.id, name: areas.name, createdAt: areas.createdAt })
      .from(areas)
      .orderBy(asc(areas.sort), asc(areas.name)),
    ctx.db
      .select({
        id: tasks.id,
        title: tasks.title,
        areaId: tasks.areaId,
        status: tasks.status,
        day: tasks.day,
        createdAt: tasks.createdAt,
        doneAt: tasks.doneAt,
        droppedAt: tasks.droppedAt,
      })
      .from(tasks)
      .where(or(eq(tasks.status, 'open'), gte(tasks.doneAt, from), gte(tasks.droppedAt, from)))
      .orderBy(asc(tasks.createdAt), asc(tasks.id)),
    ctx.db
      .select({ areaId: tasks.areaId, n: sql<number>`count(*)` })
      .from(tasks)
      .groupBy(tasks.areaId),
  ])
  const known = new Set(areaRows.map((a) => a.id))
  const rows: Row[] = []
  for (const t of taskRows) {
    const status = t.status === 'done' ? 'done' : t.status === 'dropped' ? 'dropped' : 'open'
    const endedAt = status === 'done' ? t.doneAt : status === 'dropped' ? t.droppedAt : null
    const endedDay = endedAt === null ? null : ctx.dayOf(new Date(endedAt))
    if (status !== 'open' && (endedDay === null || endedDay < since)) continue
    rows.push({
      id: t.id,
      title: t.title,
      areaId: t.areaId !== null && known.has(t.areaId) ? t.areaId : null,
      status,
      day: t.day,
      createdAt: t.createdAt,
      createdDay: ctx.dayOf(new Date(t.createdAt)),
      endedDay,
      endedAt: endedAt ?? '',
    })
  }
  const ever = new Map<string, number>()
  for (const c of counts) if (c.areaId !== null) ever.set(c.areaId, c.n)
  return {
    today,
    areas: areaRows.map((a) => ({
      id: a.id,
      name: a.name,
      createdDay: ctx.dayOf(new Date(a.createdAt)),
    })),
    rows,
    ever,
  }
}

const normalise = (title: string) => title.trim().toLowerCase().replace(/\s+/g, ' ')
const isOther = (name: string) => areaKey(name) === areaKey(DEFAULT_AREA_NAME)
const timesWord = (n: number) => (n === 2 ? 'twice' : `${String(n)} times`)

const finding = (
  kind: FindingKind,
  text: string,
  ids: { areaId?: string | null; taskId?: string | null },
  value: number,
): Finding => ({ kind, text, areaId: ids.areaId ?? null, taskId: ids.taskId ?? null, value })

/** The owner days `days` back from today, today included, start first. */
const windowStart = (data: Data, days: number) => shiftDay(data.today, -(days - 1))

/** How many rows of one status each category has since `from`; no category counts under null. */
function tally(data: Data, status: Row['status'], from: string): Map<string | null, number> {
  const out = new Map<string | null, number>()
  for (const r of data.rows) {
    if (r.status !== status) continue
    if (status !== 'open' && (r.endedDay === null || r.endedDay < from)) continue
    out.set(r.areaId, (out.get(r.areaId) ?? 0) + 1)
  }
  return out
}

/** The category that leads a tally outright, if it has enough. */
function leader(
  data: Data,
  counts: Map<string | null, number>,
): { id: string; name: string; n: number } | null {
  const ranked = data.areas
    .map((a) => ({ id: a.id, name: a.name, n: counts.get(a.id) ?? 0 }))
    .sort((a, b) => b.n - a.n)
  const [top, second] = ranked
  if (top === undefined || top.n < MOST_FROM || top.n === (second?.n ?? 0)) return null
  return top
}

/** A task added and let go again and again, and never done in between. */
function comesBack(data: Data): Finding[] {
  const groups = new Map<string, Row[]>()
  for (const r of data.rows) {
    const key = normalise(r.title)
    if (key === '') continue
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  let best: { f: Finding; n: number; last: string } | null = null
  for (const group of groups.values()) {
    const dropped = group
      .filter((r) => r.status === 'dropped')
      .sort((a, b) => a.endedAt.localeCompare(b.endedAt))
    const latest = dropped.at(-1)
    if (latest === undefined || dropped.length < 2) continue
    if (group.some((r) => r.status === 'done')) continue
    const open = group.find((r) => r.status === 'open')
    const n = dropped.length
    const text =
      open === undefined
        ? `${latest.title} has been added and let go ${timesWord(n)}. If it still matters, try a smaller first step.`
        : `${open.title} is back on the list after being let go ${timesWord(n)}. A smaller first step may help it stick.`
    const f = finding(
      'comesBack',
      text,
      { areaId: (open ?? latest).areaId, taskId: open?.id ?? null },
      n,
    )
    if (best === null || n > best.n || (n === best.n && latest.endedAt > best.last)) {
      best = { f, n, last: latest.endedAt }
    }
  }
  return best === null ? [] : [best.f]
}

/**
 * A category with tasks waiting three weeks and none done there in that time ("waiting": the
 * Backlog is the owner's own list of put-off tasks, so the word means one thing, ADR-0055).
 */
function waiting(data: Data): Finding[] {
  const before = shiftDay(data.today, -WAITING_DAYS)
  const doneLately = tally(data, 'done', shiftDay(before, 1))
  const open = tally(data, 'open', '')
  let best: { area: Data['areas'][number]; waiting: number } | null = null
  for (const area of data.areas) {
    if ((doneLately.get(area.id) ?? 0) > 0) continue
    const waiting = data.rows.filter(
      (r) =>
        r.areaId === area.id &&
        r.status === 'open' &&
        r.createdDay <= before &&
        // On today's list or in the Backlog: one planned for a day to come is not waiting.
        (r.day === null || r.day <= data.today),
    ).length
    if (waiting < MANY_WAITING || (best !== null && waiting <= best.waiting)) continue
    best = { area, waiting }
  }
  if (best === null) return []
  const n = open.get(best.area.id) ?? best.waiting
  return [
    finding(
      'waiting',
      `${best.area.name} has ${String(n)} open tasks and none done in ${String(WAITING_DAYS / 7)} weeks. The smallest one is an easy way back in.`,
      { areaId: best.area.id },
      n,
    ),
  ]
}

/** The category with the most open tasks, when that is too many to scan. */
function split(data: Data): Finding[] {
  const open = tally(data, 'open', '')
  const biggest = data.areas
    .filter((a) => !isOther(a.name))
    .map((a) => ({ ...a, n: open.get(a.id) ?? 0 }))
    .sort((a, b) => b.n - a.n)[0]
  if (biggest === undefined || biggest.n <= TOO_BIG) return []
  return [
    finding(
      'split',
      `${biggest.name} holds ${String(biggest.n)} open tasks, a lot to scan. Two categories would read faster.`,
      { areaId: biggest.id },
      biggest.n,
    ),
  ]
}

/**
 * Open tasks in no category, or left in "Other", where one that names none goes. The one kind
 * that asks: it names the oldest of them (`taskId`), and the body's button gives it a category.
 */
function loose(data: Data): Finding[] {
  const open = tally(data, 'open', '')
  const none = open.get(null) ?? 0
  const other = data.areas.find((a) => isOther(a.name))
  const inOther = other === undefined ? 0 : (open.get(other.id) ?? 0)
  // The rows are oldest first.
  const oldest = (inArea: (r: Row) => boolean) =>
    data.rows.find((r) => r.status === 'open' && inArea(r))
  if (other !== undefined && inOther > 0 && none + inOther >= LOOSE_FROM) {
    const task = oldest((r) => r.areaId === null || r.areaId === other.id)
    if (task === undefined) return []
    const where = task.areaId === null ? 'has no category' : `sits in ${other.name}`
    const rest = none + inOther - 1
    const place = none > 0 ? `${other.name} or no category` : other.name
    const others = `, and ${String(rest)} more ${rest === 1 ? 'sits' : 'sit'} in ${place}`
    return [
      finding(
        'loose',
        `"${task.title}" ${where}${others}. Give it a category of its own?`,
        { areaId: other.id, taskId: task.id },
        none + inOther,
      ),
    ]
  }
  if (none === 0) return []
  const task = oldest((r) => r.areaId === null)
  if (task === undefined) return []
  const others =
    none === 1 ? '' : `, and ${String(none - 1)} more ${none === 2 ? 'has' : 'have'} none`
  return [
    finding(
      'loose',
      `"${task.title}" has no category${others}. Give it one so it sits with the rest?`,
      { taskId: task.id },
      none,
    ),
  ]
}

/** Categories that only ever held the one task still open in them. */
function merge(data: Data): Finding[] {
  const before = shiftDay(data.today, -MERGE_AFTER_DAYS)
  const open = tally(data, 'open', '')
  const single = data.areas.filter(
    (a) =>
      !isOther(a.name) &&
      a.createdDay <= before &&
      data.ever.get(a.id) === 1 &&
      open.get(a.id) === 1,
  )
  const [first, second, ...rest] = single
  if (first === undefined) return []
  const text =
    second === undefined
      ? `${first.name} holds one task, so it could fold into another category.`
      : `${first.name}${rest.length === 0 ? '' : `, ${second.name}`} and ${
          rest.length === 0 ? second.name : `${String(rest.length)} more`
        } hold one task each, so they could fold into another category.`
  return [finding('merge', text, { areaId: second === undefined ? first.id : null }, single.length)]
}

/** The category whose tasks were let go most in the last DROPPED_DAYS days. */
function mostDropped(data: Data): Finding[] {
  const top = leader(data, tally(data, 'dropped', windowStart(data, DROPPED_DAYS)))
  if (top === null) return []
  return [
    finding(
      'mostDropped',
      `${top.name} tasks get let go most: ${String(top.n)} in the last ${String(DROPPED_DAYS)} days. Fewer or smaller ones there may stick better.`,
      { areaId: top.id },
      top.n,
    ),
  ]
}

/** The category with the most done in the last DONE_DAYS days. */
function mostDone(data: Data): Finding[] {
  if (data.areas.length < 2) return []
  const counts = tally(data, 'done', windowStart(data, DONE_DAYS))
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0)
  const top = leader(data, counts)
  if (top === null || total < DONE_FROM) return []
  return [
    finding(
      'mostDone',
      `Most of what you finished lately was ${top.name}: ${String(top.n)} of ${String(total)} tasks in the last ${String(DONE_DAYS)} days.`,
      { areaId: top.id },
      top.n,
    ),
  ]
}

/** Every finding, the ones to act on first; where the doing went comes last. */
function allFindings(data: Data): Finding[] {
  return [
    ...comesBack(data),
    ...waiting(data),
    ...split(data),
    ...loose(data),
    ...merge(data),
    ...mostDropped(data),
    ...mostDone(data),
  ]
}

/** The look over the list: its findings, and the counts per category they came from. */
export async function reviewList(ctx: PluginContext): Promise<Review> {
  const data = await load(ctx)
  const open = tally(data, 'open', '')
  const done = tally(data, 'done', windowStart(data, DONE_DAYS))
  const dropped = tally(data, 'dropped', windowStart(data, DROPPED_DAYS))
  const byArea = [...data.areas.map((a) => ({ id: a.id, name: a.name })), null]
    .map((a) => {
      const id = a?.id ?? null
      return {
        areaId: id,
        name: a?.name ?? NO_CATEGORY,
        open: open.get(id) ?? 0,
        done: done.get(id) ?? 0,
        dropped: dropped.get(id) ?? 0,
      }
    })
    .filter((a) => a.open + a.done + a.dropped > 0)
    .sort((a, b) => b.done - a.done || b.open - a.open)
  return {
    at: ctx.now().toISOString(),
    day: data.today,
    doneDays: DONE_DAYS,
    droppedDays: DROPPED_DAYS,
    findings: allFindings(data),
    byArea,
  }
}

// ---------------------------------------------------------------------------------------------
// The weekly line

export const listReviewAlert: AlertDef = defineAlert({
  name: 'todo.listReview',
  title: 'A weekly look at the list',
  description:
    'Once a week, the one or two things that stand out about the to-do list: where the doing went, and what would make the list easier to scan. Sends nothing when nothing stands out.',
  // The owner asked for no such message: it waits to be switched on.
  defaultOn: false,
})

/** The first findings whose kinds the owner has not muted. */
export function unmuted(findings: readonly Finding[], settings: Settings, today: string) {
  const muted = new Set(settings.muted.filter((m) => m.until >= today).map((m) => m.kind))
  return findings.filter((f) => !muted.has(f.kind))
}

/** The weekly job: the top findings as one quiet message, keyed by the day so a week sends one. */
export async function weeklyReview(ctx: PluginContext): Promise<void> {
  const r = await reviewList(ctx)
  const lines = unmuted(r.findings, await getSettings(ctx), r.day).slice(0, WEEKLY_LINES)
  if (lines.length === 0) return
  const status = await ctx.alerts.raise(listReviewAlert, r.day, {
    text: ['**Your list this week**', ...lines.map((f) => `- ${f.text}`)].join('\n'),
    silent: true,
  })
  ctx.log.info({ findings: lines.length, status }, 'weekly list review')
}
