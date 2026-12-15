// The Daily list (#1473): the few things the owner does every day, kept apart from the tasks.
// Nothing here touches todo_tasks or todo_sessions, so an item is never in the board's tasks, what
// next, the rotation, the counts, patterns, the review, the history, the insights or the timer. A
// tick is kept by Daily day (dailyDayAt: it turns at 04:00, so a tick at 00:30 counts for the
// night before). Every change emits todo.updated; a tick emits todo.dailyDone (ids and dates
// only), and a tick or an untick rewrites its Daily day's `done` count on the shared timeline, as
// the daily line counts it (timeline.ts). `goalMet` answers core's `todo.daily` nudge, whose goals are the items (#1475). Logs
// carry ids and counts, never a title. No AI.
import { ActionError, type PluginContext, type StartedBy, uuidv7 } from '@silas/sdk'
import { and, asc, count, eq, isNull } from 'drizzle-orm'
import { dailyDone, MAX_DAILY_ITEMS, type BoardDaily, type Daily } from '../contract.ts'
import { daily, dailyTicks } from './schema.ts'
import { changed } from './store.ts'
import { dailyDayAt } from './time.ts'
import { keepDays } from './timeline.ts'

export type DailyRow = typeof daily.$inferSelect

/** The nudge whose goals are the Daily items, one per item id (#1475). */
export const DAILY_NUDGE = 'todo.daily'

/** How a tick is recorded: a press in the body, Silas, or anything else. */
const SOURCES: Record<StartedBy, string> = { owner: 'widget', silas: 'silas', other: 'other' }

/** Titles compare in any case, with their spaces trimmed and collapsed. */
const titleKey = (s: string): string =>
  s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

/** Characters that show nothing and that `\s` doesn't match, as a task title's check has them. */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g

function cleanTitle(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim()
  if (t.replace(INVISIBLE, '').trim() === '') {
    throw new ActionError('blank_title', 'A Daily item needs a few words.')
  }
  return t
}

const notFound = () =>
  new ActionError('not_found', 'No such item on the Daily list. Read it first.', 404)

/** Today's Daily day: before 04:00 on the owner's clock, the day before. */
export const dailyToday = (ctx: PluginContext): string =>
  dailyDayAt(ctx.now(), ctx.owner().timeZone)

/** The items on the list, in their order. */
export async function activeDaily(ctx: PluginContext): Promise<DailyRow[]> {
  return await ctx.db
    .select()
    .from(daily)
    .where(isNull(daily.removedAt))
    .orderBy(asc(daily.sort), asc(daily.createdAt), asc(daily.id))
}

/** An item on the list by its id, or by its title in any case and spacing. */
const findIn = (rows: readonly DailyRow[], ref: string): DailyRow | undefined =>
  rows.find((r) => r.id === ref) ?? rows.find((r) => titleKey(r.title) === titleKey(ref))

async function tickOf(ctx: PluginContext, itemId: string, day: string) {
  const [row] = await ctx.db
    .select()
    .from(dailyTicks)
    .where(and(eq(dailyTicks.itemId, itemId), eq(dailyTicks.day, day)))
  return row
}

/** todo.daily: the list on today's Daily day. */
export async function dailyList(ctx: PluginContext): Promise<Daily> {
  const day = dailyToday(ctx)
  const [rows, ticks] = await Promise.all([
    activeDaily(ctx),
    ctx.db.select().from(dailyTicks).where(eq(dailyTicks.day, day)),
  ])
  const doneAt = new Map(ticks.map((t) => [t.itemId, t.doneAt]))
  const items = rows.map((r) => ({
    id: r.id,
    title: r.title,
    done: doneAt.has(r.id),
    doneAt: doneAt.get(r.id) ?? null,
  }))
  return { day, items, done: items.filter((i) => i.done).length, total: items.length }
}

/** The board's `daily`: the same list, without the times. */
export async function boardDaily(ctx: PluginContext): Promise<BoardDaily> {
  const { day, items } = await dailyList(ctx)
  return { day, items: items.map(({ id, title, done }) => ({ id, title, done })) }
}

/**
 * Ticks an item done on today's Daily day, or with `done` false unticks it. Ticking twice is
 * ticking once: todo.dailyDone goes out only when the tick is new.
 */
export async function tickDaily(
  ctx: PluginContext,
  ref: string,
  done: boolean,
): Promise<{ id: string; title: string; day: string; done: boolean }> {
  const row = findIn(await activeDaily(ctx), ref)
  if (row === undefined) throw notFound()
  const day = dailyToday(ctx)
  const at = ctx.now().toISOString()
  if (done) {
    const made = await ctx.db
      .insert(dailyTicks)
      .values({ itemId: row.id, day, doneAt: at, source: SOURCES[ctx.startedBy], createdAt: at })
      .onConflictDoNothing()
      .returning()
    if (made.length > 0) {
      ctx.emit(dailyDone, { itemId: row.id, day, at })
      ctx.log.info({ item: row.id, day }, 'daily item ticked')
      changed(ctx)
      // The Daily day's count on the shared timeline (#105): never fails the tick.
      await keepDays(ctx, [day])
    }
  } else {
    const gone = await ctx.db
      .delete(dailyTicks)
      .where(and(eq(dailyTicks.itemId, row.id), eq(dailyTicks.day, day)))
      .returning()
    if (gone.length > 0) {
      ctx.log.info({ item: row.id, day }, 'daily item unticked')
      changed(ctx)
      await keepDays(ctx, [day])
    }
  }
  return { id: row.id, title: row.title, day, done }
}

