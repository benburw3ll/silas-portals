// To-do's rows: areas, tasks, timed blocks and days, read and written through ctx.db only. Every
// change emits todo.updated for the widget, and the named events carry ids and times only.
// Ids are UUIDv7 (ADR-0020); times come from ctx.now(), days from ctx.dayOf().
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, asc, desc, eq, gte, isNull, lt, max, or, sql } from 'drizzle-orm'
import { randomUUIDv7 } from 'node:crypto'
import {
  added,
  AREA_COLORS,
  DEFAULT_AREA_NAME,
  MAX_AREAS,
  taskDone,
  updated,
  type Area,
  type AreaColor,
  type Session,
  type Task,
} from '../contract.ts'
import { areaKey } from '../quick.ts'
import { notNow } from './rotation.ts'
import { areas, days, sessions, tasks } from './schema.ts'
import { addDays } from './time.ts'

export type AreaRow = typeof areas.$inferSelect
export type TaskRow = typeof tasks.$inferSelect
export type SessionRow = typeof sessions.$inferSelect
export type DayRow = typeof days.$inferSelect
export type TaskSource = Task['source']

/** The widget reads the board again on this. */
export function changed(ctx: PluginContext): void {
  ctx.emit(updated, { at: ctx.now().toISOString() })
}

/** A done or dropped task asked to do what only an open one can. */
export const notOpen = () =>
  new ActionError('task_not_open', 'That task is not on the list. Put it back first.', 409)
const notFound = () =>
  new ActionError('not_found', 'No task with that id. Read the board first.', 404)

// ---------------------------------------------------------------------------------------------
// Shapes

export function toTask(row: TaskRow, today: string): Task {
  return {
    id: row.id,
    title: row.title,
    areaId: row.areaId,
    minutes: row.minutes,
    note: row.note,
    repeatDays: row.repeatDays,
    notBefore: row.notBefore,
    status: row.status === 'done' ? 'done' : row.status === 'dropped' ? 'dropped' : 'open',
    notNowToday: row.notNowOn === today,
    stuck: row.stuck !== 0,
    source: row.source as TaskSource,
    createdAt: row.createdAt,
    doneAt: row.doneAt,
    droppedAt: row.droppedAt,
  }
}

export function toArea(row: AreaRow, open: number): Area {
  return {
    id: row.id,
    name: row.name,
    color: row.color as AreaColor,
    sort: row.sort,
    minutes: row.minutes,
    open,
  }
}

export function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    kind: row.kind === 'break' ? 'break' : 'work',
    taskId: row.taskId,
    areaId: row.areaId,
    title: row.title,
    startedAt: row.startedAt,
    plannedMinutes: row.plannedMinutes,
    endsAt: row.endsAt,
    endedAt: row.endedAt,
    outcome: row.outcome as Session['outcome'],
    timeUpAt: row.timeUpAt,
    untimed: row.untimed !== 0,
  }
}

/** The rotation's view of a task row. */
export const rotationTask = (row: TaskRow) => ({ ...row, stuck: row.stuck !== 0 })

// ---------------------------------------------------------------------------------------------
// Areas

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Area names compare by areaKey: "#home" finds "Home", "home-office" finds "Home Office". */
const sameName = (a: string, b: string) => areaKey(a) === areaKey(b)
/** Titles compare in any case, with their spaces trimmed and collapsed. */
const titleKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

export async function allAreas(ctx: PluginContext): Promise<AreaRow[]> {
  return await ctx.db.select().from(areas).orderBy(asc(areas.sort), asc(areas.name))
}

/** An area by its id, or by its name in any case. */
export async function findArea(ctx: PluginContext, ref: string): Promise<AreaRow | undefined> {
  const list = await allAreas(ctx)
  return list.find((a) => a.id === ref) ?? list.find((a) => sameName(a.name, ref))
}

/** The first colour no area has; once all are taken, they go round again. */
export function freeColor(taken: readonly string[]): AreaColor {
  return (
    AREA_COLORS.find((c) => !taken.includes(c)) ??
    AREA_COLORS[taken.length % AREA_COLORS.length] ??
    AREA_COLORS[0]
  )
}

