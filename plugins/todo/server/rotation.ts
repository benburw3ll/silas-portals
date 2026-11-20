// The rotation: which task comes next, rotating across a few areas so one area never eats the day.
// Pure functions over plain rows, so the rules are tested without a database.
// - The pool: open tasks, resting until no later than today, not on the Stuck shelf, in today's
//   lanes. Tasks in no area ("Anywhere") are always in the pool, as a lane of their own.
// - Today's lanes: the owner's pick (todo.setLanes), else up to MAX_LANES areas with tasks in the
//   pool, those with a repeat chore due first, then the one worked least recently before today.
//   Counting only days before today keeps the auto lanes steady through the day.
// - The next area: the lane whose last block ended longest ago (not worked today counts as the
//   oldest), never the one just worked unless it is the only one with tasks.
// - Within an area: a repeat chore first, then the oldest; one put off with "Not now" today goes
//   last. How often a task was put off never moves it up.
import { MAX_LANES } from '../contract.ts'

/** The lane key of tasks in no area. */
export const ANYWHERE = ''

/** The most picks the rotation offers at once. */
export const MAX_PICKS = 3

/** A third "Not now" in a day rests a task until tomorrow. */
export const NOT_NOW_REST = 3
/** Put off on this many different days, a task moves to the Stuck shelf. */
export const STUCK_DAYS = 3

export interface RotationTask {
  id: string
  areaId: string | null
  repeatDays: number | null
  notBefore: string | null
  status: string
  stuck: boolean
  notNowOn: string | null
  createdAt: string
}

export interface RotationArea {
  id: string
  sort: number
}

/** Whether a task is in the pool today, lanes aside. */
export function inPool(t: RotationTask, today: string): boolean {
  return t.status === 'open' && !t.stuck && (t.notBefore === null || t.notBefore <= today)
}

/** A repeating chore that is in the pool: due. */
export const isDueChore = (t: RotationTask, today: string): boolean =>
  t.repeatDays !== null && inPool(t, today)

const laneOf = (t: RotationTask): string => t.areaId ?? ANYWHERE

/**
 * The rotation's own pick of today's lanes: up to MAX_LANES areas with tasks in the pool, those
 * with a repeat chore due first, then the area worked least recently before today (never worked
 * first), then the owner's order of areas.
 */
export function autoLanes(
  areas: readonly RotationArea[],
  tasks: readonly RotationTask[],
  /** Each area's last day with a work block, before today. */
  lastDayBefore: ReadonlyMap<string, string>,
  today: string,
): string[] {
  const pool = tasks.filter((t) => inPool(t, today))
  const withTasks = areas.filter((a) => pool.some((t) => t.areaId === a.id))
  const due = (a: RotationArea) => pool.some((t) => t.areaId === a.id && t.repeatDays !== null)
  return [...withTasks]
    .sort((a, b) => {
      const chore = Number(due(b)) - Number(due(a))
      if (chore !== 0) return chore
      const da = lastDayBefore.get(a.id) ?? ''
      const db = lastDayBefore.get(b.id) ?? ''
      if (da !== db) return da < db ? -1 : 1
      return a.sort - b.sort
    })
    .slice(0, MAX_LANES)
    .map((a) => a.id)
}

/** Within one area: a repeat chore first, then the oldest; ties by id. */
function byTaskOrder(a: RotationTask, b: RotationTask): number {
  const chore = Number(b.repeatDays !== null) - Number(a.repeatDays !== null)
  if (chore !== 0) return chore
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export interface PickInput {
  tasks: readonly RotationTask[]
  /** Today's lanes, area ids, in their order. */
  lanes: readonly string[]
  today: string
  /** When each lane's last work block today ended (or the running one started), by lane key. */
  lastToday: ReadonlyMap<string, string>
  /** The lane of the block just worked (or running), if any. */
  justWorked: string | null
  /** Tasks never to pick, such as the one running. */
  exclude?: ReadonlySet<string>
  limit?: number
}

/**
 * The rotation's picks, best first: task ids, at most `limit` (MAX_PICKS). One task from each lane
 * in turn, the lanes in rotation order; tasks put off today come after every other.
 */
export function pickNext(input: PickInput): string[] {
  const { today, lanes, lastToday, justWorked } = input
  const limit = input.limit ?? MAX_PICKS
  const exclude = input.exclude ?? new Set<string>()
  const allowed = new Set([...lanes, ANYWHERE])
  const fresh = new Map<string, RotationTask[]>()
  const later = new Map<string, RotationTask[]>()
  for (const t of input.tasks) {
    if (!inPool(t, today) || exclude.has(t.id) || !allowed.has(laneOf(t))) continue
    const into = t.notNowOn === today ? later : fresh
    const list = into.get(laneOf(t)) ?? []
    list.push(t)
    into.set(laneOf(t), list)
  }
  for (const list of [...fresh.values(), ...later.values()]) list.sort(byTaskOrder)

  // Lanes in rotation order: the one just worked last, then the least recently ended today (not
  // worked today is the oldest), then today's lane order with Anywhere after the areas.
  const position = new Map([...lanes, ANYWHERE].map((k, i) => [k, i]))
  const order = [...allowed].sort((a, b) => {
    const just = Number(a === justWorked) - Number(b === justWorked)
    if (just !== 0) return just
    const ta = lastToday.get(a) ?? ''
    const tb = lastToday.get(b) ?? ''
    if (ta !== tb) return ta < tb ? -1 : 1
    return (position.get(a) ?? 0) - (position.get(b) ?? 0)
  })

  const picks: string[] = []
  for (const group of [fresh, later]) {
    const queues = order.map((k) => [...(group.get(k) ?? [])])
    while (picks.length < limit && queues.some((q) => q.length > 0)) {
      for (const q of queues) {
        const t = q.shift()
        if (t !== undefined && picks.length < limit) picks.push(t.id)
      }
    }
  }
  return picks
}

export interface NotNowState {
  notNowOn: string | null
  notNowCount: number
  skipDays: number
  stuck: boolean
  notBefore: string | null
}

/**
 * "Not now" on a task: it goes last for the rest of today. The first one on a new day counts that
 * day; the third in one day rests it until tomorrow; put off on STUCK_DAYS days, it is stuck.
 */
export function notNow(t: NotNowState, today: string, tomorrow: string): NotNowState {
  const sameDay = t.notNowOn === today
  const count = sameDay ? t.notNowCount + 1 : 1
  const skipDays = sameDay ? t.skipDays : t.skipDays + 1
  return {
    notNowOn: today,
    notNowCount: count,
    skipDays,
    stuck: t.stuck || skipDays >= STUCK_DAYS,
    notBefore: count >= NOT_NOW_REST ? tomorrow : t.notBefore,
  }
}

/** A block's length: the task's own, else its area's, else the owner's default. */
export const blockMinutesFor = (
  task: number | null,
  area: number | null | undefined,
  fallback: number,
): number => task ?? area ?? fallback
