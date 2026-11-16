// Nudge stats (#146): per tracked nudge, over a range of owner days, from `nudge_outcomes` only:
// counts by outcome (dodged included) and by hold reason, the median time to act, the total and
// median time a room was locked, and the outcomes by weekday and by the hour of the first send.
// Counts, medians and seconds: never text, a key or a room. One shape for GET /v1/nudges/stats,
// `cli nudges stats` and Silas's `assistant.nudgeStats`. No AI.
import { and, asc, eq, gte, lte } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { NUDGE_HOLDS, NUDGE_RESULTS, nudgeOutcomes } from '../db/schema/core.ts'
import { addDays, dayKey, isDayKey } from '../time.ts'

/** The most days one range may cover: what tracking keeps. */
export const STATS_MAX_DAYS = 400

const count = z.int().min(0)
const Counts = z.object(Object.fromEntries(NUDGE_RESULTS.map((r) => [r, count])))
export const NudgeStat = z.object({
  name: z.string(),
  portal: z.string(),
  /** Every tracked run, held ones too; `sent` those whose first step went. */
  runs: count,
  sent: count,
  outcomes: Counts,
  held: z.object(Object.fromEntries(NUDGE_HOLDS.map((h) => [h, count]))),
  medianSecondsToAct: z.number().nullable(),
  /** Ended runs whose lock action answered: their locked seconds in all, and the median. */
  locked: z.object({ runs: count, seconds: count, medianSeconds: z.number().nullable() }),
  /** Outcomes by weekday ("Mon" to "Sun") and by the hour of the first send ("00" to "23"). */
  byWeekday: z.record(z.string(), Counts),
  byHour: z.record(z.string(), Counts),
})
export type NudgeStat = z.output<typeof NudgeStat>
export const NudgeStats = z.object({ from: z.string(), to: z.string(), nudges: z.array(NudgeStat) })
export type NudgeStats = z.output<typeof NudgeStats>

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** The middle value (the mean of the two middle ones for an even count), or null for none. */
export function median(values: readonly number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length === 0) return null
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? null)
    : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2)
}

const zero = (): Record<string, number> => Object.fromEntries(NUDGE_RESULTS.map((r) => [r, 0]))

/** A range of owner days that doesn't fit: the message says why. */
export class StatsRangeError extends Error {
  override name = 'StatsRangeError'
}

export class NudgeStatsReader {
  readonly #db: Db
  readonly #timeZone: () => string
  readonly #now: () => Date

  constructor(deps: { db: Db; timeZone: () => string; now?: () => Date }) {
    this.#db = deps.db
    this.#timeZone = deps.timeZone
    this.#now = deps.now ?? (() => new Date())
  }

  today(): string {
    return dayKey(this.#now(), this.#timeZone())
  }

  /** The last `days` owner days, today included. */
  async lastDays(days: number, nudge?: string): Promise<NudgeStats> {
    const to = this.today()
    return await this.range(addDays(to, 1 - days), to, nudge)
  }

  /** From `from` to `to` (owner days, both included), per nudge, by name. */
  async range(from: string, to: string, nudge?: string): Promise<NudgeStats> {
    if (!isDayKey(from) || !isDayKey(to) || from > to || addDays(from, STATS_MAX_DAYS) <= to) {
      throw new StatsRangeError(
        `from and to are days (YYYY-MM-DD), from first, at most ${String(STATS_MAX_DAYS)} days apart`,
      )
    }
    const t = nudgeOutcomes
    const rows = await this.#db.orm
      .select()
      .from(t)
      .where(
        and(gte(t.day, from), lte(t.day, to), nudge === undefined ? undefined : eq(t.name, nudge)),
      )
      .orderBy(asc(t.name), asc(t.day))
    const names = [...new Set(rows.map((r) => r.name))]
    const nudges = names.map((name): NudgeStat => {
      const mine = rows.filter((r) => r.name === name)
      const outcomes = zero()
      const held = Object.fromEntries(NUDGE_HOLDS.map((h) => [h, 0]))
      const byWeekday: Record<string, Record<string, number>> = {}
      const byHour: Record<string, Record<string, number>> = {}
      for (const r of mine) {
        if (r.held !== null) held[r.held] = (held[r.held] ?? 0) + 1
        if (r.outcome === null) continue
        outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1
        const day = (byWeekday[WEEKDAYS[r.weekday - 1] ?? '?'] ??= zero())
        day[r.outcome] = (day[r.outcome] ?? 0) + 1
        if (r.hour === null) continue
        const hour = (byHour[String(r.hour).padStart(2, '0')] ??= zero())
        hour[r.outcome] = (hour[r.outcome] ?? 0) + 1
      }
      // Only ended runs: an open one's room is still locked, its seconds not yet counted.
      const ended = mine.filter((r) => r.outcome !== null || r.held !== null)
      const locks = ended.filter((r) => r.lockedAt !== null).map((r) => r.lockedSeconds ?? 0)
      const acts = mine.flatMap((r) =>
        r.outcome === 'acted' && r.seconds !== null ? [r.seconds] : [],
      )
      return NudgeStat.parse({
        name,
        portal: mine[0]?.portal ?? '',
        runs: mine.length,
        sent: mine.filter((r) => r.steps > 0).length,
        outcomes,
        held,
        medianSecondsToAct: median(acts),
        locked: {
          runs: locks.length,
          seconds: locks.reduce((a, b) => a + b, 0),
          medianSeconds: median(locks),
        },
        byWeekday,
        byHour,
      })
    })
    return { from, to, nudges }
  }
}