/**
 * Adds an item to the end of the list, or with `ref` renames that one. A title already on the
 * list adds nothing: that item comes back with `already`. Renaming to another item's title is
 * refused.
 */
export async function setDaily(
  ctx: PluginContext,
  ref: string | undefined,
  title: string,
): Promise<{ id: string; title: string; already?: true }> {
  const clean = cleanTitle(title)
  const rows = await activeDaily(ctx)
  const twin = rows.find((r) => titleKey(r.title) === titleKey(clean))
  const at = ctx.now().toISOString()
  if (ref === undefined) {
    if (twin !== undefined) return { id: twin.id, title: twin.title, already: true }
    if (rows.length >= MAX_DAILY_ITEMS) {
      throw new ActionError(
        'too_many',
        `The Daily list holds ${String(MAX_DAILY_ITEMS)} items at most. Take one off first.`,
        409,
      )
    }
    const row: DailyRow = {
      id: uuidv7(),
      title: clean,
      sort: rows.reduce((n, r) => Math.max(n, r.sort + 1), 0),
      createdAt: at,
      updatedAt: at,
      removedAt: null,
    }
    await ctx.db.insert(daily).values(row)
    ctx.log.info({ item: row.id, items: rows.length + 1 }, 'daily item added')
    changed(ctx)
    return { id: row.id, title: row.title }
  }
  const row = findIn(rows, ref)
  if (row === undefined) throw notFound()
  if (twin !== undefined && twin.id !== row.id) {
    throw new ActionError('already', 'Another Daily item has that title.', 409)
  }
  if (row.title === clean) return { id: row.id, title: row.title }
  await ctx.db.update(daily).set({ title: clean, updatedAt: at }).where(eq(daily.id, row.id))
  ctx.log.info({ item: row.id }, 'daily item renamed')
  changed(ctx)
  return { id: row.id, title: clean }
}

/**
 * Takes an item off the list, by id (even one off already) or by the title of one on it. Its row
 * and its ticks stay, so a light rule keyed on it and the days it was done still resolve.
 */
export async function removeDaily(
  ctx: PluginContext,
  ref: string,
): Promise<{ id: string; removed: boolean }> {
  const [byId] = await ctx.db.select().from(daily).where(eq(daily.id, ref))
  const row = byId ?? findIn(await activeDaily(ctx), ref)
  if (row === undefined) throw notFound()
  if (row.removedAt !== null) return { id: row.id, removed: false }
  const at = ctx.now().toISOString()
  await ctx.db
    .update(daily)
    .set({ removedAt: at, updatedAt: at })
    .where(and(eq(daily.id, row.id), isNull(daily.removedAt)))
  ctx.log.info({ item: row.id }, 'daily item taken off')
  changed(ctx)
  return { id: row.id, removed: true }
}

/** todo.dailyItems: the items on the list as choices, in their order. */
export async function dailyChoices(
  ctx: PluginContext,
): Promise<{ choices: { id: string; label: string }[]; nudge: string }> {
  const choices = (await activeDaily(ctx)).map((r) => ({ id: r.id, label: r.title }))
  return { choices, nudge: DAILY_NUDGE }
}

/** todo.dailyDue: whether an item is on the list, and ticked on today's Daily day. */
export async function dailyDueNow(
  ctx: PluginContext,
  ref: string,
): Promise<{ known: boolean; done: boolean }> {
  const row = findIn(await activeDaily(ctx), ref)
  if (row === undefined) return { known: false, done: false }
  return { known: true, done: (await tickOf(ctx, row.id, dailyToday(ctx))) !== undefined }
}

/**
 * The portal master's `goalMet` for core's `todo.daily` nudge (#1475): whether the item the goal
 * is keyed on was ticked on `day`, the nudge's own day (it turns at 04:00, as a Daily day does).
 * Null for another nudge, and for an item taken off the list or never on it: no run starts.
 */
export async function dailyGoalMet(
  goal: { nudge: string; key: string },
  day: string,
  ctx: PluginContext,
): Promise<boolean | null> {
  if (goal.nudge !== DAILY_NUDGE) return null
  const [row] = await ctx.db.select().from(daily).where(eq(daily.id, goal.key))
  // Taken off the list, or never on it.
  if (row?.removedAt !== null) return null
  return (await tickOf(ctx, row.id, day)) !== undefined
}

/** The titles on the list: words that bring To-do's tools to "did Item A" (#140). */
export async function dailyTitles(ctx: PluginContext): Promise<string[]> {
  return (await activeDaily(ctx)).map((r) => r.title)
}

/** The items an owner day's Daily day has ticked, for the daily line. */
export async function dailyDoneCount(ctx: PluginContext, day: string): Promise<number> {
  const [row] = await ctx.db.select({ n: count() }).from(dailyTicks).where(eq(dailyTicks.day, day))
  return row?.n ?? 0
}

/** An item's title by its id (one off the list too) or by the title of one on it; else null. */
export async function dailyTitleOf(ctx: PluginContext, ref: string): Promise<string | null> {
  const [byId] = await ctx.db.select({ title: daily.title }).from(daily).where(eq(daily.id, ref))
  return byId?.title ?? findIn(await activeDaily(ctx), ref)?.title ?? null
}

/** Whether `title` is an item on the list: todo.done names it rather than "no open task". */
export async function isDailyTitle(ctx: PluginContext, title: string): Promise<boolean> {
  return (await activeDaily(ctx)).some((r) => titleKey(r.title) === titleKey(title))
}