/** An area by id or name; a name that is no area yet makes one, with a free colour. */
export async function resolveArea(
  ctx: PluginContext,
  ref: string,
  color?: AreaColor,
): Promise<AreaRow> {
  const list = await allAreas(ctx)
  const found = list.find((a) => a.id === ref) ?? list.find((a) => sameName(a.name, ref))
  if (found !== undefined) return found
  const name = ref.trim()
  if (name === '') throw new ActionError('blank_area', 'An area needs a name.')
  // An id that names no area (deleted since) never becomes an area called by that id.
  if (UUID.test(name)) throw new ActionError('unknown_area', 'That area no longer exists.', 404)
  if (list.length >= MAX_AREAS) {
    throw new ActionError('too_many_areas', `At most ${String(MAX_AREAS)} areas.`, 409)
  }
  const at = ctx.now().toISOString()
  const [row] = await ctx.db
    .insert(areas)
    .values({
      id: randomUUIDv7(),
      name,
      color: color ?? freeColor(list.map((a) => a.color)),
      sort: list.reduce((n, a) => Math.max(n, a.sort + 1), 0),
      minutes: null,
      createdAt: at,
      updatedAt: at,
    })
    .returning()
  if (row === undefined) throw new Error('the insert returned no row')
  ctx.log.info({ area: row.id }, 'area made')
  return row
}

/** Each area with how many open tasks it holds, in the owner's order. */
export async function areaList(ctx: PluginContext): Promise<Area[]> {
  const counts = await ctx.db
    .select({ areaId: tasks.areaId, n: sql<number>`count(*)` })
    .from(tasks)
    .where(eq(tasks.status, 'open'))
    .groupBy(tasks.areaId)
  const open = new Map(counts.map((c) => [c.areaId, c.n]))
  return (await allAreas(ctx)).map((a) => toArea(a, open.get(a.id) ?? 0))
}

export async function setArea(
  ctx: PluginContext,
  input: {
    area: string
    color?: AreaColor | undefined
    minutes?: number | null | undefined
    rename?: string | undefined
  },
): Promise<Area> {
  const row = await resolveArea(ctx, input.area, input.color)
  const rename = input.rename?.trim()
  if (rename !== undefined && rename !== '' && !sameName(rename, row.name)) {
    const clash = (await allAreas(ctx)).find((a) => a.id !== row.id && sameName(a.name, rename))
    if (clash !== undefined) {
      throw new ActionError('area_exists', `There is already an area called "${rename}".`, 409)
    }
  }
  const [saved] = await ctx.db
    .update(areas)
    .set({
      ...(input.color === undefined ? {} : { color: input.color }),
      ...(input.minutes === undefined ? {} : { minutes: input.minutes }),
      ...(rename === undefined || rename === '' ? {} : { name: rename }),
      updatedAt: ctx.now().toISOString(),
    })
    .where(eq(areas.id, row.id))
    .returning()
  if (saved === undefined) throw new ActionError('not_found', 'That area is gone.', 404)
  changed(ctx)
  const [count] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(tasks)
    .where(and(eq(tasks.areaId, saved.id), eq(tasks.status, 'open')))
  return toArea(saved, count?.n ?? 0)
}

/** Deletes an area; its tasks stay, in no area. */
export async function deleteArea(ctx: PluginContext, ref: string): Promise<boolean> {
  const row = await findArea(ctx, ref)
  if (row === undefined) return false
  const at = ctx.now().toISOString()
  await ctx.db.batch([
    ctx.db.update(tasks).set({ areaId: null, updatedAt: at }).where(eq(tasks.areaId, row.id)),
    ctx.db.delete(areas).where(eq(areas.id, row.id)),
  ])
  ctx.log.info({ area: row.id }, 'area deleted')
  changed(ctx)
  return true
}

// ---------------------------------------------------------------------------------------------
// Tasks

export async function taskById(ctx: PluginContext, id: string): Promise<TaskRow | undefined> {
  const [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, id))
  return row
}

export async function mustTask(ctx: PluginContext, id: string): Promise<TaskRow> {
  const row = await taskById(ctx, id)
  if (row === undefined) throw notFound()
  return row
}

/** Every open task, oldest first. */
export async function openTasks(ctx: PluginContext): Promise<TaskRow[]> {
  return await ctx.db
    .select()
    .from(tasks)
    .where(eq(tasks.status, 'open'))
    .orderBy(asc(tasks.createdAt), asc(tasks.id))
}

