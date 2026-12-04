// The meal portal's reminder (#782): `met` for the `remindAt` want, and the text of the
// `meal.unticked` nudge at the moment it is sent, from the portal's own tables only. Both take
// the run's day from the engine and compare it with the stored state (loadState's read, never
// catching up: a hook has one second and runs as the assistant) and with meal_history. The pure
// functions take the day's due entries and its ticks, so tests need no clock. No AI. Logs hold
// counts only, never a food.
import { MAX_NUDGE_TEXT_CHARS, type PluginContext, type PortalKnows } from '@silas/sdk'
import { desc, eq } from 'drizzle-orm'
import { PINS, type Day } from '../contract.ts'
import { readPlan } from './plan.ts'
import { checks, history, state } from './schema.ts'
import {
  dayDate,
  dueOn,
  mealDayAt,
  mondayOf,
  optionalForPerfect,
  recordWithFail,
  weekdayOf,
  type Entry,
} from './week.ts'

/** The nudge whose text this builds, and the wants it reads. */
export const REMINDER_NUDGE = 'meal.unticked'
export const REMIND_AT = 'remindAt'
export const REMIND_OPTIONAL = 'remindOptional'

/** What is still unticked on a day, in list order. */
export interface Unticked {
  /** The unticked foods: the non-optional ones, and the optional ones when asked for. */
  foods: Entry[]
  /** The unticked pins due that day. */
  pins: Entry[]
  /** Non-optional entries still unticked, of those due (what "complete" counts). */
  left: number
  of: number
}

/**
 * The day's unticked entries from what is due (`dueOn`'s order: foods, then the pins due) and
 * the ids ticked. Optional entries (the perfect-day rule, `Group|text`) never count; they are
 * listed only with `withOptional`.
 */
export function untickedOf(
  due: readonly Entry[],
  done: ReadonlySet<string>,
  withOptional: boolean,
): Unticked {
  const need = due.filter((e) => !optionalForPerfect(e))
  const open = due.filter((e) => !done.has(e.id) && (withOptional || !optionalForPerfect(e)))
  return {
    foods: open.filter((e) => !e.pin),
    pins: open.filter((e) => e.pin),
    left: need.filter((e) => !done.has(e.id)).length,
    of: need.length,
  }
}

/**
 * The reminder: a heading with the count, one line per unticked food in list order, the unticked
 * pins on one "Pins:" line, and what ticks one. Within MAX_NUDGE_TEXT_CHARS: a longer list
 * is cut from its end and says how many more there are.
 */
export function reminderText(u: Unticked): string {
  const head = `**Still unticked today** · ${String(u.left)} of ${String(u.of)} left`
  const foot = '/check <food> ticks one; /meal shows the day.'
  const lines = [
    ...u.foods.map((e) => ({ text: `- ${e.text}`, holds: 1 })),
    ...(u.pins.length === 0
      ? []
      : [{ text: `${PINS}: ${u.pins.map((e) => e.text).join(', ')}`, holds: u.pins.length }]),
  ]
  const render = (n: number): string => {
    const more = lines.slice(n).reduce((sum, l) => sum + l.holds, 0)
    return [
      head,
      ...lines.slice(0, n).map((l) => l.text),
      ...(more > 0 ? [`… and ${String(more)} more`] : []),
      foot,
    ].join('\n')
  }
  for (let n = lines.length; n > 0; n--) {
    const text = render(n)
    if (text.length <= MAX_NUDGE_TEXT_CHARS) return text
  }
  return render(0)
}

type DayState = { ended: true; record: unknown } | { ended: false; due: Entry[]; done: Set<string> }

/**
 * The meal day a run's day means. The engine keys a run by the owner's calendar day, and the meal
 * day turns at DAY_TURNS_AT_HOUR (index.ts's calendarDay): a run on the calendar's today, before
 * the turn, is about the meal day still in progress, the day before. A past or future day is
 * taken as it is (a repeat after midnight still names the day it started on).
 */
export function mealDayOf(ctx: PluginContext, day: string): string {
  if (day !== ctx.dayOf()) return day
  return mealDayAt(ctx.now(), ctx.owner().timeZone)
}

/**
 * A day as the tables have it: ended (End day or the 04:00 turn logged it), in progress (the
 * stored state is on it: its due entries and its ticks), or null for neither. The state is read
 * as loadState reads it, without catching up: no row means this week, on today.
 */
async function dayState(ctx: PluginContext, runDay: string): Promise<DayState | null> {
  const day = mealDayOf(ctx, runDay)
  // A day ended twice (End day pressed again after a week rolled back) stands as it ended last.
  const [ended] = await ctx.db
    .select({ record: history.record })
    .from(history)
    .where(eq(history.date, day))
    .orderBy(desc(history.id))
    .limit(1)
  if (ended !== undefined) return { ended: true, record: ended.record }
  const [s] = await ctx.db.select().from(state).where(eq(state.id, 1))
  const today = ctx.dayOf()
  const week = s?.week ?? mondayOf(today)
  const cur = s === undefined ? weekdayOf(today) : (s.cur as Day)
  if (dayDate(week, cur) !== day) return null
  const plan = await readPlan(ctx)
  const done = new Set(
    (await ctx.db.select().from(checks).where(eq(checks.day, cur)))
      .filter((t) => t.done)
      .map((t) => t.item),
  )
  return { ended: false, due: dueOn(plan, week, cur), done }
}

/**
 * Whether `remindAt` is met on `day`: the day ended, or it is the day in progress and every
 * non-optional due entry is ticked. False for any other want, and for a day the portal isn't on.
 */
export const met: NonNullable<PortalKnows['met']> = async (want, day, ctx) => {
  if (want.name !== REMIND_AT || typeof want.value !== 'string') return false
  const d = await dayState(ctx, day)
  return d !== null && (d.ended || untickedOf(d.due, d.done, false).left === 0)
}

/**
 * Whether every non-optional entry due on `day` (the meal day it means, as `met` reads it) is
 * ticked, for the check `meal.today_check` (#1419). Unlike `met`, an ended day isn't done for
 * being ended: its record says whether everything it needed was ticked. False with nothing due,
 * and for a day the portal isn't on.
 */
export async function allTicked(ctx: PluginContext, day: string): Promise<boolean> {
  const d = await dayState(ctx, day)
  if (d === null) return false
  // A record's own "perfect" with its fail day left out: everything it needed was ticked.
  if (d.ended) return recordWithFail(d.record, false).perfect === true
  const u = untickedOf(d.due, d.done, false)
  return u.of > 0 && u.left === 0
}

/**
 * The `meal.unticked` message for the run's day: '' when the day ended or is complete (nothing
 * to say, and a repeat after End day is skipped), the declared text for a day the portal isn't
 * on, else the list. Optional foods are in it only with `remindOptional` on.
 */
export const nudgeText: NonNullable<PortalKnows['nudgeText']> = async (run, ctx) => {
  if (run.nudge !== REMINDER_NUDGE) return null
  const d = await dayState(ctx, run.day)
  if (d === null) return null
  if (d.ended) return ''
  const withOptional = (await ctx.wants())[REMIND_OPTIONAL] === true
  const u = untickedOf(d.due, d.done, withOptional)
  if (u.left === 0) return ''
  const text = reminderText(u)
  ctx.log.info({ left: u.foods.length + u.pins.length, chars: text.length }, 'reminder built')
  return text
}
