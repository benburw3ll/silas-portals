// The tables as v0.1's meal files, for the owner's export folders: meal-plan.json,
// meal-tracker.json (with its "Day|Group|Item" tick keys; "Day||Item" for a loose food,
// ADR-0043) and meal-history.jsonl.
import { DAYS, PINS, type Day } from '../contract.ts'
import type { Plan } from './plan.ts'
import type { Tick } from './week.ts'

export const PLAN_FILE = 'meal-plan.json'
export const TRACKER_FILE = 'meal-tracker.json'
export const HISTORY_FILE = 'meal-history.jsonl'

/** meal-tracker.json, as v0.1 wrote it. */
export interface TrackerFile {
  week: string
  cur: Day
  split: Record<string, boolean>
  checks: Record<string, boolean>
  perfect: Record<string, boolean>
  times: Record<string, string>
  trained: string[]
  left: number | null
  top: number | null
}

export const renderHistory = (records: readonly unknown[]): string =>
  records.map((r) => `${JSON.stringify(r)}\r\n`).join('')

/** "legacy:<Group>|<Item>": a tick from v0.1 whose item the plan no longer has. */
const LEGACY = 'legacy:'

/** The (group, item) a tick's id stands for, for v0.1's key. */
function keyFor(plan: Plan, id: string): { group: string; item: string } | null {
  if (id.startsWith(LEGACY)) {
    const rest = id.slice(LEGACY.length)
    const bar = rest.indexOf('|')
    return bar < 0 ? null : { group: rest.slice(0, bar), item: rest.slice(bar + 1) }
  }
  const pin = plan.pins.find((p) => p.id === id)
  if (pin !== undefined) return { group: PINS, item: pin.name }
  const food = plan.foods.find((f) => f.id === id)
  return food === undefined ? null : { group: food.folder ?? '', item: food.text }
}

export interface TickRow extends Tick {
  day: Day
  item: string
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
): TrackerFile {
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
