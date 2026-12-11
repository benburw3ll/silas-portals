// Silas reads back across every portal's days (ADR-0050, #1000): one tool of core's over the
// daily summary (#108). For a stretch of days it answers each portal's daily line per day, and
// per portal how many of those days have a line; with `compare`, the same number of days before
// as counts only. It reads the stored lines and today's live ones: never a portal's tables, and
// no AI. A line goes to the model only when the summary's `mayGoToAi()` lets it (#112: the owner's
// consent, for the AI and the turn's door); a portal that is off, or whose class is refused, is
// left out and named as left out. One call covers at most
// DAYS_LIMIT days, and its result at most DAYS_RESULT_CHARS: a longer one loses its oldest days
// and says so.
//
// Logs hold the day count, the portal count and the size: never a line's text.
import { ActionError, defineAction, implement, type ActionImpl } from '@silas/sdk'
import { z } from 'zod'
import type { DailyRow, DailySummary } from '../daily/summary.ts'
import type { Logger } from '../log.ts'
import { addDays, isDayKey } from '../time.ts'
import { DAYS_ACTION } from './prompt.ts'

/** The most days one call covers (ADR-0050): a quarter. A longer stretch is asked for in parts. */
export const DAYS_LIMIT = 92
/** The most characters of days a call answers, under what a tool's result may be (8,000). */
export const DAYS_RESULT_CHARS = 7000
/** The stretch a call covers when it names none. */
const DEFAULT_DAYS = 7
/** More portal names than a home has portals. */
const MAX_PORTALS_ASKED = 40

const Counts = z.record(z.string(), z.int())

export const daysAction = defineAction({
  name: DAYS_ACTION,
  label: "Read back the portals' days",
  description:
    'Every portal\'s daily line for a stretch of days, for a look back or a report ("how was my ' +
    'week", "when did I last …"): per day each portal\'s one-line summary of that day, and per ' +
    'portal how many of the days have a line. Pass `last` (days back, today included), or `from` ' +
    `and \`to\` as YYYY-MM-DD. At most ${String(DAYS_LIMIT)} days a call: ask for a longer stretch ` +
    'in parts. `portals` narrows it to some portals; `compare` adds the same number of days ' +
    'before, as counts only. A result that is too long loses its oldest days and says so in ' +
    '`cut`. `leftOut` names portals whose lines you may not read. It reads stored summaries ' +
    "only: for detail, call the portal's own read tool.",
  input: z.object({
    last: z.int().min(1).optional().describe('How many days back, today included: 7 for a week'),
    from: z.string().optional().describe('The first day, YYYY-MM-DD; with `to`, in place of last'),
    to: z.string().optional().describe('The last day, YYYY-MM-DD; today when left out'),
    portals: z
      .array(z.string().max(80))
      .max(MAX_PORTALS_ASKED)
      .optional()
      .describe('Only these portals, by name'),
    compare: z
      .boolean()
      .optional()
      .describe('True to add the same number of days before `from`, as counts per portal'),
  }),
  output: z.object({
    from: z.string(),
    to: z.string(),
    /** How many days the stretch has, whatever was cut. */
    days: z.int(),
    /** Oldest first: each day's lines by the portal's name. A day with none has none. */
    lines: z.array(z.object({ day: z.string(), lines: z.record(z.string(), z.string()) })),
    /** Per portal: how many days of the whole stretch have a line. */
    counts: Counts,
    /**
     * Portals with a line in the stretch, or in `before`'s, that are not in the answer, each with
     * why.
     */
    leftOut: z.array(z.string()),
    /** Set when the oldest days did not fit: which ones, and what to do. */
    cut: z.string().optional(),
    /** With `compare`: the same number of days before `from`, as counts only. */
    before: z.object({ from: z.string(), to: z.string(), counts: Counts }).optional(),
  }),
})

export interface DaysReads {
  /** The daily summary, read at call time (it is made after core's own actions). */
  daily: () => Pick<DailySummary, 'range' | 'rows' | 'todayKey' | 'names' | 'mayGoToAi'>
  /** The portals compiled in but switched off in this home, id to name: to name one left out. */
  off?: () => ReadonlyMap<string, string>
  log: Logger
}

/** How many days `from` to `to` are, both included; both are valid day keys. */
const span = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1

const bad = (message: string) => new ActionError('bad_days', message, 400)

