// The week's rules, ported from v0.1's meal-widget.ps1 (DayDate, PinsFor, ItemsFor, AllFor,
// End-Day, Streak, the "check" command) and its hub's mealDay(). Dates are calendar days
// (YYYY-MM-DD) counted in UTC, so no time zone or clock change moves them.
import { isTimelineDay } from '@silas/sdk'
import { DAYS, PINS, type Day } from '../contract.ts'
import type { Plan, PlanPin } from './plan.ts'

const DAY_MS = 86_400_000

/**
 * The meal day turns over at this local hour, not at midnight, so a late snack still counts for
 * the day before.
 */
export const DAY_TURNS_AT_HOUR = 4

export const addDays = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

/** Whole days from a to b (b − a), both YYYY-MM-DD. */
export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS)

/** Mon..Sun for a date. */
export function weekdayOf(date: string): Day {
  const js = new Date(`${date}T00:00:00Z`).getUTCDay()
  return DAYS[(js + 6) % 7] ?? 'Mon'
}

/** The Monday of a date's week (v0.1's WeekKey). */
export const mondayOf = (date: string): string => addDays(date, -DAYS.indexOf(weekdayOf(date)))

/** The date of a day in a week (v0.1's DayDate). */
export const dayDate = (week: string, day: Day): string => addDays(week, DAYS.indexOf(day))

/**
 * Whether a pin is due on a day (v0.1's PinsFor): on its listed days (any case, as PowerShell's
 * -contains), else every N days counted from its start, never before it.
 */
export function pinDue(pin: PlanPin, week: string, day: Day): boolean {
  if (pin.days !== undefined && pin.days.length > 0) {
    return pin.days.some((d) => d.toLowerCase() === day.toLowerCase())
  }
  if (pin.everyDays !== undefined && pin.start !== undefined) {
    const every = Math.round(pin.everyDays)
    if (every <= 0 || Number.isNaN(Date.parse(`${pin.start.slice(0, 10)}T00:00:00Z`))) return false
    const n = daysBetween(pin.start.slice(0, 10), dayDate(week, day))
    return n >= 0 && n % every === 0
  }
  return false
}

export interface Entry {
  /** The food's folder, '' for a loose food (ADR-0043), or "Pins". */
  group: string
  id: string
  text: string
  pin: boolean
}

/** Every food in list order, then every pin (what v0.1's grid lists). */
export function allEntries(plan: Plan): Entry[] {
  return [
    ...plan.foods.map((f) => ({ group: f.folder ?? '', id: f.id, text: f.text, pin: false })),
    ...plan.pins.map((p) => ({ group: PINS, id: p.id, text: p.name, pin: true })),
  ]
}

/** How the records and the stats name an entry: "Folder: text", or the text alone when loose. */
export const keyOf = (group: string, item: string): string =>
  group === '' ? item : `${group}: ${item}`

/** What's due on a day, in v0.1's order (AllFor): every food, then the pins due. */
export function dueOn(plan: Plan, week: string, day: Day): Entry[] {
  const pins = new Map(plan.pins.map((p) => [p.id, p]))
  return allEntries(plan).filter((e) => {
    const pin = pins.get(e.id)
    return !e.pin || (pin !== undefined && pinDue(pin, week, day))
  })
}

/**
 * Whether a food is optional: the word "optional" in its text, or in its folder's name, which
 * makes every food in it optional (v0.1's perfect day, and set_optional, read it so). One rule
 * for the perfect day, the counts, the lists and the record.
 */
export const optionalItem = (folder: string | null, text: string): boolean =>
  /optional/i.test(`${folder ?? ''}|${text}`)

/** An entry due that a perfect day leaves out: an optional one. */
export const optionalForPerfect = (e: Entry): boolean => optionalItem(e.group, e.text)

/**
 * The streak: perfect days in a row, back from the day before the one in progress. A day a cheat
 * meal `excused` is stepped over: it adds nothing and ends nothing.
 */
export function streak(
  perfect: ReadonlySet<string>,
  excused: ReadonlySet<string>,
  week: string,
  cur: Day,
): number {
  let d = addDays(dayDate(week, cur), -1)
  let n = 0
  while (perfect.has(d) || excused.has(d)) {
    if (perfect.has(d)) n++
    d = addDays(d, -1)
  }
  return n
}

/**
 * What `words` names in a list, any case: the entries one of whose names is exactly the words,
 * and those one of whose names contains them. /check takes the first of either; meal.change_plan
 * refuses words that fit more than one.
 */
export function textMatches<T>(
  list: readonly T[],
  words: string,
  names: (t: T) => readonly string[],
): { exact: T[]; part: T[] } {
  const q = words.toLowerCase()
  const lower = (t: T) => names(t).map((n) => n.toLowerCase())
  return {
    exact: list.filter((t) => lower(t).some((n) => n === q)),
    part: list.filter((t) => lower(t).some((n) => n.includes(q))),
  }
}

/**
 * v0.1's "check": the entry due today named exactly, else the first that contains the words. A
 * food in a folder is also named "Folder: text".
 */
