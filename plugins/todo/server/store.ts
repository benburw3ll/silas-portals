// To-do's rows: areas, tasks, timed blocks and days, read and written through ctx.db only. Every
// change emits todo.updated for the widget, and the named events carry ids and times only.
// Ids are UUIDv7 (ADR-0020); times come from ctx.now(), days from ctx.dayOf().
// Every open task is on a day or in the Backlog (day null, ADR-0055); carried is read, never
// written: nothing moves a task but the owner's press or words.
import { ActionError, type PluginContext, uuidv7 } from '@silas/sdk'
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm'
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
  type Settings,
  type Task,
  type Weekday,
} from '../contract.ts'
import { areaKey } from '../quick.ts'
import { blockMinutesFor } from './rotation.ts'
import { areas, days, rooms, sessions, tasks } from './schema.ts'
import { getSettings } from './settings.ts'
import { addDays, nextWeekday, weekdaysOf, weekdaysToText } from './time.ts'
import { dayOfTime, keepDays } from './timeline.ts'

export type AreaRow = typeof areas.$inferSelect
export type TaskRow = typeof tasks.$inferSelect
export type SessionRow = typeof sessions.$inferSelect
export type DayRow = typeof days.$inferSelect
export type RoomRow = typeof rooms.$inferSelect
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
const pastDay = () =>
  new ActionError('bad_day', 'Pick today or a day to come, or the Backlog (day null).')

// ---------------------------------------------------------------------------------------------
// Shapes

/** What a task's shape reads besides its row: the owner's day and the timer lengths. */
export interface TaskView {
  today: string
  /** Each area's own block length; null takes the owner's default. */
  areaMinutes: ReadonlyMap<string, number | null>
  /** The owner's default block. */
  blockMinutes: number
}

export function viewOf(
  today: string,
  areaRows: readonly AreaRow[],
  settings: Pick<Settings, 'blockMinutes'>,
): TaskView {
  return {
    today,
    areaMinutes: new Map(areaRows.map((a) => [a.id, a.minutes])),
    blockMinutes: settings.blockMinutes,
  }
}

/** The view for now: today, the areas and the owner's settings, read once. */
export async function taskView(ctx: PluginContext): Promise<TaskView> {
  return viewOf(ctx.dayOf(), await allAreas(ctx), await getSettings(ctx))
}

/** The id a chore keeps across its copies; a row from before it was kept reads as its own id. */
export const choreOf = (row: Pick<TaskRow, 'id' | 'choreId'>): string => row.choreId ?? row.id

/** A chore that comes back once done: every few days, or on weekdays. */
export const repeats = (row: Pick<TaskRow, 'repeatDays' | 'repeatOn'>): boolean =>
  row.repeatDays !== null || row.repeatOn !== null

/** A call that gives both kinds of repeat: a task comes back by days or on weekdays, not both. */
const bothRepeats = () =>
  new ActionError(
    'repeat_both',
    'A task repeats every few days (repeatDays) or on weekdays (repeatOn), not both. Give one.',
  )

/** Refuses a call that sets both kinds of repeat to a value; a null beside one only clears. */
function oneRepeat(t: {
  repeatDays?: number | null | undefined
  repeatOn?: readonly Weekday[] | null | undefined
}): void {
  if (t.repeatDays != null && t.repeatOn != null) throw bothRepeats()
}

export function toTask(row: TaskRow, view: TaskView): Task {
  const status = row.status === 'done' ? 'done' : row.status === 'dropped' ? 'dropped' : 'open'
  return {
    id: row.id,
    title: row.title,
    areaId: row.areaId,
    roomId: row.roomId,
    minutes: row.minutes,
    note: row.note,
    repeatDays: row.repeatDays,
    repeatOn: weekdaysOf(row.repeatOn),
    choreId: choreOf(row),
    day: row.day,
    carried: status === 'open' && row.day !== null && row.day < view.today,
    blockMinutes: blockMinutesFor(
      row.minutes,
      row.areaId === null ? null : view.areaMinutes.get(row.areaId),
      view.blockMinutes,
    ),
    status,
    notNowToday: row.notNowOn === view.today,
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
    pausedAt: row.pausedAt,
  }
}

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

