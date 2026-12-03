// meal.history: adherence stats over ended days, with no AI (#138). Silas does the thinking from
// these numbers, so they are compact and deterministic: the same history gives the same stats.
// Built from the history records (v0.1's meal-history.jsonl lines); a record that doesn't parse
// is skipped, and a day ended twice counts once, with its last record.
import { z } from 'zod'
import { DAYS, HISTORY_DAYS, HISTORY_MAX_DAYS, type history } from '../contract.ts'
import { addDays, keyOf, weekdayOf } from './week.ts'

type Stats = Omit<z.input<typeof history.output>, 'ok' | 'streak'>

/** The assistant cuts a tool result at 8,000 characters; the stats stay well under it. */
export const MAX_STATS_CHARS = 7_000
/** At most this many items are listed; the rest are counted in `moreItems`. */
const MAX_ITEMS = 60
const MISSED_MOST = 5

const DayLine = z.object({
  // A real calendar day, from a date or a date and time.
  date: z
    .string()
    .transform((d) => d.slice(0, 10))
    .pipe(z.iso.date()),
  perfect: z.boolean().catch(false),
  trained: z.array(z.string()).catch([]),
  items: z
    .array(
      z.object({
        group: z.string().catch(''),
        item: z.string().catch(''),
        due: z.boolean().catch(false),
        checked: z.boolean().catch(false),
        optional: z.boolean().catch(false),
      }),
    )
    .catch([]),
})
type DayLine = z.output<typeof DayLine>

/** The ended days a range covers: with no `from`, the last HISTORY_DAYS up to `to`. */
function daysIn(records: readonly unknown[], from?: string, to?: string) {
  const byDate = new Map<string, DayLine>()
  for (const raw of records) {
    const r = DayLine.safeParse(raw)
    if (r.success) byDate.set(r.data.date, r.data)
  }
  const inRange = [...byDate.values()]
    .filter((r) => (from === undefined || r.date >= from) && (to === undefined || r.date <= to))
    .sort((a, b) => a.date.localeCompare(b.date))
  const days = inRange.slice(-(from === undefined ? HISTORY_DAYS : HISTORY_MAX_DAYS))
  return { days, leftOut: from === undefined ? 0 : inRange.length - days.length }
}

/** Counts by key, kept in the order the keys were first met. */
function tally<V>(start: () => V) {
  const map = new Map<string, V>()
  return {
    at(key: string): V {
      const had = map.get(key)
      if (had !== undefined) return had
      const v = start()
      map.set(key, v)
      return v
    },
    entries: (): [string, V][] => [...map.entries()],
  }
}

/** `excused` are the days a cheat meal excuses: the best streak steps over them. */
export function historyStats(
  records: readonly unknown[],
  from?: string,
  to?: string,
  excused: ReadonlySet<string> = new Set(),
): Stats {
  const { days, leftOut } = daysIn(records, from, to)
  const perfectDates = new Set(days.filter((d) => d.perfect).map((d) => d.date))
  const joined = (date: string): boolean => {
    let d = addDays(date, -1)
    while (excused.has(d) && !perfectDates.has(d)) d = addDays(d, -1)
    return perfectDates.has(d)
  }
  let bestStreak = 0
  let run = 0
  for (const d of days) {
    if (d.perfect) run = joined(d.date) ? run + 1 : 1
    else if (!excused.has(d.date)) run = 0
    bestStreak = Math.max(bestStreak, run)
  }

  const items = tally(() => ({ done: 0, due: 0, optional: false }))
  const weekdays = tally(() => ({ days: 0, perfect: 0, done: 0, due: 0 }))
  const training = tally(() => ({ days: 0 }))
  // Newest day first, so the current plan's items lead the list.
  for (const d of [...days].reverse()) {
    const wd = weekdays.at(weekdayOf(d.date))
    wd.days++
    if (d.perfect) wd.perfect++
    for (const split of new Set(d.trained)) training.at(split).days++
    for (const i of d.items) {
      // "Folder: text", or the text alone for a loose food (ADR-0043); old records keep their keys.
      const t = items.at(keyOf(i.group, i.item))
      if (i.optional) t.optional = true
      if (!i.due) continue
      t.due++
      if (i.checked) t.done++
      if (!i.optional) {
        wd.due++
        if (i.checked) wd.done++
      }
    }
  }

  const all = items.entries().filter(([, t]) => t.due > 0)
  const stats: Stats = {
    from: days[0]?.date ?? null,
    to: days.at(-1)?.date ?? null,
    days: days.length,
    leftOut,
    perfectDays: perfectDates.size,
    bestStreak,
    items: all.slice(0, MAX_ITEMS).map(([item, t]) => ({
      item,
      done: t.done,
      due: t.due,
      ...(t.optional ? { optional: true } : {}),
    })),
    moreItems: Math.max(0, all.length - MAX_ITEMS),
    missedMost: all
      .filter(([, t]) => !t.optional && t.due > t.done)
      .map(([item, t]) => ({ item, missed: t.due - t.done }))
      .sort((a, b) => b.missed - a.missed)
      .slice(0, MISSED_MOST),
    weekdays: DAYS.flatMap((day) => {
      const wd = weekdays.entries().find(([k]) => k === day)?.[1]
      return wd === undefined ? [] : [{ day, ...wd }]
    }),
    trainedDays: days.filter((d) => d.trained.length > 0).length,
    training: training.entries().map(([split, t]) => ({ split, days: t.days })),
  }
  // Long item names could still overflow the tool result: the oldest items go first.
  while (JSON.stringify(stats).length > MAX_STATS_CHARS && stats.items.length > 0) {
    stats.items.pop()
    stats.moreItems++
  }
  return stats
}