export function findDue(plan: Plan, week: string, day: Day, words: string): Entry | undefined {
  const full = (e: Entry) => (e.pin || e.group === '' ? e.text : `${e.group}: ${e.text}`)
  const { exact, part } = textMatches(dueOn(plan, week, day), words, (e) =>
    e.pin || e.group === '' ? [e.text] : [e.text, full(e)],
  )
  // The words as an entry's full name first: a loose food's bare text names it, not a folder
  // food with the same text.
  const q = words.toLowerCase()
  return exact.find((e) => full(e).toLowerCase() === q) ?? exact[0] ?? part[0]
}

/** The local time as v0.1 writes it ((Get-Date).ToString('s')): "2026-11-04T08:12:33". */
export function localSeconds(at: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  )
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
}

/**
 * The meal day at `at`: the owner's calendar day, or the day before until DAY_TURNS_AT_HOUR on
 * the owner's clock. Read from the local hour, not by taking four hours off: on a day the clocks
 * change, four hours back from 04:00 is 23:00 or 01:00, and the day would turn an hour late or
 * early.
 */
export function mealDayAt(at: Date, timeZone: string): string {
  const local = localSeconds(at, timeZone)
  const day = local.slice(0, 10)
  return Number(local.slice(11, 13)) < DAY_TURNS_AT_HOUR ? addDays(day, -1) : day
}

export interface Tick {
  done: boolean
  checkedAt: string | null
}

/** An extra food as a day's record keeps it (#1344): the food, the reason and the local time. */
export interface RecordExtra {
  food: string
  reason: string | null
  /** The owner's local time, as the record's checkedAt is written; null when not known. */
  at: string | null
  /** The allowed cheat meal, which doesn't make the day a fail day; left out on any other. */
  cheat?: true
}

export interface DayRecord {
  date: string
  weekday: Day
  endedAt: string
  perfect: boolean
  dueCount: number
  doneCount: number
  missed: string[]
  trained: string[]
  /**
   * The day was a fail day: the owner counted it as one, or it had extra food that wasn't a
   * cheat meal. Left out on any other day, as v0.1's lines are.
   */
  failed?: true
  /** The extra food logged that day; left out with none. */
  extras?: RecordExtra[]
  items: {
    group: string
    item: string
    due: boolean
    checked: boolean
    checkedAt: string | null
    optional: boolean
  }[]
}

/**
 * Ends the meal day in progress, as v0.1's End-Day: whether it was perfect (every item due that
 * isn't optional was ticked, something was due, and the owner didn't count it a fail day), and the
 * history line, in v0.1's field order.
 */
export function endOfDay(input: {
  plan: Plan
  week: string
  cur: Day
  ticks: ReadonlyMap<string, Tick>
  trained: readonly string[]
  endedAt: string
  /** The day is a fail day: the owner counted it as one, or it had extra food. */
  failed?: boolean
  /** The extra food logged that day, for the record. */
  extras?: readonly RecordExtra[]
}): { perfect: boolean; record: DayRecord } {
  const { plan, week, cur, ticks } = input
  const date = dayDate(week, cur)
  const due = dueOn(plan, week, cur)
  const dueIds = new Set(due.map((e) => e.id))
  const need = due.filter((e) => !optionalForPerfect(e))
  const done = (id: string) => ticks.get(id)?.done === true
  const failed = input.failed === true
  const isPerfect = !failed && need.length > 0 && need.every((e) => done(e.id))
  const items = allEntries(plan).map((e) => ({
    group: e.group,
    item: e.text,
    due: dueIds.has(e.id),
    checked: done(e.id),
    checkedAt: ticks.get(e.id)?.checkedAt ?? null,
    optional: optionalForPerfect(e),
  }))
  const counted = items.filter((i) => i.due && !i.optional)
  return {
    perfect: isPerfect,
    record: {
      date,
      weekday: cur,
      endedAt: input.endedAt,
      perfect: isPerfect,
      dueCount: counted.length,
      doneCount: counted.filter((i) => i.checked).length,
      missed: counted.filter((i) => !i.checked).map((i) => keyOf(i.group, i.item)),
      trained: [...input.trained],
      ...(failed ? { failed: true as const } : {}),
      ...(input.extras !== undefined && input.extras.length > 0
        ? { extras: [...input.extras] }
        : {}),
      items,
    },
  }
}

/**
 * An ended day's record with a fail day put on it or taken off, for a day marked after it ended.
 * A fail day is never perfect; taken off, the day is perfect again when everything it needed was
 * ticked (by its items as endOfDay counts them, else by its counts, as v0.1's lines have only
 * those). `failed` sits before `items`, where endOfDay writes it.
 */
export function recordWithFail(record: unknown, failed: boolean): Record<string, unknown> {
  const r = (typeof record === 'object' && record !== null ? record : {}) as Record<string, unknown>
  const need = Array.isArray(r.items)
    ? (r.items as { group?: unknown; item?: unknown; due?: unknown; checked?: unknown }[]).filter(
        (i) => i.due === true && !/optional/i.test(`${String(i.group)}|${String(i.item)}`),
      )
    : null
  const perfect =
    !failed &&
    (need === null
      ? typeof r.dueCount === 'number' && r.dueCount > 0 && r.doneCount === r.dueCount
      : need.length > 0 && need.every((i) => i.checked === true))
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(r)) {
    if (key === 'failed') continue
    if (key === 'items' && failed) out.failed = true
    out[key] = key === 'perfect' ? perfect : value
  }
  out.perfect = perfect
  if (failed) out.failed = true
  return out
}

