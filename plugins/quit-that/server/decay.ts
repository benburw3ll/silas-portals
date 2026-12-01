// How much of a habit is still in the owner now (#1362): an estimate from the half-life the owner
// gave for the habit, and nothing else. Pure, with no AI and no clock of its own: the sum over the
// uses of the last HALF_LIVES half-lives of amount × 0.5^(minutes since ÷ half-life). It means no
// level: no advice and no message at any value.

/** The half-lives a use still counts for: past them it adds about 3 % of itself, so none. */
export const HALF_LIVES = 5

/**
 * What is left of `uses` at `now`, in their unit, unrounded. A use's `amount` is its dose (the
 * caller gives the default dose for one logged without); uses after `now` count nothing.
 */
export function remaining(
  uses: readonly { at: string; amount: number }[],
  halfLifeMinutes: number,
  now: Date,
): number {
  let sum = 0
  for (const u of uses) {
    const minutes = (now.getTime() - Date.parse(u.at)) / 60_000
    if (minutes < 0 || minutes > HALF_LIVES * halfLifeMinutes) continue
    sum += u.amount * 0.5 ** (minutes / halfLifeMinutes)
  }
  return sum
}

/** The estimate as a status gives it: rounded to a whole unit. */
export const inYouNow = (
  uses: readonly { at: string; amount: number }[],
  halfLifeMinutes: number,
  now: Date,
): number => Math.round(remaining(uses, halfLifeMinutes, now))

/** The days of entries an estimate needs: the HALF_LIVES half-lives before now, and today. */
export const daysFor = (halfLifeMinutes: number): number =>
  Math.ceil((HALF_LIVES * halfLifeMinutes) / 1440) + 1
