// What a habit's daily limit counts (#443): uses, the default, or the amount logged. Pure: the
// status, the history and the streak all read a day's total from here, so the limit in the
// check-in and the limit in the history are the same number.
// - In uses mode every use counts 1, whatever amount it carries.
// - In amount mode a use counts its amount; one without (from before amounts, or logged with
//   "Having one") counts the default product's default dose, or 1 with no products.
// Since #1356 a habit's presets are its first products at their default size (products.ts), so
// the first preset's amount is the default product's default dose.

export interface AmountSettings {
  limitBy: 'uses' | 'amount'
  /** The habit's products at their default size, the default product first. */
  presets: readonly { name: string; amount: number }[]
}

/** The amount of a use logged without one: the default product's default dose. */
export const defaultAmount = (h: AmountSettings): number => h.presets[0]?.amount ?? 1

/** What one use counts toward the day's total. */
export const amountOf = (entry: { amount?: number | null }, h: AmountSettings): number =>
  h.limitBy === 'amount' ? (entry.amount ?? defaultAmount(h)) : 1

/** The size of "one more". */
export const stepOf = (h: AmountSettings): number => (h.limitBy === 'amount' ? defaultAmount(h) : 1)

/** Sums kept to a millionth, so 0.1 + 0.2 is 0.3 against a limit. */
export const tidy = (n: number): number => Math.round(n * 1e6) / 1e6

/** Each day's total from its uses ("had" entries only). */
export function totalsByDay(
  had: readonly { day: string; amount?: number | null }[],
  h: AmountSettings,
): Map<string, number> {
  const totals = new Map<string, number>()
  for (const e of had) totals.set(e.day, tidy((totals.get(e.day) ?? 0) + amountOf(e, h)))
  return totals
}