/** One item of a day's record, read leniently. */
export interface RecordItem {
  group: string
  item: string
  due: boolean
  checked: boolean
  checkedAt: string | null
  optional: boolean
}

/** A record's items in their order, read leniently; none for a v0.1 line with only its counts. */
export function itemsIn(record: unknown): RecordItem[] {
  const raw =
    typeof record === 'object' && record !== null ? (record as { items?: unknown }).items : null
  if (!Array.isArray(raw)) return []
  return raw.map((x) => {
    const i = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>
    const item = typeof i.item === 'string' ? i.item : ''
    const group = typeof i.group === 'string' ? i.group : ''
    return {
      group,
      item,
      due: i.due === true,
      checked: i.checked === true,
      checkedAt: typeof i.checkedAt === 'string' ? i.checkedAt : null,
      optional: typeof i.optional === 'boolean' ? i.optional : optionalItem(group, item),
    }
  })
}

/**
 * An ended day's record with one item ticked or unticked after the day ended (meal.tick, or
 * meal.check with a date): the item at `index` of its items, with the counts, what it missed and
 * whether it was perfect worked out again as endOfDay does; a fail day is never perfect. Null when
 * no item due that day sits there.
 */
export function recordWithTick(
  record: unknown,
  index: number,
  done: boolean,
  checkedAt: string,
): Record<string, unknown> | null {
  const r = (typeof record === 'object' && record !== null ? record : {}) as Record<string, unknown>
  if (itemsIn(r)[index]?.due !== true || !Array.isArray(r.items)) return null
  const items = (r.items as unknown[]).map((x, i) =>
    i === index ? { ...(x as object), checked: done, checkedAt: done ? checkedAt : null } : x,
  )
  const due = itemsIn({ items }).filter((i) => i.due)
  const counted = due.filter((i) => !i.optional)
  const need = due.filter((i) => !/optional/i.test(`${i.group}|${i.item}`))
  const next: Record<string, unknown> = {
    perfect: r.failed !== true && need.length > 0 && need.every((i) => i.checked),
    dueCount: counted.length,
    doneCount: counted.filter((i) => i.checked).length,
    missed: counted.filter((i) => !i.checked).map((i) => keyOf(i.group, i.item)),
    items,
  }
  // Each where it sits in the record; one a v0.1 line lacks goes last.
  return {
    ...Object.fromEntries(Object.keys(r).map((k) => [k, k in next ? next[k] : r[k]])),
    ...next,
  }
}

/** An ended day's record's training, read leniently: its split day names, or none. */
export function trainedIn(record: unknown): string[] {
  const t =
    typeof record === 'object' && record !== null ? (record as { trained?: unknown }).trained : []
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string') : []
}

/**
 * An ended day's record with its training put right (meal.train with a date): `trained` replaced
 * where it sits, or added last; nothing else in the record changes, its food and perfect day too.
 */
export function recordWithTraining(
  record: unknown,
  trained: readonly string[],
): Record<string, unknown> {
  const r = (typeof record === 'object' && record !== null ? record : {}) as Record<string, unknown>
  return { ...r, trained: [...trained] }
}

const WEEKDAY_NAMES: Record<Day, string> = {
  Mon: 'monday',
  Tue: 'tuesday',
  Wed: 'wednesday',
  Thu: 'thursday',
  Fri: 'friday',
  Sat: 'saturday',
  Sun: 'sunday',
}

/**
 * The day some words name, never one after `today` (the meal day in progress): "today",
 * "yesterday" (the day before `calendar`, the calendar's meal day, which End day can leave a day
 * behind `today`), a weekday ("mon", "Monday": the latest one up to `today`) or a date that
 * is on the calendar (never 2026-02-30). Undefined when they name no such day.
 */
export function dayNamed(words: string, today: string, calendar: string): string | undefined {
  const word = words.trim().toLowerCase()
  if (word === 'today') return today
  if (word === 'yesterday') return addDays(calendar, -1)
  if (/^\d{4}-\d{2}-\d{2}$/.test(word)) {
    return isTimelineDay(word) && word <= today ? word : undefined
  }
  const day = DAYS.find((d) => word.length >= 3 && WEEKDAY_NAMES[d].startsWith(word))
  if (day === undefined) return undefined
  const back = (DAYS.indexOf(weekdayOf(today)) - DAYS.indexOf(day) + 7) % 7
  return addDays(today, -back)
}

/** The day after, and whether the week rolled over (after Sunday, as v0.1). */
export function nextDay(week: string, cur: Day): { week: string; cur: Day; rolled: boolean } {
  const i = DAYS.indexOf(cur)
  if (i >= 6) return { week: addDays(week, 7), cur: 'Mon', rolled: true }
  return { week, cur: DAYS[i + 1] ?? 'Mon', rolled: false }
}
