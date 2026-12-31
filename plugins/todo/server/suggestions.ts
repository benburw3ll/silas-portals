// A photo's list (ADR-0057): what Claude made of a photo, stored in todo_suggestions, then worked
// out by talking (todo.suggestion, todo.suggestionEdit) or in the widget, and added only on the
// owner's OK (todo.suggestionAdd, the Telegram buttons, the widget's rows and buttons), all of it
// or a few numbers at a time. No AI anywhere here, so Silas may call these as tools (#138). Each
// task keeps its number for the list's whole life: a dropped or added number is never given again
// (next_n). Logs hold ids and counts, never a title.
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, desc, eq, gte, isNull } from 'drizzle-orm'
import { z } from 'zod'
import {
  MAX_SUGGESTED_TASKS,
  MAX_TITLE_CHARS,
  SUGGESTION_OPEN_HOURS,
  SuggestedTask,
  type PhotoAdvice,
} from '../contract.ts'
import { roomPhotos, suggestions } from './schema.ts'
import { cutLine } from './smarts-util.ts'
import {
  addTasks,
  allAreas,
  allRooms,
  changed,
  findArea,
  roomIdIn,
  type Added,
  type RoomRow,
} from './store.ts'

const MAX_TIPS = 3

/** A stored list, with what the tools need besides the contract's shape. */
export interface StoredSuggestion extends PhotoAdvice {
  closedAt: string | null
  /** The number the next task added gets. */
  nextN: number
}

export type SuggestionRow = typeof suggestions.$inferSelect

const StoredTips = z.array(z.string())
/** A task as stored: one from before numbers were kept has none. */
const StoredTasks = z.array(SuggestedTask.extend({ n: z.int().min(1).optional() }))

const parsed = <T>(schema: z.ZodType<T>, text: string, fallback: T): T => {
  try {
    const out = schema.safeParse(JSON.parse(text))
    return out.success ? out.data : fallback
  } catch {
    return fallback
  }
}

/** The stored tasks, each with its number: an old row's are numbered by their place, from 1. */
export function storedTasks(text: string): SuggestedTask[] {
  return parsed(StoredTasks, text, [])
    .slice(0, MAX_SUGGESTED_TASKS)
    .map((t, i) => ({ n: t.n ?? i + 1, title: t.title, minutes: t.minutes, areaId: t.areaId }))
}

function toStored(row: SuggestionRow, rooms: readonly RoomRow[]): StoredSuggestion {
  const tasks = storedTasks(row.tasks)
  const room = rooms.find((r) => r.id === row.roomId)
  return {
    id: row.id,
    at: row.createdAt,
    summary: row.summary,
    tips: parsed(StoredTips, row.tips, []).slice(0, MAX_TIPS),
    tasks,
    photoId: row.photoId,
    // A room removed since: the list is in no room.
    roomId: room?.id ?? null,
    roomName: room?.name ?? null,
    addedAt: row.addedAt,
    closedAt: row.closedAt,
    nextN: row.nextN ?? tasks.reduce((n, t) => Math.max(n, t.n + 1), 1),
  }
}

/** The contract's shape of a stored list. */
export const toAdvice = (s: StoredSuggestion): PhotoAdvice => ({
  id: s.id,
  at: s.at,
  summary: s.summary,
  tips: s.tips,
  tasks: s.tasks,
  photoId: s.photoId,
  roomId: s.roomId,
  roomName: s.roomName,
  addedAt: s.addedAt,
})

/** A new list from a photo, numbered 1 on. Answers it as stored. */
export async function saveSuggestion(
  ctx: PluginContext,
  input: {
    id: string
    source: 'widget' | 'telegram'
    summary: string
    tips: string[]
    tasks: Omit<SuggestedTask, 'n'>[]
    photoId: string | null
    roomId: string | null
  },
): Promise<StoredSuggestion> {
  const at = ctx.now().toISOString()
  const tasks = input.tasks.slice(0, MAX_SUGGESTED_TASKS).map((t, i) => ({ n: i + 1, ...t }))
  const [row] = await ctx.db
    .insert(suggestions)
    .values({
      id: input.id,
      source: input.source,
      summary: input.summary,
      tips: JSON.stringify(input.tips),
      tasks: JSON.stringify(tasks),
      photoId: input.photoId,
      roomId: input.roomId,
      nextN: tasks.length + 1,
      createdAt: at,
      updatedAt: at,
      addedAt: null,
      closedAt: null,
    })
    .returning()
  if (row === undefined) throw new Error('the insert returned no row')
  changed(ctx)
  return toStored(row, await allRooms(ctx))
}