const unknownArea = () => new ActionError('unknown_area', 'That area no longer exists.', 404)
const tooManyAreas = () =>
  new ActionError('too_many_areas', `At most ${String(MAX_AREAS)} areas.`, 409)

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
  if (UUID.test(name)) throw unknownArea()
  if (list.length >= MAX_AREAS) throw tooManyAreas()
  const at = ctx.now().toISOString()
  const [row] = await ctx.db
    .insert(areas)
    .values({
      id: uuidv7(),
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
// Rooms (rooms.ts has their numbers, the set-up and the cue)

/** The rooms, in the owner's order. */
export async function allRooms(ctx: PluginContext): Promise<RoomRow[]> {
  return await ctx.db.select().from(rooms).orderBy(asc(rooms.sort), asc(rooms.id))
}

/** A room by its id, or by its name with case and spacing ignored ("example-room" finds "Example Room"). */
export function findRoomIn(list: readonly RoomRow[], ref: string): RoomRow | undefined {
  return list.find((r) => r.id === ref) ?? list.find((r) => sameName(r.name, ref))
}

/** A name that is not one of the rooms: refused, never made (the list is the owner's). */
export const unknownRoom = () =>
  new ActionError(
    'unknown_room',
    'That is not one of the rooms. Read todo_rooms for their names; only setting up the rooms (todo_setRooms) adds one.',
    404,
  )

/** A task's room from a reference: null takes it out of its room; a name not a room is refused. */
export function roomIdIn(list: readonly RoomRow[], ref: string | null): string | null {
  if (ref === null) return null
  const found = findRoomIn(list, ref.trim())
  if (found === undefined) throw unknownRoom()
  return found.id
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

/**
 * Every open task (on any day, and the Backlog's) and the ones done on `day` (the board's list).
 * Done goes by when it was done, whatever day it was planned for.
 */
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

/** The tasks done on the owner days `from` to `to`, each day's in the order they were done. */
export async function doneBetween(
  ctx: PluginContext,
  from: string,
  to: string,
): Promise<Map<string, TaskRow[]>> {
  const rows = await ctx.db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.status, 'done'),
        gte(tasks.doneAt, `${addDays(from, -1)}T00:00:00.000Z`),
        lt(tasks.doneAt, `${addDays(to, 2)}T00:00:00.000Z`),
      ),
    )
    .orderBy(asc(tasks.doneAt), asc(tasks.id))
  const out = new Map<string, TaskRow[]>()
  for (const r of rows) {
    if (r.doneAt === null) continue
    const d = ctx.dayOf(new Date(r.doneAt))
    if (d < from || d > to) continue
    out.set(d, [...(out.get(d) ?? []), r])
  }
  return out
}

/** How many tasks were marked done on `day`. */
export async function doneCount(ctx: PluginContext, day: string): Promise<number> {
  return (await doneBetween(ctx, day, day)).get(day)?.length ?? 0
}

/** An open task with this title, in any case. */
export async function openTaskByTitle(
  ctx: PluginContext,
  title: string,
): Promise<TaskRow | undefined> {
  return (await openTasks(ctx)).find((t) => titleKey(t.title) === titleKey(title))
}

/** Another open task has that title: putting one back or renaming one makes no copy (#1095). */
const alreadyOpen = () =>
  new ActionError('already_open', 'A task with that title is already on the list.', 409)

/**
 * Refuses when an open task other than `id` has this title, compared as the add path compares
 * (any case or spacing). `skip` passes over a row that is about to go. Logs hold ids only.
 */
