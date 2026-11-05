// Calendar days as "YYYY-MM-DD" strings, the owner's days from ctx.dayOf(): plain date math,
// with no time zone involved.
const DAY_MS = 86_400_000
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`)

export const addDays = (day: string, n: number): string =>
  new Date(ms(day) + n * DAY_MS).toISOString().slice(0, 10)

/** Whole days from `from` to `to`: 1 for consecutive days, negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((ms(to) - ms(from)) / DAY_MS)

/** Every day from `from` to `to`, inclusive. */
export function dayRange(from: string, to: string): string[] {
  const n = daysBetween(from, to)
  return Array.from({ length: Math.max(0, n + 1) }, (_, i) => addDays(from, i))
}
