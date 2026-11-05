// v0.1's meal files and the tables, both ways: data\meal-plan.json, meal-tracker.json (with its
// "Day|Group|Item" tick keys) and meal-history.jsonl. Shadow mode reads them; parity compares
// them with the tables as data, not bytes (v0.1 reads them with ConvertFrom-Json); a rollback
// export writes them back.
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { DAYS, Day, LegacyPlan, PINS } from '../contract.ts'
import type { Plan } from './plan.ts'
import type { Tick } from './week.ts'

export const PLAN_FILE = 'meal-plan.json'
export const TRACKER_FILE = 'meal-tracker.json'
export const HISTORY_FILE = 'meal-history.jsonl'

const stripBom = (s: string) => s.replace(/^\uFEFF/, '')

const Bools = z.record(z.string(), z.boolean()).catch({})

export const LegacyTracker = z.object({
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  cur: Day,
  split: Bools.default({}),
  checks: Bools.default({}),
  perfect: Bools.default({}),
  times: z.record(z.string(), z.string()).catch({}).default({}),
  trained: z.array(z.string()).catch([]).default([]),
  left: z.number().nullable().catch(null).default(null),
  top: z.number().nullable().catch(null).default(null),
})
export type LegacyTracker = z.output<typeof LegacyTracker>

export function parsePlan(text: string): LegacyPlan {
  return LegacyPlan.parse(JSON.parse(stripBom(text)))
}

export function parseTracker(text: string): LegacyTracker {
  return LegacyTracker.parse(JSON.parse(stripBom(text)))
}

/** One record per non-empty line. */
export function parseHistory(text: string): unknown[] {
  return stripBom(text)
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(stripBom(l)) as unknown)
}

export const renderHistory = (records: readonly unknown[]): string =>
  records.map((r) => `${JSON.stringify(r)}\r\n`).join('')

/** "legacy:<Group>|<Item>": a v0.1 tick the plan no longer has. */
const LEGACY = 'legacy:'

/** "Mon|Meal 1|Rice (1 cup)" → day, group, item (the item may hold "|" itself). */
function splitKey(key: string): { day: Day; group: string; item: string } | null {
  const a = key.indexOf('|')
  const b = a < 0 ? -1 : key.indexOf('|', a + 1)
  if (b < 0) return null
  const day = Day.safeParse(key.slice(0, a))
  return day.success ? { day: day.data, group: key.slice(a + 1, b), item: key.slice(b + 1) } : null
}

/** The id v0.1's (group, item) names in this plan: a pin by name, an item by group and text. */
function idFor(plan: Plan, group: string, item: string): string {
  if (group === PINS) {
    const pin = plan.pins.find((p) => p.name === item)
    if (pin !== undefined) return pin.id
  } else {
    const found = plan.groups.find((g) => g.name === group)?.items.find((i) => i.text === item)
    if (found !== undefined) return found.id
  }
  return `${LEGACY}${group}|${item}`
}

/** The (group, item) a tick's id stands for, for v0.1's key. */
function keyFor(plan: Plan, id: string): { group: string; item: string } | null {
  if (id.startsWith(LEGACY)) {
    const rest = id.slice(LEGACY.length)
    const bar = rest.indexOf('|')
    return bar < 0 ? null : { group: rest.slice(0, bar), item: rest.slice(bar + 1) }
  }
  const pin = plan.pins.find((p) => p.id === id)
  if (pin !== undefined) return { group: PINS, item: pin.name }
  for (const g of plan.groups) {
    const i = g.items.find((x) => x.id === id)
    if (i !== undefined) return { group: g.name, item: i.text }
  }
  return null
}

export interface TickRow extends Tick {
  day: Day
  item: string
}

/** v0.1's ticks and their times as rows keyed by item id. */
export function ticksFromLegacy(plan: Plan, t: LegacyTracker): TickRow[] {
  const rows = new Map<string, TickRow>()
  for (const [key, done] of Object.entries(t.checks)) {
    const k = splitKey(key)
    if (k === null) continue
    const item = idFor(plan, k.group, k.item)
    rows.set(`${k.day}|${item}`, { day: k.day, item, done, checkedAt: t.times[key] ?? null })
  }
  return [...rows.values()]
}

export interface StateRow {
  week: string
  cur: Day
  split: Record<string, boolean>
  trained: string[]
  left: number | null
  top: number | null
}

/** The tracker as v0.1 writes it, from the tables. */
export function trackerOf(
  plan: Plan,
  state: StateRow,
  ticks: readonly TickRow[],
  perfect: readonly string[],
): LegacyTracker {
  const checks: Record<string, boolean> = {}
  const times: Record<string, string> = {}
  const order = (t: TickRow) => DAYS.indexOf(t.day)
  for (const t of [...ticks].sort((a, b) => order(a) - order(b))) {
    const k = keyFor(plan, t.item)
    if (k === null) continue
    const key = `${t.day}|${k.group}|${k.item}`
    checks[key] = t.done
    if (t.checkedAt !== null) times[key] = t.checkedAt
  }
  return {
    week: state.week,
    cur: state.cur,
    split: { ...state.split },
    checks,
    perfect: Object.fromEntries(perfect.map((d) => [d, true])),
    times,
    trained: [...state.trained],
    left: state.left,
    top: state.top,
  }
}

/** Which of v0.1's files differ from what the tables would write: "plan", "tracker", "history". */
export function parityParts(
  mine: { plan: LegacyPlan; tracker: LegacyTracker; history: readonly unknown[] },
  theirs: { plan: LegacyPlan | null; tracker: LegacyTracker | null; history: readonly unknown[] },
): string[] {
  const parts: string[] = []
  if (theirs.plan !== null && !isDeepStrictEqual(mine.plan, theirs.plan)) parts.push('plan')
  // v0.1 only ever stores true in "perfect"; compare the days.
  const norm = (t: LegacyTracker) => ({
    ...t,
    perfect: Object.keys(t.perfect)
      .filter((d) => t.perfect[d])
      .sort(),
  })
  if (theirs.tracker !== null && !isDeepStrictEqual(norm(mine.tracker), norm(theirs.tracker))) {
    parts.push('tracker')
  }
  if (!isDeepStrictEqual(mine.history, theirs.history)) parts.push('history')
  return parts
}
