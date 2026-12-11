// A meal ticked by one short message (#1436, ADR-0014), answered by core without the assistant,
// so it costs no AI, the way a weigh-in is (plugins/weight/server/telegram.ts):
// - "meal 2", "ate meal 2", "had meal 2" and "meal 2 done" sent alone (any case, a full stop at
//   the end) are claimed as "/meal 2", which ticks every food of the folder "Meal 2" due on the
//   meal day in progress, its optional foods left as they are. Nothing looser is claimed: "meal 2
//   was huge" still goes to Silas. The claim reads no table.
// - The answer is one line with the day's count, and an Undo button that unticks what it ticked:
//   "/meal undo <date> <meal> <its foods' places>", short enough for Telegram's button data.
// The tick itself lives with the other writes in ./index.ts; this file holds the words.

/** "meal 2", "ate meal 2", "had meal 2", "meal 2 done": the whole message, the meal's number. */
const CLAIM = /^\s*(?:(?:ate|had)\s+meal\s+(\d{1,2})|meal\s+(\d{1,2})(?:\s+done)?)\s*\.?\s*$/i

/** The meal's number a whole message names, as /meal's argument, or null to leave it to Silas. */
export function claimMeal(text: string): string | null {
  const m = CLAIM.exec(text)
  return m?.[1] ?? m?.[2] ?? null
}

/**
 * A folder's meal number: "Meal 2" is 2, and so is a name the PDF import gives with more after it
 * ("Meal 2 - post workout", "Meal 2 (post workout)"); a folder with any other name has none.
 */
export function mealNumber(folder: string | null): number | null {
  const m =
    folder === null ? null : /^\s*meal\s*(\d{1,2})(?:\s*$|\s*[-–—:(,]|\s+\p{L})/iu.exec(folder)
  return m?.[1] === undefined ? null : Number(m[1])
}

/** "/meal undo 2026-03-04 2 0,1,3": the day, the meal and its foods' places a tick changed. */
const UNDO = /^undo\s+(\d{4}-\d{2}-\d{2})\s+(\d{1,2})\s+(\d{1,2}(?:,\d{1,2})*)$/i

export type MealArg =
  | { kind: 'list' }
  | { kind: 'tick'; meal: number }
  | { kind: 'undo'; date: string; meal: number; places: number[] }

/** /meal's argument: nothing (the list), a meal's number, or an Undo button's command. */
export function mealArg(arg: string): MealArg {
  const typed = arg.trim()
  if (/^\d{1,2}$/.test(typed)) return { kind: 'tick', meal: Number(typed) }
  const undo = UNDO.exec(typed)
  if (undo?.[1] !== undefined && undo[2] !== undefined && undo[3] !== undefined) {
    return {
      kind: 'undo',
      date: undo[1],
      meal: Number(undo[2]),
      places: undo[3].split(',').map(Number),
    }
  }
  return { kind: 'list' }
}

/** The day's count, as /meal's header and the body's bar count it: "4 of 6 foods today." */
export const countWords = (n: { done: number; due: number }): string =>
  `${String(n.done)} of ${String(n.due)} foods today.`

/** The meals on today's list, for a number that isn't one: "Today's meals: 1, 2 and 3." */
export function mealsWords(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b).map(String)
  if (sorted.length === 0) return 'Today’s list has no numbered meals.'
  const last = sorted.pop() ?? ''
  return `Today’s meals: ${sorted.length === 0 ? last : `${sorted.join(', ')} and ${last}`}.`
}
