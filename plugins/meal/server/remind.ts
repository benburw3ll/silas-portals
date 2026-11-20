// The meal portal's reminder (#782): `met` for the `remindAt` want, and the text of the
// `meal.unticked` nudge at the moment it is sent, from the portal's own tables only. Both take
// the run's day from the engine and compare it with the stored state (loadState's read, never
// catching up: a hook has one second and runs as the assistant) and with meal_history. The pure
// functions take the day's due entries and its ticks, so tests need no clock. No AI. Logs hold
// counts only, never a food.
import { MAX_NUDGE_TEXT_CHARS, type PluginContext, type PortalKnows } from '@silas/sdk'
import { desc, eq } from 'drizzle-orm'
import type { Day } from '../contract.ts'
import type { Plan } from './plan.ts'
import { checks, history, planVersions, state } from './schema.ts'
import {
  DAY_TURNS_AT_HOUR,
  dayDate,
  dueOn,
  mondayOf,
  optionalForPerfect,
  weekdayOf,
  type Entry,
} from './week.ts'

/** The nudge whose text this builds, and the wants it reads. */
export const REMINDER_NUDGE = 'meal.unticked'
export const REMIND_AT = 'remindAt'
export const REMIND_OPTIONAL = 'remindOptional'

const EMPTY: Plan = { split: [], groups: [], pins: [] }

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
 * pins on one "Supplements:" line, and what ticks one. Within MAX_NUDGE_TEXT_CHARS: a longer list
 * is cut from its end and says how many more there are.
 */
export function reminderText(u: Unticked): string {
  const head = `**Still unticked today** · ${String(u.left)} of ${String(u.of)} left`
  const foot = '/check <food> ticks one; /meal shows the day.'
  const lines = [
    ...u.foods.map((e) => ({ text: `- ${e.text}`, holds: 1 })),
    ...(u.pins.length === 0
      ? []
      : [{ text: `Supplements: ${u.pins.map((e) => e.text).join(', ')}`, holds: u.pins.length }]),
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

type DayState = { ended: true } | { ended: false; due: Entry[]; done: Set<string> }

/**
 * The meal day a run's day means. The engine keys a run by the owner's calendar day, and the meal
 * day turns at DAY_TURNS_AT_HOUR (index.ts's calendarDay): a run on the calendar's today, before
 * the turn, is about the meal day still in progress, the day before. A past or future day is
 * taken as it is (a repeat after midnight still names the day it started on).
 */
function mealDayOf(ctx: PluginContext, day: string): string {
  if (day !== ctx.dayOf()) return day
  return ctx.dayOf(new Date(ctx.now().getTime() - DAY_TURNS_AT_HOUR * 3_600_000))
}

/**
 * A day as the tables have it: ended (End day or the 04:00 turn logged it), in progress (the
 * stored state is on it: its due entries and its ticks), or null for neither. The state is read
 * as loadState reads it, without catching up: no row means this week, on today.
 */
async function dayState(ctx: PluginContext, runDay: string): Promise<DayState | null> {
  const day = mealDayOf(ctx, runDay)
  const [ended] = await ctx.db
    .select({ id: history.id })
    .from(history)
    .where(eq(history.date, day))
    .limit(1)
  if (ended !== undefined) return { ended: true }
  const [s] = await ctx.db.select().from(state).where(eq(state.id, 1))
  const today = ctx.dayOf()
  const week = s?.week ?? mondayOf(today)
  const cur = s === undefined ? weekdayOf(today) : (s.cur as Day)
  if (dayDate(week, cur) !== day) return null
  const [version] = await ctx.db.select().from(planVersions).orderBy(desc(planVersions.id)).limit(1)
  const plan = version === undefined ? EMPTY : (version.plan as Plan)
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