/** A stored list by its id, added, put away or open; null when there is none. */
export async function suggestionById(
  ctx: PluginContext,
  id: string,
): Promise<StoredSuggestion | null> {
  const [row] = await ctx.db.select().from(suggestions).where(eq(suggestions.id, id)).limit(1)
  return row === undefined ? null : toStored(row, await allRooms(ctx))
}

/** The newest list made from a photo, whatever its state; null when none was. */
export async function newestListOf(
  ctx: PluginContext,
  photoId: string,
): Promise<StoredSuggestion | null> {
  const [row] = await ctx.db
    .select()
    .from(suggestions)
    .where(eq(suggestions.photoId, photoId))
    .orderBy(desc(suggestions.createdAt), desc(suggestions.id))
    .limit(1)
  return row === undefined ? null : toStored(row, await allRooms(ctx))
}

/**
 * The open list: the newest changed in the last SUGGESTION_OPEN_HOURS, while it is neither added
 * nor put away; null when there is none, or when that newest one is added or put away.
 */
export async function openSuggestion(ctx: PluginContext): Promise<StoredSuggestion | null> {
  const since = new Date(ctx.now().getTime() - SUGGESTION_OPEN_HOURS * 3_600_000).toISOString()
  // The newest changed, whatever its state: once it is added or put away there is no open list,
  // so "add them" never falls through to an older list the owner didn't mean. An older one is
  // still reached by its own id (the Telegram buttons, the body).
  const [row] = await ctx.db
    .select()
    .from(suggestions)
    .where(gte(suggestions.updatedAt, since))
    .orderBy(desc(suggestions.updatedAt), desc(suggestions.createdAt), desc(suggestions.id))
    .limit(1)
  if (row?.addedAt !== null || row.closedAt !== null) return null
  return toStored(row, await allRooms(ctx))
}

const noList = () =>
  new ActionError(
    'no_list',
    "There is no photo's list being worked out. Send the photo again for a new one.",
    404,
  )
/** What todo.suggestionAdd answers for a list added before. */
export const addedAlready = () =>
  new ActionError('list_added', "That photo's list was added already: nothing more was added.", 409)
const putAway = () =>
  new ActionError(
    'list_closed',
    "That photo's list was put away. Send the photo again for a new one.",
    409,
  )
const unknownNumber = (n: number) =>
  new ActionError('unknown_number', `There is no task ${String(n)} on that list.`, 400)

/** The list by id, or the open one; refused when there is none. */
async function target(ctx: PluginContext, id: string | undefined): Promise<StoredSuggestion> {
  const found = id === undefined ? await openSuggestion(ctx) : await suggestionById(ctx, id)
  if (found === null) throw noList()
  return found
}

/**
 * The change running on each list now, by the list's id. A change reads the list, adds tasks and
 * writes the list back with awaits between, and two doors share it (the widget and Telegram, or a
 * drop and "Add all"), so a second change to the same list waits for the first.
 */
const changing = new Map<string, Promise<void>>()

/**
 * Runs `work` on the list (by id, or the open one) once no other change to it is running, with
 * the list as it stands then: a second call never adds a number the first one already added.
 */
async function onList<T>(
  ctx: PluginContext,
  id: string | undefined,
  work: (s: StoredSuggestion) => Promise<T>,
): Promise<T> {
  const listId = (await target(ctx, id)).id
  const before = changing.get(listId) ?? Promise.resolve()
  const run = before.then(async () => {
    const s = await suggestionById(ctx, listId)
    if (s === null) throw noList()
    return await work(s)
  })
  const done = run.then(
    () => undefined,
    () => undefined,
  )
  changing.set(listId, done)
  try {
    return await run
  } finally {
    if (changing.get(listId) === done) changing.delete(listId)
  }
}

