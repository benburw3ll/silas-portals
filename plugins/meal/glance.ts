// Meal's list in sections (ADR-0043) and its glance view (#388). The sections are the one way
// the day's list is read: a loose food is a row of its own, a folder is gathered at its first
// food, empty folders come last and the pins due last of all, as "Pins"; the widget, the
// scene and /meal all go through here, so they can't drift. Widget-safe: no Node, no React.
import { COMPACT_STATE_TEXT, type DueGlance } from '@silas/sdk'
import { PINS, type Dashboard, type Day, type DayView } from './contract.ts'

/** One section of a list: a loose item, or a folder with its items. */
export type Section<T> = { kind: 'food'; item: T } | { kind: 'folder'; name: string; items: T[] }

/**
 * `items` in their order, in sections: a loose item is one of its own; a folder's items gather
 * where its first one is; a listed folder with no item comes last, empty.
 */
export function sectionsFrom<T>(
  items: readonly { folder: string | null; item: T }[],
  folders: readonly string[],
): Section<T>[] {
  const out: Section<T>[] = []
  const open = new Map<string, T[]>()
  for (const { folder, item } of items) {
    if (folder === null) {
      out.push({ kind: 'food', item })
      continue
    }
    const had = open.get(folder)
    if (had !== undefined) {
      had.push(item)
      continue
    }
    const list = [item]
    open.set(folder, list)
    out.push({ kind: 'folder', name: folder, items: list })
  }
  for (const name of folders) {
    if (open.has(name)) continue
    open.set(name, [])
    out.push({ kind: 'folder', name, items: [] })
  }
  return out
}

export type Row = Dashboard['foods'][number]
/** A row on a day, and whether it is ticked there. */
export interface Item {
  row: Row
  done: boolean
}
/** A folder on a day (or the pins, as "Pins"), with its count. */
export interface Folder {
  kind: 'folder'
  /** Unique among the sections: the pins never meet a folder of their name. */
  key: string
  name: string
  pins: boolean
  items: Item[]
  /** Done of due, optional items left out unless the folder holds nothing else. */
  done: number
  due: number
  complete: boolean
}
export type DaySection = { kind: 'food'; key: string; row: Row; done: boolean } | Folder

const onDay = (r: Row, day: Day): Item | null => {
  const c = r.cells.find((x) => x.day === day)
  return c?.due === true ? { row: r, done: c.done } : null
}

const folderOn = (name: string, pins: boolean, items: Item[]): Folder => {
  const counted = items.some((i) => !i.row.optional) ? items.filter((i) => !i.row.optional) : items
  const done = counted.filter((i) => i.done).length
  return {
    kind: 'folder',
    key: `${pins ? 'pins' : 'folder'}:${name}`,
    name,
    pins,
    items,
    done,
    due: counted.length,
    complete: done === counted.length,
  }
}

/**
 * The day's list: the foods due in order, loose ones as rows and folders in place with their
 * count, every empty folder after them, then the pins due as "Pins".
 */
export function sectionsOn(data: Dashboard, day: Day): DaySection[] {
  const foods = data.foods.flatMap((r) => {
    const item = onDay(r, day)
    return item === null ? [] : [{ folder: r.folder, item }]
  })
  const list = sectionsFrom(foods, data.folders).map((s): DaySection =>
    s.kind === 'food'
      ? { kind: 'food', key: `food:${s.item.row.id}`, row: s.item.row, done: s.item.done }
      : folderOn(s.name, false, s.items),
  )
  const pins = data.pins.flatMap((r) => {
    const item = onDay(r, day)
    return item === null ? [] : [item]
  })
  return pins.length === 0 ? list : [...list, folderOn(PINS, true, pins)]
}

/**
 * A day read through meal.day (#1348) in the same sections: its foods as rows, folders in place
 * with their count, then its pins as "Pins". A day already ended has no empty folders: its list
 * is what its record holds.
 */
export function sectionsOfDay(view: Pick<DayView, 'foods' | 'pins'>): DaySection[] {
  const row = (i: { id: string; item: string }, folder: string | null, optional: boolean): Row => ({
    id: i.id,
    text: i.item,
    folder,
    optional,
    cells: [],
  })
  const foods = view.foods.map((x) => ({
    folder: x.folder,
    item: { row: row(x, x.folder, x.optional), done: x.done },
  }))
  const list = sectionsFrom(foods, []).map((s): DaySection =>
    s.kind === 'food'
      ? { kind: 'food', key: `food:${s.item.row.id}`, row: s.item.row, done: s.item.done }
      : folderOn(s.name, false, s.items),
  )
  const pins = view.pins.map((p) => ({ row: row(p, null, /optional/i.test(p.item)), done: p.done }))
  return pins.length === 0 ? list : [...list, folderOn(PINS, true, pins)]
}

/** The non-optional foods and pins due on a day, and how many of them are done. */
export function countOn(data: Dashboard, day: Day): { due: number; done: number } {
  let due = 0
  let done = 0
  for (const r of [...data.foods, ...data.pins]) {
    const c = r.cells.find((x) => x.day === day)
    if (c?.due !== true || r.optional) continue
    due++
    if (c.done) done++
  }
  return { due, done }
}

/** "oats (80 g)" → the name and the amount; a text with no amount in brackets is all name. */
export function splitItem(text: string): { name: string; amount: string | null } {
  const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(text)
  return m?.[1] === undefined || m[1] === ''
    ? { name: text, amount: null }
    : { name: m[1], amount: m[2] ?? null }
}

/** "1 fail day", "3 fail days": the server's replies, the body and the Fail days tile say it so. */
export const failDaysWords = (n: number): string => `${String(n)} fail ${n === 1 ? 'day' : 'days'}`

/** Meal's due view. */
export const MEAL_NEXT_VIEW = 'next'
/** The Fail days tile: a card (ADR-0032), drawn by ui/index.tsx's `cards`. */
export const MEAL_FAILS_VIEW = 'fails'

/**
 * The day's next check: the first unticked non-optional entry in list order (the foods, then the
 * pins due), its name without the amount and its folder before it ("Breakfast: oats"), with the
 * day's count. No clock time: foods have none. Everything checked, or nothing due: says so.
 */
export function nextFood(data: Dashboard): DueGlance {
  const day = data.cur
  const { due, done } = countOn(data, day)
  if (due === 0) return { title: COMPACT_STATE_TEXT.empty, at: null, state: '' }
  // In the list's own order: a folder's foods sit where the folder is, the pins last.
  const next = sectionsOn(data, day)
    .flatMap((s) =>
      s.kind === 'food'
        ? [{ row: s.row, done: s.done, folder: s.row.folder }]
        : s.items.map((i) => ({ row: i.row, done: i.done, folder: s.pins ? null : s.name })),
    )
    .find((i) => !i.done && !i.row.optional)
  if (next === undefined) return { title: 'Everything checked', at: null, state: 'Done' }
  const { name } = splitItem(next.row.text)
  return {
    title: next.folder === null ? name : `${next.folder}: ${name}`,
    at: null,
    state: `${String(done)} of ${String(due)}`,
  }
}
