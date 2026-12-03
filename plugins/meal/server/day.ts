// One meal day as a list (#1347): the body's Day tab reads any day of the calendar's four weeks
// through meal.day and puts a tick right through meal.tick. A day already ended is read from its
// record, so it shows the foods as they were that day; an item's id there is its place in the
// record's items ("r3"), good for that day only. Pure: the reads and writes are in ./index.ts.
import { PINS } from '../contract.ts'
import { itemsIn, textMatches } from './week.ts'

const RECORD_ID = /^r(\d+)$/

/** An item's id on a day read from its record: its place in the record's items. */
export const recordId = (index: number): string => `r${String(index)}`

/** The place an id names, or null for an id that is none of a record's. */
export function recordIndex(id: string): number | null {
  const m = RECORD_ID.exec(id)
  return m?.[1] === undefined ? null : Number(m[1])
}

/** A record's due items as the day's list: its foods with their folders, then its pins. */
export function listOfRecord(record: unknown) {
  const due = itemsIn(record)
    .map((i, index) => ({ ...i, id: recordId(index) }))
    .filter((i) => i.due)
  const counted = due.filter((i) => !i.optional)
  return {
    foods: due
      .filter((i) => i.group !== PINS)
      .map((i) => ({
        id: i.id,
        item: i.item,
        folder: i.group === '' ? null : i.group,
        optional: i.optional,
        done: i.checked,
      })),
    pins: due
      .filter((i) => i.group === PINS)
      .map((i) => ({ id: i.id, item: i.item, done: i.checked })),
    done: counted.filter((i) => i.checked).length,
    due: counted.length,
  }
}

/** An item of a day's list: `full` is "Folder: text" for a food in a folder, else its text. */
interface DayItem {
  id: string
  text: string
  full: string
  done: boolean
}

/**
 * The items of a day's list some words may name: the one named exactly (a folder's food also as
 * "Folder: text"), else those with that text, else those that contain the words.
 */
export function matchesInDay(
  list: {
    foods: readonly { id: string; item: string; folder: string | null; done: boolean }[]
    pins: readonly { id: string; item: string; done: boolean }[]
  },
  words: string,
): DayItem[] {
  const entries: DayItem[] = [
    ...list.foods.map((f) => ({
      id: f.id,
      text: f.item,
      full: f.folder === null ? f.item : `${f.folder}: ${f.item}`,
      done: f.done,
    })),
    ...list.pins.map((p) => ({ id: p.id, text: p.item, full: p.item, done: p.done })),
  ]
  const { exact, part } = textMatches(entries, words, (e) =>
    e.full === e.text ? [e.text] : [e.text, e.full],
  )
  const q = words.toLowerCase()
  const named = exact.find((e) => e.full.toLowerCase() === q)
  if (named !== undefined) return [named]
  return exact.length > 0 ? exact : part
}

/** The item of a day's list some words name, as /check finds one: the first they may name. */
export const findInDay = (
  list: Parameters<typeof matchesInDay>[0],
  words: string,
): DayItem | undefined => matchesInDay(list, words)[0]