/** Open tasks and the ones done on `day` (the board's list). */
export async function boardTasks(ctx: PluginContext, day: string): Promise<TaskRow[]> {
  // A day in any time zone starts within a day of its UTC midnight: read from the day before.
  const from = `${addDays(day, -1)}T00:00:00.000Z`
  const rows = await ctx.db
    .select()
    .from(tasks)
    .where(or(eq(tasks.status, 'open'), and(eq(tasks.status, 'done'), gte(tasks.doneAt, from))))
    .orderBy(asc(tasks.createdAt), asc(tasks.id))
  return rows.filter((r) => r.status === 'open' || doneOn(ctx, r, day))
}

const doneOn = (ctx: PluginContext, r: TaskRow, day: string) =>
  r.doneAt !== null && ctx.dayOf(new Date(r.doneAt)) === day

/** How many tasks were marked done on `day`. */
export async function doneCount(ctx: PluginContext, day: string): Promise<number> {
  const from = `${addDays(day, -1)}T00:00:00.000Z`
  const to = `${addDays(day, 2)}T00:00:00.000Z`
  const rows = await ctx.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.status, 'done'), gte(tasks.doneAt, from), lt(tasks.doneAt, to)))
  return rows.filter((r) => doneOn(ctx, r, day)).length
}

/** An open task with this title, in any case. */
export async function openTaskByTitle(
  ctx: PluginContext,
  title: string,
): Promise<TaskRow | undefined> {
  return (await openTasks(ctx)).find((t) => titleKey(t.title) === titleKey(title))
}

export interface NewTask {
  title: string
  area?: string | null | undefined
  minutes?: number | null | undefined
  note?: string | undefined
  repeatDays?: number | null | undefined
  notBefore?: string | null | undefined
}

function cleanTitle(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim()
  if (t === '') throw new ActionError('blank_title', 'A task needs a few words.')
  return t
}

async function areaIdOf(ctx: PluginContext, ref: string | null | undefined) {
  return ref === undefined || ref === null || ref.trim() === ''
    ? null
    : (await resolveArea(ctx, ref)).id
}

const hasArea = (ref: string | null | undefined) =>
  ref !== undefined && ref !== null && ref.trim() !== ''

/**
 * The category of a new task that named none: "Other", made the first time. Null only when the
 * areas are full and none is called Other, so adding a task never fails over its category.
 */
async function otherAreaId(ctx: PluginContext): Promise<string | null> {
  const list = await allAreas(ctx)
  const found = list.find((a) => sameName(a.name, DEFAULT_AREA_NAME))
  if (found !== undefined) return found.id
  return list.length >= MAX_AREAS ? null : (await resolveArea(ctx, DEFAULT_AREA_NAME)).id
}

/** Adds tasks in one batch, in the order given (each a millisecond apart, so the order holds). */
export async function addTasks(
  ctx: PluginContext,
  list: readonly NewTask[],
  source: TaskSource,
): Promise<TaskRow[]> {
  const now = ctx.now().getTime()
  const rows: TaskRow[] = []
  for (const [i, t] of list.entries()) {
    const at = new Date(now + i).toISOString()
    rows.push({
      id: randomUUIDv7(),
      title: cleanTitle(t.title),
      areaId: hasArea(t.area) ? await areaIdOf(ctx, t.area) : await otherAreaId(ctx),
      minutes: t.minutes ?? null,
      note: t.note?.trim() ?? '',
      repeatDays: t.repeatDays ?? null,
      notBefore: t.notBefore ?? null,
      status: 'open',
      notNowOn: null,
      notNowCount: 0,
      skipDays: 0,
      stuck: 0,
      source,
      createdAt: at,
      updatedAt: at,
      doneAt: null,
      droppedAt: null,
    })
  }
  const [first, ...rest] = rows.map((r) => ctx.db.insert(tasks).values(r))
  if (first === undefined) return []
  await ctx.db.batch([first, ...rest])
  const at = ctx.now().toISOString()
  for (const r of rows) ctx.emit(added, { taskId: r.id, areaId: r.areaId, at })
  ctx.log.info({ tasks: rows.length, source }, 'tasks added')
  changed(ctx)
  return rows
}

export async function addTask(
  ctx: PluginContext,
  input: NewTask,
  source: TaskSource,
): Promise<TaskRow> {
  const [row] = await addTasks(ctx, [input], source)
  if (row === undefined) throw new Error('no task added')
  return row
}

