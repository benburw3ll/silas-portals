// The Quit That portal's daily line (ADR-0025): what the day's log holds, counts only, from its
// own table. The step-down plan stays in its own tables. It is the portal's line on the rail and
// its Glance tile too (the free line, #1272), so on a day with nothing logged yet it says where the
// first habit stands, as its row does (#1303), and "Nothing logged yet." only with no habit.
// A day with entries names each habit logged (#1358): "Logged: Habit A 3 had, 340 mg; Habit B 1
// waited out." The dose shows only for a habit with a unit; a product's name never does.
import type { PluginContext } from '@silas/sdk'
import { and, count, eq, isNull } from 'drizzle-orm'
import { dayStanding, toThousandth } from '../shared.ts'
import { active as tracked, daysOf, habitsByIds } from './habits.ts'
import { entries, habits } from './schema.ts'
import { soberDayWords } from './sober.ts'

/** A past day with nothing logged. */
export const NOTHING_LOGGED = 'Nothing logged.'
/** Today with nothing logged and no habit tracked. */
export const NOTHING_LOGGED_YET = 'Nothing logged yet.'
/** The lines `/day` counts as nothing (#1452). */
export const EMPTY_LINES: readonly string[] = [NOTHING_LOGGED, NOTHING_LOGGED_YET]

/** A daily line's longest (ADR-0025). */
const LINE_MAX = 140

/**
 * The day's line: what the log holds, then what the sober counters say of that day ("Sober 12
 * days."). With nothing logged the sober words stand alone; they are left off a line they would
 * make too long.
 */
export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const logLine = await loggedLine(day, ctx)
  const soberWords = await soberDayWords(day, ctx)
  if (soberWords === null) return logLine
  if (EMPTY_LINES.includes(logLine)) return soberWords.length <= LINE_MAX ? soberWords : logLine
  const both = `${logLine} ${soberWords}`
  return both.length <= LINE_MAX ? both : logLine
}

async function loggedLine(day: string, ctx: PluginContext): Promise<string> {
  const rows = await ctx.db
    .select({ habitId: entries.habitId })
    .from(entries)
    .where(eq(entries.day, day))
  if (rows.length === 0) {
    // "Yet" only while the day is still going: a past day is over (#108).
    if (day !== ctx.dayOf()) return NOTHING_LOGGED
    const [first] = await tracked(ctx)
    if (first === undefined) return NOTHING_LOGGED_YET
    const [today] = await daysOf(ctx, first, day, day)
    return `${first.name}: ${dayStanding(today?.total ?? 0, today?.limit ?? null)}.`
  }
  // Each habit logged that day, archived ones too, in the owner's order.
  const logged = await habitsByIds(ctx, [...new Set(rows.map((r) => r.habitId))])
  const parts = await Promise.all(
    logged.map(async (h) => {
      const [d] = await daysOf(ctx, h, day, day)
      const had = d?.had ?? 0
      const waited = d?.waited ?? 0
      const dose =
        had > 0 && d?.amount != null ? `${toThousandth(d.amount)} ${h.amountUnit ?? ''}` : ''
      const said = [
        had > 0 ? `${String(had)} had` : '',
        dose,
        waited > 0 ? `${String(waited)} waited out` : '',
      ].filter((s) => s !== '')
      return `${h.name} ${said.join(', ')}`
    }),
  )
  return `Logged: ${parts.join('; ')}.`
}

/**
 * One habit's entries on the owner's today, for the check `quit-that.today` (#1419): known only
 * for an active habit, the ones quit-that.habitChoices offers; anything else answers not known.
 */
export async function todayOf(
  habitId: string,
  ctx: PluginContext,
): Promise<{ known: boolean; logged: boolean; entries: number }> {
  const [habit] = await ctx.db
    .select({ id: habits.id })
    .from(habits)
    .where(and(eq(habits.id, habitId), isNull(habits.archivedAt)))
    .limit(1)
  if (habit === undefined) return { known: false, logged: false, entries: 0 }
  const [row] = await ctx.db
    .select({ n: count() })
    .from(entries)
    .where(and(eq(entries.habitId, habitId), eq(entries.day, ctx.dayOf())))
  const n = row?.n ?? 0
  return { known: true, logged: n > 0, entries: n }
}

/** Whether the owner used the portal on `day` (#513): a use or an urge waited out logged then. */
export async function active(day: string, ctx: PluginContext): Promise<boolean> {
  const [row] = await ctx.db
    .select({ id: entries.id })
    .from(entries)
    .where(eq(entries.day, day))
    .limit(1)
  return row !== undefined
}