async function refuseOpenCopy(
  ctx: PluginContext,
  id: string,
  title: string,
  skip: (t: TaskRow) => boolean = () => false,
): Promise<void> {
  const key = titleKey(title)
  const copy = (await openTasks(ctx)).find(
    (t) => t.id !== id && !skip(t) && titleKey(t.title) === key,
  )
  if (copy === undefined) return
  ctx.log.info({ task: id, open: copy.id }, 'already open')
  throw alreadyOpen()
}

export interface NewTask {
  title: string
  area?: string | null | undefined
  minutes?: number | null | undefined
  note?: string | undefined
  repeatDays?: number | null | undefined
  /** The weekdays it comes back on; never with a `repeatDays` number. */
  repeatOn?: readonly Weekday[] | null | undefined
  /**
   * The day it is planned for; null is the Backlog; not given is today, or for a chore on
   * weekdays the first of them from today.
   */
  day?: string | null | undefined
  /** Its room, by name or id; null or not given is no room. A name not a room is refused. */
  room?: string | null | undefined
}

/** A new task with its room found and its day settled (null is the Backlog). */
type Placed = NewTask & { roomId: string | null; day: string | null }

/** A new task's day when none is given: today, or a chore on weekdays the first of them from today. */
const firstDay = (t: Pick<NewTask, 'repeatOn'>, today: string): string =>
  t.repeatOn == null || t.repeatOn.length === 0 ? today : nextWeekday(t.repeatOn, today, true)

/** A day the owner plans a task for: today or later, or null for the Backlog. */
export function planDay(day: string | null, today: string): string | null {
  if (day !== null && day < today) throw pastDay()
  return day
}

/**
 * Characters that show nothing and that `\s` doesn't match (#1207): zero-width space, non-joiner
 * and joiner, and the word joiner; U+FEFF is matched by `\s` already, and is here for clarity.
 */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g

/**
 * A title with its spaces collapsed. One of only spaces or invisible characters is refused; the
 * invisible ones in a title with words stay, as a joiner inside an emoji is one of them.
 */
function cleanTitle(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim()
  if (t.replace(INVISIBLE, '').trim() === '') {
    throw new ActionError('blank_title', 'A task needs a few words.')
  }
  return t
}

async function areaIdOf(ctx: PluginContext, ref: string | null | undefined) {
  return ref === undefined || ref === null || ref.trim() === ''
    ? null
    : (await resolveArea(ctx, ref)).id
}

const hasArea = (ref: string | null | undefined): ref is string =>
  ref !== undefined && ref !== null && ref.trim() !== ''

/**
 * Refuses a list whose named categories can't all be had, before any is made (#1113): an id that
 * names no area, or more new names than there is room for. resolveArea would refuse the same one
 * later, after an earlier task's new category was already saved.
 */
async function checkAreas(ctx: PluginContext, list: readonly NewTask[]): Promise<void> {
  const refs = list.map((t) => t.area).filter(hasArea)
  if (refs.length === 0) return
  const known = await allAreas(ctx)
  const fresh = new Set<string>()
  for (const ref of refs) {
    if (known.some((a) => a.id === ref || sameName(a.name, ref))) continue
    if (UUID.test(ref.trim())) throw unknownArea()
    fresh.add(areaKey(ref))
  }
  if (known.length + fresh.size > MAX_AREAS) throw tooManyAreas()
}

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

/** What an add did: the rows it added, and the open tasks that already had those titles. */
export interface Added {
  added: TaskRow[]
  /** Open tasks with a title asked for again: nothing was added for them, nothing changed. */
  already: TaskRow[]
}

/**
 * Adds tasks in one batch, in the order given (each a millisecond apart, so the order holds). No
 * silent copies (#1095): a title an open task already has (any case or spacing) adds nothing and
 * comes back in `already`, and a title twice in the list is added once. Logs hold counts only.
 * A refused add writes nothing: every day, room and named category is checked before a category
 * is made.
 */