/** A list the owner may still change: neither added nor put away. */
function workable(s: StoredSuggestion): StoredSuggestion {
  if (s.addedAt !== null) throw addedAlready()
  if (s.closedAt !== null) throw putAway()
  return s
}

/** The tasks left once `drop` is taken out; a number the list doesn't have is refused. */
function dropped(tasks: readonly SuggestedTask[], drop: readonly number[]): SuggestedTask[] {
  for (const n of drop) if (!tasks.some((t) => t.n === n)) throw unknownNumber(n)
  return tasks.filter((t) => !drop.includes(t.n))
}

export interface SuggestionEdit {
  id?: string | undefined
  drop?: number[] | undefined
  change?:
    { n: number; title?: string | undefined; minutes?: number | null | undefined }[] | undefined
  add?: { title: string; minutes?: number | undefined; area?: string | undefined }[] | undefined
  room?: string | null | undefined
  discard?: true | undefined
}

/**
 * todo.suggestionEdit: drops, changes and adds tasks, sets the room (the photo's too) or puts the
 * list away, in one write. The to-do list is never touched. Everything is checked before the write.
 */
export async function editSuggestion(
  ctx: PluginContext,
  edit: SuggestionEdit,
): Promise<PhotoAdvice> {
  return await onList(ctx, edit.id, (s) => changeList(ctx, workable(s), edit))
}

async function changeList(
  ctx: PluginContext,
  s: StoredSuggestion,
  edit: SuggestionEdit,
): Promise<PhotoAdvice> {
  let tasks = dropped(s.tasks, edit.drop ?? [])
  for (const c of edit.change ?? []) {
    if (!tasks.some((t) => t.n === c.n)) throw unknownNumber(c.n)
    const title = c.title === undefined ? undefined : cutLine(c.title, MAX_TITLE_CHARS)
    if (title === '') throw new ActionError('blank_title', 'A task needs a few words.')
    tasks = tasks.map((t) =>
      t.n !== c.n
        ? t
        : {
            ...t,
            ...(title === undefined ? {} : { title }),
            ...(c.minutes === undefined ? {} : { minutes: c.minutes }),
          },
    )
  }
  let nextN = s.nextN
  for (const a of edit.add ?? []) {
    const title = cutLine(a.title, MAX_TITLE_CHARS)
    const key = title.toLowerCase()
    // A blank title, or one the list already has, is not added twice.
    if (title === '' || tasks.some((t) => t.title.toLowerCase() === key)) continue
    // Only an area there is: a new name is never made here.
    const area = a.area === undefined ? undefined : await findArea(ctx, a.area.trim())
    tasks.push({ n: nextN++, title, minutes: a.minutes ?? null, areaId: area?.id ?? null })
  }
  if (tasks.length > MAX_SUGGESTED_TASKS) {
    throw new ActionError(
      'list_full',
      `A photo's list holds at most ${String(MAX_SUGGESTED_TASKS)} tasks: drop some first.`,
      409,
    )
  }
  const rooms = edit.room === undefined ? [] : await allRooms(ctx)
  const roomId = edit.room === undefined ? undefined : roomIdIn(rooms, edit.room)
  const at = ctx.now().toISOString()
  const save = ctx.db
    .update(suggestions)
    .set({
      tasks: JSON.stringify(tasks),
      nextN,
      ...(roomId === undefined ? {} : { roomId }),
      ...(edit.discard === true ? { closedAt: at } : {}),
      updatedAt: at,
    })
    .where(eq(suggestions.id, s.id))
  // The room is the photo's too: it is kept with it.
  if (roomId !== undefined && s.photoId !== null) {
    await ctx.db.batch([
      save,
      ctx.db.update(roomPhotos).set({ roomId, updatedAt: at }).where(eq(roomPhotos.id, s.photoId)),
    ])
  } else {
    await save
  }
  ctx.log.info(
    {
      suggestion: s.id,
      dropped: edit.drop?.length ?? 0,
      changed: edit.change?.length ?? 0,
      tasks: tasks.length,
      room: roomId !== undefined,
      discarded: edit.discard === true,
    },
    'photo list changed',
  )
  changed(ctx)
  const saved = await suggestionById(ctx, s.id)
  if (saved === null) throw noList()
  return toAdvice(saved)
}