async function save(ctx: PluginContext, id: string, set: Partial<TaskRow>): Promise<TaskRow> {
  const [row] = await ctx.db
    .update(tasks)
    .set({ ...set, updatedAt: ctx.now().toISOString() })
    .where(eq(tasks.id, id))
    .returning()
  if (row === undefined) throw notFound()
  changed(ctx)
  return row
}

export async function changeTask(
  ctx: PluginContext,
  id: string,
  patch: Omit<NewTask, 'title'> & { title?: string | undefined },
): Promise<TaskRow> {
  await mustTask(ctx, id)
  return await save(ctx, id, {
    ...(patch.title === undefined ? {} : { title: cleanTitle(patch.title) }),
    ...(patch.area === undefined ? {} : { areaId: await areaIdOf(ctx, patch.area) }),
    ...(patch.minutes === undefined ? {} : { minutes: patch.minutes }),
    ...(patch.note === undefined ? {} : { note: patch.note.trim() }),
    ...(patch.repeatDays === undefined ? {} : { repeatDays: patch.repeatDays }),
    ...(patch.notBefore === undefined ? {} : { notBefore: patch.notBefore }),
  })
}

/**
 * Marks a task done. A repeating chore comes back as a new open task resting until its interval
 * has passed. Done twice is done once: the second answers the task with no repeat.
 */
export async function completeTask(
  ctx: PluginContext,
  id: string,
): Promise<{ task: TaskRow; repeat: TaskRow | null }> {
  const row = await mustTask(ctx, id)
  if (row.status === 'done') return { task: row, repeat: null }
  if (row.status === 'dropped') throw notOpen()
  const at = ctx.now().toISOString()
  const repeat: TaskRow | null =
    row.repeatDays === null
      ? null
      : {
          ...row,
          id: randomUUIDv7(),
          status: 'open',
          notBefore: addDays(ctx.dayOf(), row.repeatDays),
          notNowOn: null,
          notNowCount: 0,
          skipDays: 0,
          stuck: 0,
          createdAt: at,
          updatedAt: at,
          doneAt: null,
        }
  const done = ctx.db
    .update(tasks)
    .set({ status: 'done', doneAt: at, updatedAt: at })
    .where(and(eq(tasks.id, id), eq(tasks.status, 'open')))
    .returning()
  const [first] =
    repeat === null
      ? await ctx.db.batch([done])
      : await ctx.db.batch([done, ctx.db.insert(tasks).values(repeat)])
  const saved = Array.isArray(first) ? first[0] : undefined
  if (saved === undefined) {
    // Marked done meanwhile: its repeat came with that, so this one goes.
    if (repeat !== null) await ctx.db.delete(tasks).where(eq(tasks.id, repeat.id))
    return { task: await mustTask(ctx, id), repeat: null }
  }
  ctx.emit(taskDone, { taskId: saved.id, areaId: saved.areaId, at })
  if (repeat !== null) ctx.emit(added, { taskId: repeat.id, areaId: repeat.areaId, at })
  ctx.log.info({ task: saved.id, repeat: repeat !== null }, 'task done')
  changed(ctx)
  return { task: saved, repeat }
}

export async function reopenTask(ctx: PluginContext, id: string): Promise<TaskRow> {
  const row = await mustTask(ctx, id)
  // A repeat chore's done made its next copy at the same moment: take it back, or two open
  // copies of the chore would sit on the list.
  if (row.repeatDays !== null && row.doneAt !== null) {
    await ctx.db
      .delete(tasks)
      .where(
        and(eq(tasks.status, 'open'), eq(tasks.createdAt, row.doneAt), eq(tasks.title, row.title)),
      )
  }
  return await save(ctx, id, { status: 'open', doneAt: null, droppedAt: null })
}

/**
 * "Not today": rests a task until a later day, tomorrow by default. A stuck task parked this way
 * leaves the Stuck shelf with a fresh start.
 */
export async function snoozeTask(ctx: PluginContext, id: string, until?: string): Promise<TaskRow> {
  const row = await mustTask(ctx, id)
  const today = ctx.dayOf()
  const day = until ?? addDays(today, 1)
  if (day <= today) throw new ActionError('bad_day', 'Pick a day after today.')
  return await save(ctx, id, {
    notBefore: day,
    ...(row.stuck === 0 ? {} : { stuck: 0, skipDays: 0 }),
  })
}