export async function addTasks(
  ctx: PluginContext,
  list: readonly NewTask[],
  source: TaskSource,
): Promise<Added> {
  // A room that is not one, a day gone by, or both kinds of repeat, is refused before anything is
  // added or answered as already on the list, the copies included.
  const today = ctx.dayOf()
  for (const t of list) oneRepeat(t)
  const roomList = list.some((t) => t.room != null) ? await allRooms(ctx) : []
  const placed: Placed[] = list.map((t) => ({
    ...t,
    roomId: roomIdIn(roomList, t.room ?? null),
    day: t.day === undefined ? firstDay(t, today) : planDay(t.day, today),
  }))
  const open = new Map((await openTasks(ctx)).map((t) => [titleKey(t.title), t]))
  const fresh: Placed[] = []
  const already: TaskRow[] = []
  const seen = new Set<string>()
  for (const t of placed) {
    const key = titleKey(cleanTitle(t.title))
    const found = open.get(key)
    if (found !== undefined) {
      if (!already.includes(found)) already.push(found)
    } else if (!seen.has(key)) {
      seen.add(key)
      fresh.push(t)
    }
  }
  // Every category the new ones name can be had, or nothing is made (#1113).
  await checkAreas(ctx, fresh)
  if (already.length > 0) ctx.log.info({ already: already.length, source }, 'already on the list')
  return { added: await insertTasks(ctx, fresh, source), already }
}

/** One add: the new task, or the open one that already has its title (`already` true). */
export async function addTask(
  ctx: PluginContext,
  input: NewTask,
  source: TaskSource,
): Promise<{ task: TaskRow; already: boolean }> {
  const { added: rows, already } = await addTasks(ctx, [input], source)
  const task = rows[0] ?? already[0]
  if (task === undefined) throw new Error('no task added')
  return { task, already: rows.length === 0 }
}