/** Stamps a list added, once: a second press keeps the first time. */
export async function markSuggestionAdded(ctx: PluginContext, id: string): Promise<void> {
  await ctx.db
    .update(suggestions)
    .set({ addedAt: ctx.now().toISOString(), updatedAt: ctx.now().toISOString() })
    .where(and(eq(suggestions.id, id), isNull(suggestions.addedAt)))
}

export interface SuggestionAdded extends Added {
  suggestion: StoredSuggestion
  /** Added before: nothing was added this time. */
  again: boolean
}

export interface SuggestionAdd {
  id?: string | undefined
  drop?: number[] | undefined
  /** Only these numbers: the rest keep waiting, and the list stays open while any are left. */
  only?: number[] | undefined
  day?: string | null | undefined
  /** The room the tasks go in instead of the list's own (a name or id); null for none. */
  room?: string | null | undefined
}

/**
 * Adds a list as it now stands (after `drop`) to the to-do list, in its room (or `room`), on `day`
 * (today when not given, null the Backlog), with the source 'photo', and stamps it added. With
 * `only`, just those numbers are added and taken off the list; the rest keep waiting, and the list
 * is stamped added once nothing is left on it. A list added before adds nothing and says so in
 * `again`; one put away, a number it doesn't have, or nothing to add, is refused. One change to a
 * list at a time: a second call waits for the first and reads what it left, so a number the first
 * added is refused as gone.
 */
export async function addSuggestion(
  ctx: PluginContext,
  input: SuggestionAdd,
): Promise<SuggestionAdded> {
  return await onList(ctx, input.id, (s) => placeRows(ctx, s, input))
}

async function placeRows(
  ctx: PluginContext,
  s: StoredSuggestion,
  input: SuggestionAdd,
): Promise<SuggestionAdded> {
  if (s.addedAt !== null) return { suggestion: s, added: [], already: [], again: true }
  if (s.closedAt !== null) throw putAway()
  const left = dropped(s.tasks, input.drop ?? [])
  const only = input.only
  for (const n of only ?? []) if (!left.some((t) => t.n === n)) throw unknownNumber(n)
  const tasks = only === undefined ? left : left.filter((t) => only.includes(t.n))
  const rest = only === undefined ? [] : left.filter((t) => !only.includes(t.n))
  if (tasks.length === 0) {
    throw new ActionError('empty_list', 'Nothing is left on that list to add.', 400)
  }
  const known = new Set((await allAreas(ctx)).map((a) => a.id))
  const room = input.room === undefined ? s.roomId : input.room
  const out = await addTasks(
    ctx,
    tasks.map((t) => ({
      title: t.title,
      minutes: t.minutes,
      area: t.areaId !== null && known.has(t.areaId) ? t.areaId : null,
      room,
      ...(input.day === undefined ? {} : { day: input.day }),
    })),
    'photo',
  )
  const at = ctx.now().toISOString()
  // Nothing left: the list is added and closes. Else the rest wait, by their own numbers.
  const closes = rest.length === 0
  await ctx.db
    .update(suggestions)
    .set(
      closes
        ? { tasks: JSON.stringify(tasks), addedAt: at, updatedAt: at }
        : { tasks: JSON.stringify(rest), updatedAt: at },
    )
    .where(and(eq(suggestions.id, s.id), isNull(suggestions.addedAt)))
  ctx.log.info(
    {
      suggestion: s.id,
      added: out.added.length,
      already: out.already.length,
      left: rest.length,
      room: input.room !== undefined,
    },
    'photo list added',
  )
  changed(ctx)
  return {
    ...out,
    suggestion: { ...s, tasks: closes ? tasks : rest, addedAt: closes ? at : null },
    again: false,
  }
}

/** todo.suggestion: the list by id, or the open one; null when there is none. */
export async function readSuggestion(
  ctx: PluginContext,
  id: string | undefined,
): Promise<PhotoAdvice | null> {
  const s = id === undefined ? await openSuggestion(ctx) : await suggestionById(ctx, id)
  return s === null ? null : toAdvice(s)
}
