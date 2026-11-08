// Meal's glance view (#388): the day's next check, from the same meals the widget lists (mealsOn
// is the widget's own grouping), so the scene and the widget can't drift. Widget-safe: no Node, no
// React.
import { COMPACT_STATE_TEXT, type DueGlance } from '@silas/sdk'
import type { Dashboard, Day } from './contract.ts'

type Row = Dashboard['groups'][number]['rows'][number]
export interface Meal {
  /** Unique among the rows: a group named "Supplements" never meets the pins row. */
  key: string
  name: string
  pins: boolean
  items: { row: Row; done: boolean }[]
  /** Done of due, optional items left out as countOn and the streak leave them out. */
  done: number
  due: number
  complete: boolean
}

/** The meals with anything due on a day (the pins last, as "Supplements"), each with its count. */
export function mealsOn(data: Dashboard, day: Day): Meal[] {
  const meals = data.groups.flatMap((g) => {
    const items = g.rows.flatMap((r) => {
      const c = r.cells.find((x) => x.day === day)
      return c?.due === true ? [{ row: r, done: c.done }] : []
    })
    if (items.length === 0) return []
    // A meal of only optional items counts them all, so it still reads "1 of 2".
    const counted = items.some((i) => !i.row.optional)
      ? items.filter((i) => !i.row.optional)
      : items
    const done = counted.filter((i) => i.done).length
    return [
      {
        key: `${g.pins ? 'pins' : 'meal'}:${g.name}`,
        name: g.pins ? 'Supplements' : g.name,
        pins: g.pins,
        items,
        done,
        due: counted.length,
        complete: done === counted.length,
      },
    ]
  })
  return [...meals.filter((m) => !m.pins), ...meals.filter((m) => m.pins)]
}

/** Meal's one glance view. */
export const MEAL_NEXT_VIEW = 'next'

/**
 * The day's next check: the first meal with something left, with how much of it is done. No
 * clock time: meals have none. Everything checked, or nothing due: says so.
 */
export function nextMeal(data: Dashboard): DueGlance {
  const meals = mealsOn(data, data.cur).filter((m) => !m.pins)
  if (meals.length === 0) return { title: COMPACT_STATE_TEXT.empty, at: null, state: '' }
  const next = meals.find((m) => !m.complete)
  if (next === undefined) return { title: 'Everything checked', at: null, state: 'Done' }
  return { title: next.name, at: null, state: `${String(next.done)} of ${String(next.due)}` }
}