async function insertTasks(
  ctx: PluginContext,
  list: readonly Placed[],
  source: TaskSource,
): Promise<TaskRow[]> {
  const now = ctx.now().getTime()
  // The named categories first (checkAreas made sure each can be had), then "Other" for the
  // rest, which never refuses: "Other" can't take the room a named one needed.
  const named = new Map<string, string | null>()
  for (const t of list) {
    if (hasArea(t.area) && !named.has(t.area)) named.set(t.area, await areaIdOf(ctx, t.area))
  }
  const other = list.some((t) => !hasArea(t.area)) ? await otherAreaId(ctx) : null
  const rows: TaskRow[] = []
  for (const [i, t] of list.entries()) {
    const at = new Date(now + i).toISOString()
    const id = uuidv7()
    rows.push({
      id,
      title: cleanTitle(t.title),
      areaId: hasArea(t.area) ? (named.get(t.area) ?? null) : other,
      roomId: t.roomId,
      minutes: t.minutes ?? null,
      note: t.note?.trim() ?? '',
      repeatDays: t.repeatDays ?? null,
      repeatOn: t.repeatOn == null ? null : weekdaysToText(t.repeatOn),
      choreId: id,
      day: t.day,
      status: 'open',
      notNowOn: null,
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
  // A new category name is saved at once, so everything that can refuse comes first: a refused
  // change writes nothing.
  oneRepeat(patch)
  const title = patch.title === undefined ? undefined : cleanTitle(patch.title)
  if (title !== undefined) await refuseOpenCopy(ctx, id, title)
  const day = patch.day === undefined ? undefined : planDay(patch.day, ctx.dayOf())
  const roomId = patch.room === undefined ? undefined : roomIdIn(await allRooms(ctx), patch.room)
  const areaId = patch.area === undefined ? undefined : await areaIdOf(ctx, patch.area)
  return await save(ctx, id, {
    ...(title === undefined ? {} : { title }),
    ...(areaId === undefined ? {} : { areaId }),
    ...(patch.minutes === undefined ? {} : { minutes: patch.minutes }),
    ...(patch.note === undefined ? {} : { note: patch.note.trim() }),
    ...repeatPatch(patch),
    ...(day === undefined ? {} : { day }),
    ...(roomId === undefined ? {} : { roomId }),
  })
}

/**
 * The repeat columns a change writes: setting one kind clears the other, and a null clears only
 * its own. Nothing when the change names neither.
 */
function repeatPatch(patch: Pick<NewTask, 'repeatDays' | 'repeatOn'>): Partial<TaskRow> {
  const { repeatDays, repeatOn } = patch
  if (repeatOn != null) return { repeatOn: weekdaysToText(repeatOn), repeatDays: null }
  if (repeatDays != null) return { repeatDays, repeatOn: null }
  return {
    ...(repeatDays === undefined ? {} : { repeatDays }),
    ...(repeatOn === undefined ? {} : { repeatOn }),
  }
}

/**
 * The day a repeating chore's next copy is planned for: its interval after today, or the first of
 * its weekdays after the later of its own day and today (one done early still skips its own day).
 */
function nextCopyDay(row: TaskRow, today: string): string {
  const on = weekdaysOf(row.repeatOn)
  if (on !== null)
    return nextWeekday(on, row.day !== null && row.day > today ? row.day : today, false)
  return addDays(today, row.repeatDays ?? 1)
}

/**
 * Marks a task done. A repeating chore comes back as a new open task, with the same chore id,
 * planned for the day its interval or its next weekday brings. Done twice is done once: the
 * second answers the task with no repeat.
 */
export async function completeTask(
  ctx: PluginContext,
  id: string,
): Promise<{ task: TaskRow; repeat: TaskRow | null }> {
  const row = await mustTask(ctx, id)
  if (row.status === 'done') return { task: row, repeat: null }
  if (row.status === 'dropped') throw notOpen()
  const at = ctx.now().toISOString()
  const repeat: TaskRow | null = !repeats(row)
    ? null
    : {
        ...row,
        id: uuidv7(),
        choreId: choreOf(row),
        status: 'open',
        day: nextCopyDay(row, ctx.dayOf()),
        notNowOn: null,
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
  ctx.emit(taskDone, {
    taskId: saved.id,
    areaId: saved.areaId,
    roomId: saved.roomId,
    choreId: choreOf(saved),
    at,
  })
  if (repeat !== null) ctx.emit(added, { taskId: repeat.id, areaId: repeat.areaId, at })
  ctx.log.info({ task: saved.id, repeat: repeat !== null }, 'task done')
  changed(ctx)
  // The day's count on the shared timeline (#105): never fails the done.
  await keepDays(ctx, [dayOfTime(ctx, at)])
  return { task: saved, repeat }
}

export async function reopenTask(ctx: PluginContext, id: string): Promise<TaskRow> {
  const row = await mustTask(ctx, id)
  // A repeat chore's done made its next copy at the same moment: take it back, or two open
  // copies of the chore would sit on the list.
  const repeatCopy = (t: TaskRow) =>
    repeats(row) && row.doneAt !== null && t.createdAt === row.doneAt && t.title === row.title
  // Any other open task with its title refuses the put-back, before anything is written.
  if (row.status !== 'open') await refuseOpenCopy(ctx, id, row.title, repeatCopy)
  if (repeats(row) && row.doneAt !== null) {
    await ctx.db
      .delete(tasks)
      .where(
        and(eq(tasks.status, 'open'), eq(tasks.createdAt, row.doneAt), eq(tasks.title, row.title)),
      )
  }
  // The owner just touched it: one whose day has passed comes back on today, not carried; any
  // other keeps its day, or the Backlog.
  const today = ctx.dayOf()
  const saved = await save(ctx, id, {
    status: 'open',
    doneAt: null,
    droppedAt: null,
    ...(row.day !== null && row.day < today ? { day: today } : {}),
  })
  // A done task put back lowers the day it was done on (#105).
  if (row.status === 'done') await keepDays(ctx, [dayOfTime(ctx, row.doneAt)])
  return saved
}

/**
 * "Move to a day": an open task planned for another day, tomorrow when none is given, or put in
 * the Backlog (null). No penalty, nothing counted.
 */
export async function planTask(
  ctx: PluginContext,
  id: string,
  day: string | null | undefined,
): Promise<TaskRow> {
  const row = await mustTask(ctx, id)
  if (row.status !== 'open') throw notOpen()
  const today = ctx.dayOf()
  const planned = day === undefined ? addDays(today, 1) : planDay(day, today)
  ctx.log.info({ task: row.id, backlog: planned === null }, 'task planned')
  return await save(ctx, id, { day: planned })
}

/**
 * Settles the carried tasks (open, planned for a day before today), all of them or the ones in
 * `ids`: keep puts them on today, backlog in the Backlog. Any other task named is left alone.
 * One statement, so a task done or moved meanwhile is never touched. Answers how many moved.
 */
export async function settleCarried(
  ctx: PluginContext,
  choice: 'keep' | 'backlog',
  ids?: readonly string[],
): Promise<number> {
  const today = ctx.dayOf()
  const moved = await ctx.db
    .update(tasks)
    .set({ day: choice === 'keep' ? today : null, updatedAt: ctx.now().toISOString() })
    .where(
      and(
        eq(tasks.status, 'open'),
        isNotNull(tasks.day),
        lt(tasks.day, today),
        ...(ids === undefined ? [] : [inArray(tasks.id, [...ids])]),
      ),
    )
    .returning({ id: tasks.id })
  ctx.log.info({ settled: moved.length, choice }, 'carried settled')
  if (moved.length > 0) changed(ctx)
  return moved.length
}

/** "Not now": last in today's order for the rest of today, and nothing else changes. */
export async function skipTask(ctx: PluginContext, id: string): Promise<TaskRow> {
  const row = await mustTask(ctx, id)
  if (row.status !== 'open') throw notOpen()
  ctx.log.info({ task: row.id }, 'task put off')
  return await save(ctx, id, { notNowOn: ctx.dayOf() })
}

/** How long a drop answers a second remove as the same one: a retry or a second press. */
const DROP_AGAIN_MS = 60_000

/**
 * Takes a task off the list. An open one is kept as dropped, so the history shows what was let
 * go and reopen can put it back; one already done or dropped is deleted from the history. A
 * remove sent again within a minute of the drop answers as the first did and keeps the task.
 */
export async function dropTask(ctx: PluginContext, id: string): Promise<boolean> {
  const now = ctx.now()
  const at = now.toISOString()
  const dropped = await ctx.db
    .update(tasks)
    .set({ status: 'dropped', droppedAt: at, updatedAt: at })
    .where(and(eq(tasks.id, id), eq(tasks.status, 'open')))
    .returning({ id: tasks.id })
  if (dropped.length === 0) {
    const since = new Date(now.getTime() - DROP_AGAIN_MS).toISOString()
    const [again] = await ctx.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.status, 'dropped'), gt(tasks.droppedAt, since)))
    if (again !== undefined) return true
    const gone = await ctx.db
      .delete(tasks)
      .where(eq(tasks.id, id))
      .returning({ id: tasks.id, doneAt: tasks.doneAt })
    if (gone.length === 0) return false
    // A done task deleted from the history lowers the day it was done on (#105).
    await keepDays(
      ctx,
      gone.map((r) => dayOfTime(ctx, r.doneAt)),
    )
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

export async function dayRow(ctx: PluginContext, day: string): Promise<DayRow | undefined> {
  const [row] = await ctx.db.select().from(days).where(eq(days.day, day))
  return row
}

/** Writes a day's row: whether it is closed out. */
export async function putDay(
  ctx: PluginContext,
  day: string,
  set: { closedAt: string | null },
): Promise<void> {
  const at = ctx.now().toISOString()
  await ctx.db
    .insert(days)
    .values({ day, closedAt: set.closedAt, createdAt: at, updatedAt: at })
    .onConflictDoUpdate({ target: days.day, set: { ...set, updatedAt: at } })
}