/** "Not now" (rotation.ts has the rules). */
export async function skipTask(ctx: PluginContext, id: string): Promise<TaskRow> {
  const row = await mustTask(ctx, id)
  if (row.status !== 'open') throw notOpen()
  const today = ctx.dayOf()
  const next = notNow({ ...row, stuck: row.stuck !== 0 }, today, addDays(today, 1))
  ctx.log.info({ task: row.id, stuck: next.stuck }, 'task put off')
  return await save(ctx, id, { ...next, stuck: next.stuck ? 1 : 0 })
}

/**
 * Takes a task off the list. An open one is kept as dropped, so the history shows what was let
 * go and reopen can put it back; one already done or dropped is deleted from the history.
 */
export async function dropTask(ctx: PluginContext, id: string): Promise<boolean> {
  const at = ctx.now().toISOString()
  const dropped = await ctx.db
    .update(tasks)
    .set({ status: 'dropped', droppedAt: at, stuck: 0, updatedAt: at })
    .where(and(eq(tasks.id, id), eq(tasks.status, 'open')))
    .returning({ id: tasks.id })
  if (dropped.length === 0) {
    const gone = await ctx.db.delete(tasks).where(eq(tasks.id, id)).returning({ id: tasks.id })
    if (gone.length === 0) return false
  }
  ctx.log.info({ task: id, kept: dropped.length > 0 }, 'task dropped')
  changed(ctx)
  return true
}

// ---------------------------------------------------------------------------------------------
// Blocks and days

/** The running block, if any: one at most. */
export async function runningRow(ctx: PluginContext): Promise<SessionRow | undefined> {
  const [row] = await ctx.db
    .select()
    .from(sessions)
    .where(isNull(sessions.endedAt))
    .orderBy(desc(sessions.startedAt))
    .limit(1)
  return row
}

export async function sessionById(ctx: PluginContext, id: string): Promise<SessionRow | undefined> {
  const [row] = await ctx.db.select().from(sessions).where(eq(sessions.id, id))
  return row
}

/** The blocks started on `day`, in order. */
export async function sessionsOn(ctx: PluginContext, day: string): Promise<SessionRow[]> {
  return await ctx.db
    .select()
    .from(sessions)
    .where(eq(sessions.day, day))
    .orderBy(asc(sessions.startedAt), asc(sessions.id))
}

/** The last ended block, for the "next up" alert it may have left. */
export async function lastEnded(ctx: PluginContext): Promise<SessionRow | undefined> {
  const [row] = await ctx.db
    .select()
    .from(sessions)
    .where(sql`${sessions.endedAt} is not null`)
    .orderBy(desc(sessions.endedAt))
    .limit(1)
  return row
}

/** Each area's last day with a work block before `day`. */
export async function lastDayBefore(ctx: PluginContext, day: string): Promise<Map<string, string>> {
  const rows = await ctx.db
    .select({ areaId: sessions.areaId, day: max(sessions.day) })
    .from(sessions)
    .where(and(eq(sessions.kind, 'work'), lt(sessions.day, day)))
    .groupBy(sessions.areaId)
  const out = new Map<string, string>()
  for (const r of rows) if (r.areaId !== null && r.day !== null) out.set(r.areaId, r.day)
  return out
}

export async function dayRow(ctx: PluginContext, day: string): Promise<DayRow | undefined> {
  const [row] = await ctx.db.select().from(days).where(eq(days.day, day))
  return row
}

/** Writes today's row: its lanes, or whether it is closed out. */
export async function putDay(
  ctx: PluginContext,
  day: string,
  set: { lanes?: string | null; closedAt?: string | null },
): Promise<void> {
  const at = ctx.now().toISOString()
  await ctx.db
    .insert(days)
    .values({
      day,
      lanes: set.lanes ?? null,
      closedAt: set.closedAt ?? null,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoUpdate({ target: days.day, set: { ...set, updatedAt: at } })
}

/** The owner's lanes for a day, as stored; null when the rotation picks. */
export function ownerLanes(row: DayRow | undefined): string[] | null {
  if (row?.lanes == null) return null
  try {
    const value: unknown = JSON.parse(row.lanes)
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null
  } catch {
    return null
  }
}