export function daysTool(deps: DaysReads): ActionImpl {
  const log = deps.log.child({ component: 'days' })
  return implement(daysAction, async (input) => {
    const daily = deps.daily()
    const today = daily.todayKey()
    if (input.last !== undefined && (input.from !== undefined || input.to !== undefined)) {
      throw bad('Pass `last`, or `from` and `to`: not both.')
    }
    let from: string
    let to: string
    if (input.from === undefined) {
      if (input.to !== undefined) throw bad('`to` needs `from`.')
      const last = input.last ?? DEFAULT_DAYS
      if (last > DAYS_LIMIT) throw tooMany(last)
      to = today
      from = addDays(today, -(last - 1))
    } else {
      from = input.from
      to = input.to ?? today
      if (!isDayKey(from) || !isDayKey(to)) throw bad('Days are written YYYY-MM-DD.')
      if (from > today) throw bad(`${from} hasn't come yet: today is ${today}.`)
      if (to > today) to = today
      if (from > to) throw bad('`from` is after `to`.')
    }
    const days = span(from, to)
    if (days > DAYS_LIMIT) throw tooMany(days)

    const names = daily.names()
    const off = deps.off?.() ?? new Map<string, string>()
    // The portals asked for, by name or id, whatever the case; one nobody has is refused by name.
    const asked = input.portals?.map((p) => p.trim().toLowerCase()).filter((p) => p !== '')
    let only: Set<string> | null = null
    if (asked !== undefined && asked.length > 0) {
      only = new Set()
      const known = [...names, ...off]
      for (const want of asked) {
        const hit = known.find(
          ([id, name]) => id.toLowerCase() === want || name.toLowerCase() === want,
        )
        if (hit === undefined) {
          throw new ActionError(
            'unknown_portal',
            `No portal is called "${want}". The portals with daily lines: ${[...names.values()].join(', ')}.`,
            404,
          )
        }
        only.add(hit[0])
      }
    }

    const left = new Map<string, string>()
    /** A row's lines Silas may read, by portal name; what it may not is noted in `left`. */
    const readable = (row: DailyRow): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [id, line] of Object.entries(row.lines)) {
        if (only !== null && !only.has(id)) continue
        const name = names.get(id)
        if (name === undefined) {
          left.set(id, `${off.get(id) ?? id} (switched off)`)
        } else if (!daily.mayGoToAi(id, line)) {
          left.set(id, `${name} (not shared with AI)`)
        } else {
          out[name] = line.line
        }
      }
      return out
    }
    const count = (rows: readonly Record<string, string>[]): Record<string, number> => {
      const counts: Record<string, number> = {}
      for (const lines of rows) {
        for (const name of Object.keys(lines)) counts[name] = (counts[name] ?? 0) + 1
      }
      return counts
    }

    // Newest first from the summary; oldest first for Silas.
    const rows = (await daily.range(from, to)).reverse()
    const all = rows.map((r) => ({ day: r.day, lines: readable(r) }))
    const counts = count(all.map((d) => d.lines))
    let before: { from: string; to: string; counts: Record<string, number> } | undefined
    if (input.compare === true) {
      const end = addDays(from, -1)
      const start = addDays(from, -days)
      const stored = await daily.rows(start, end)
      before = { from: start, to: end, counts: count(stored.map(readable)) }
    }
    const base = {
      from,
      to,
      days,
      counts,
      leftOut: [...left.values()].sort(),
      ...(before === undefined ? {} : { before }),
    }
    // The oldest days go first when it is too long; the counts still cover them.
    let kept = all
    let size = JSON.stringify(kept).length
    while (kept.length > 1 && size > DAYS_RESULT_CHARS) {
      const [oldest, ...rest] = kept
      size -= JSON.stringify(oldest).length + 1
      kept = rest
    }
    const gone = all.length - kept.length
    const last = kept.at(-1)
    if (kept.length === 1 && last !== undefined && size > DAYS_RESULT_CHARS) {
      // One day alone can't be this long (a line is at most a few hundred characters); if it
      // ever is, its longest lines are cut by the result's own limit.
      log.warn({ chars: size }, 'one day of lines is over the size of a result')
    }
    const cut =
      gone === 0
        ? undefined
        : `The ${String(gone)} oldest ${gone === 1 ? 'day' : 'days'} (${from} to ${all[gone - 1]?.day ?? from}) did not fit and are not in \`lines\`; the counts still cover them. Ask for them in a call of their own, or name fewer portals.`
    // Counts and sizes only: the lines are the owner's.
    log.info(
      {
        days,
        portals: Object.keys(counts).length,
        chars: size,
        cut: gone,
        compare: before !== undefined,
      },
      'read back the days',
    )
    return { ...base, lines: kept, ...(cut === undefined ? {} : { cut }) }
  })
}

const tooMany = (days: number) =>
  new ActionError(
    'too_many_days',
    `One call reads at most ${String(DAYS_LIMIT)} days, and this asks for ${String(days)}. Ask for the stretch in parts of ${String(DAYS_LIMIT)} days or fewer.`,
    400,
  )
