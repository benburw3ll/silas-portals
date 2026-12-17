// The owner's bedtimes over time, as the server, the tile and the body all work them out: the
// 7-night average, how it compares with the week before, and the words for both. A bedtime is a
// clock time ("23:42") on the night's own clock, and every sum is in minutes past noon, so 23:30
// and 00:30 average to midnight, never to noon. Pure: no server code, no clock of its own.

/** A night, by the day the owner woke into from it (WHOOP's cycle start plus 12 hours, #1296). */
export interface Night {
  /** YYYY-MM-DD. */
  date: string
  /** When the owner fell asleep: "23:42". */
  bedtime: string
}

/** An average bedtime and how many nights it is over. */
export interface AverageBedtime {
  average: string | null
  nights: number
}

const DAY_MS = 86_400_000
const DAY_MIN = 1440
const NOON = 720

/** How many nights one average is over. */
export const WEEK = 7
/** The fewest nights in a week for its average to be compared or drawn: two can't speak for one. */
export const MIN_NIGHTS = 3
/** A change under this many minutes reads as none. */
const SAME_MIN = 5

/** Minutes past noon: "23:30" is 690 and "00:30" is 750. */
export function pastNoon(clock: string): number {
  const minutes = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))
  return (minutes + NOON) % DAY_MIN
}

/** The clock time `minutes` past noon: 750 is "00:30". */
export function clockAt(minutes: number): string {
  const all = (Math.round(minutes) + NOON) % DAY_MIN
  return `${String(Math.floor(all / 60)).padStart(2, '0')}:${String(all % 60).padStart(2, '0')}`
}

/** "23:42" as "11:42 PM". */
export function clockText(clock: string): string {
  const hour = Number(clock.slice(0, 2))
  return `${String(hour % 12 === 0 ? 12 : hour % 12)}${clock.slice(2)} ${hour < 12 ? 'AM' : 'PM'}`
}

export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

/** The average over the nights of the 7 days ending on `to`. */
export function weekTo(nights: readonly Night[], to: string): AverageBedtime {
  const from = addDays(to, 1 - WEEK)
  const held = nights.filter((n) => n.date >= from && n.date <= to)
  if (held.length === 0) return { average: null, nights: 0 }
  const sum = held.reduce((all, n) => all + pastNoon(n.bedtime), 0)
  return { average: clockAt(sum / held.length), nights: held.length }
}

/** The newest night's day; null with no night. */
export const newest = (nights: readonly Night[]): string | null =>
  nights.reduce<string | null>((last, n) => (last === null || n.date > last ? n.date : last), null)

/**
 * How many minutes earlier the last 7 nights' average is than the 7 days' before (negative when it
 * is later); null until both weeks have MIN_NIGHTS.
 */
export function earlierBy(nights: readonly Night[]): number | null {
  const to = newest(nights)
  if (to === null) return null
  const [now, before] = [weekTo(nights, to), weekTo(nights, addDays(to, -WEEK))]
  if (now.average === null || before.average === null) return null
  if (now.nights < MIN_NIGHTS || before.nights < MIN_NIGHTS) return null
  return pastNoon(before.average) - pastNoon(now.average)
}

/** "25m earlier", "1h 10m later", or "no change" under 5 minutes. */
export function changeText(earlier: number): string {
  const all = Math.abs(Math.round(earlier))
  if (all < SAME_MIN) return 'no change'
  const [h, m] = [Math.floor(all / 60), all % 60]
  const size = h === 0 ? `${String(m)}m` : m === 0 ? `${String(h)}h` : `${String(h)}h ${String(m)}m`
  return `${size} ${earlier > 0 ? 'earlier' : 'later'}`
}

/** The same in a sentence: "25m earlier than the week before". */
export const sinceTheWeekBefore = (earlier: number): string =>
  Math.abs(earlier) < SAME_MIN
    ? 'about the same as the week before'
    : `${changeText(earlier)} than the week before`

/** Whether a change is enough to be called earlier. */
export const isEarlier = (earlier: number): boolean => earlier >= SAME_MIN
