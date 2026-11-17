// A cue before the usual hours (#514): the hours of the owner's day a habit is usually had or
// waited out, from its own log with no AI (ADR-0023), and when a cue a quarter of an hour before
// each is due. Pure: no ctx and no clock here; the job in server/index.ts brings both.
import type { z } from 'zod'
import type { Series } from '../contract.ts'
import { addDays } from './days.ts'
import { hoursOf } from './series.ts'
import type { EntryRow } from './pattern.ts'

/** The days the usual hours are read from: the 28 owner's days before today. */
export const CUE_DAYS = 28
/** Fewer entries than this over those days give no usual hours. */
export const MIN_CUE_ENTRIES = 14
/** An hour counts as usual with at least this many entries in it. */
export const MIN_HOUR_ENTRIES = 4
/** At most this many usual hours a habit. */
export const MAX_USUAL_HOURS = 2
/** How long before a usual hour its cue comes, in minutes. */
export const CUE_LEAD_MINUTES = 15

const DAY_MINUTES = 1440

/** Uses and waits together per hour of the owner's day (0–23), and their total. */
export interface HourCounts {
  counts: readonly number[]
  total: number
}

/** The hour counts the usual hours are read from: the CUE_DAYS days before `today`. */
export function cueCounts(entries: readonly EntryRow[], today: string, timeZone: string) {
  const hours: z.output<typeof Series>['hours'] = hoursOf(
    entries,
    addDays(today, -CUE_DAYS),
    addDays(today, -1),
    timeZone,
  )
  const counts = hours.had.map((n, h) => n + (hours.waited[h] ?? 0))
  return { counts, total: counts.reduce((a, b) => a + b, 0) } satisfies HourCounts
}

/** The minute of the owner's day a usual hour's cue comes: 23:45 for midnight. */
export const cueMinute = (hour: number): number =>
  (hour * 60 - CUE_LEAD_MINUTES + DAY_MINUTES) % DAY_MINUTES

/**
 * A habit's usual hours, earliest first: the MAX_USUAL_HOURS busiest hours with at least
 * MIN_HOUR_ENTRIES entries, once there are MIN_CUE_ENTRIES in all. An hour whose cue would come
 * outside the waking window (`wakeStart` inclusive to `wakeEnd` exclusive) is left out first, so
 * the next busiest can take its place.
 */
export function usualHours(c: HourCounts, wake: { wakeStart: number; wakeEnd: number }): number[] {
  if (c.total < MIN_CUE_ENTRIES) return []
  return c.counts
    .map((n, hour) => ({ n, hour }))
    .filter(({ n, hour }) => {
      const m = cueMinute(hour)
      return n >= MIN_HOUR_ENTRIES && m >= wake.wakeStart && m < wake.wakeEnd
    })
    .sort((a, b) => b.n - a.n || a.hour - b.hour)
    .slice(0, MAX_USUAL_HOURS)
    .map(({ hour }) => hour)
    .sort((a, b) => a - b)
}

/** The usual hours whose cue is due at `minute` of the owner's day: from the cue to the hour. */
export const dueHours = (hours: readonly number[], minute: number): number[] =>
  hours.filter((h) => (minute - cueMinute(h) + DAY_MINUTES) % DAY_MINUTES < CUE_LEAD_MINUTES)

/** A cue's nudge key: the habit's id and the hour, so the check-in's habit id resolves it. */
export const cueKey = (habitId: string, hour: number): string =>
  `${habitId}/${String(hour).padStart(2, '0')}`
