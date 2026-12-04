// The order of "what next" on today's list (ADR-0055), rotating across the areas on it so one area
// never eats the day. Pure functions over plain rows, so the rules are tested without a database.
// - Today's list: open tasks planned for today or an earlier day (those are carried). Tasks on a
//   day to come and the Backlog (no day) are never picked; starting one is the owner's press.
// - Three tiers, each rotated across areas: the tasks planned for today, then the carried ones,
//   then the ones put off with "Not now" today. Tasks in no area ("Anywhere") are an area of
//   their own, after the owner's areas.
// - The next area: the one whose last block today ended longest ago (not worked today counts as
//   the oldest), never the one just worked unless it is the only one with tasks; ties go by the
//   owner's order of areas.
// - Within an area: a repeat chore first, then the oldest. How often a task was put off never
//   moves it.

/** The area key of tasks in no area. */
export const ANYWHERE = ''

/** The most picks offered at once. */
export const MAX_PICKS = 3

export interface RotationTask {
  id: string
  areaId: string | null
  repeatDays: number | null
  /** The weekdays it repeats on, as stored; a chore too. */
  repeatOn?: string | null
  /** The owner day it is planned for; null is the Backlog. */
  day: string | null
  status: string
  notNowOn: string | null
  createdAt: string
}

/** Whether a task is on today's list: open, and planned for today or an earlier day. */
export const onToday = (t: Pick<RotationTask, 'status' | 'day'>, today: string): boolean =>
  t.status === 'open' && t.day !== null && t.day <= today

/** Open, and planned for a day before today: it shows on today, muted, until settled. */
export const isCarried = (t: Pick<RotationTask, 'status' | 'day'>, today: string): boolean =>
  t.status === 'open' && t.day !== null && t.day < today

const areaOf = (t: RotationTask): string => t.areaId ?? ANYWHERE

/** Within one area: a repeat chore first, then the oldest; ties by id. */
const isChore = (t: RotationTask): boolean => t.repeatDays !== null || (t.repeatOn ?? null) !== null

function byTaskOrder(a: RotationTask, b: RotationTask): number {
  const chore = Number(isChore(b)) - Number(isChore(a))
  if (chore !== 0) return chore
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export interface PickInput {
  tasks: readonly RotationTask[]
  today: string
  /** The owner's areas, ids in their order. */
  areas: readonly string[]
  /** When each area's last work block today ended (or the running one started), by area key. */
  lastToday: ReadonlyMap<string, string>
  /** The area of the block just worked (or running), if any. */
  justWorked: string | null
  /** Tasks never to pick, such as the one running. */
  exclude?: ReadonlySet<string>
  /** MAX_PICKS when not given; Infinity orders the whole of today's list. */
  limit?: number
}

/**
 * The picks from today's list, best first: task ids, at most `limit`. Tier by tier (planned for
 * today, carried, put off today), one task from each area in turn, the areas in rotation order.
 */
export function pickNext(input: PickInput): string[] {
  const { today, lastToday, justWorked } = input
  const limit = input.limit ?? MAX_PICKS
  const exclude = input.exclude ?? new Set<string>()
  const tiers = [0, 1, 2].map(() => new Map<string, RotationTask[]>())
  for (const t of input.tasks) {
    if (!onToday(t, today) || exclude.has(t.id)) continue
    const tier = t.notNowOn === today ? 2 : isCarried(t, today) ? 1 : 0
    const group = tiers[tier]
    if (group === undefined) continue
    group.set(areaOf(t), [...(group.get(areaOf(t)) ?? []), t])
  }
  for (const group of tiers) for (const list of group.values()) list.sort(byTaskOrder)

  // Areas in rotation order: the one just worked last, then the least recently ended today (not
  // worked today is the oldest), then the owner's order with Anywhere after the areas.
  const keys = new Set<string>([...input.areas, ANYWHERE])
  for (const group of tiers) for (const k of group.keys()) keys.add(k)
  const position = new Map([...keys].map((k, i) => [k, k === ANYWHERE ? keys.size : i]))
  const order = [...keys].sort((a, b) => {
    const just = Number(a === justWorked) - Number(b === justWorked)
    if (just !== 0) return just
    const ta = lastToday.get(a) ?? ''
    const tb = lastToday.get(b) ?? ''
    if (ta !== tb) return ta < tb ? -1 : 1
    return (position.get(a) ?? 0) - (position.get(b) ?? 0)
  })

  const picks: string[] = []
  for (const group of tiers) {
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

/** A block's length: the task's own, else its area's, else the owner's default. */
export const blockMinutesFor = (
  task: number | null,
  area: number | null | undefined,
  fallback: number,
): number => task ?? area ?? fallback
