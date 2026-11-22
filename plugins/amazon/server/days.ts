// The days Amazon's order pages write in words ("March 9, 2026", "Arriving tomorrow", "Delivered
// Mar 8"), as the owner's calendar days (YYYY-MM-DD). Pure: no ctx, no clock, no time zone; the
// caller passes the owner's today. English words only: a page in another language gives no day,
// and the reader then counts its card as not understood rather than guess.

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
}

const WEEKDAYS: Readonly<Record<string, number>> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
}

/** The most characters of a line read for a day: a status line is short. */
const LINE_CHARS = 200

const pad = (n: number) => String(n).padStart(2, '0')

/** A calendar day from its parts, or null when there is no such day (February 30). */
function dayOf(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return null
  const d = new Date(Date.UTC(year, month - 1, day))
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null
  return `${String(year)}-${pad(month)}-${pad(day)}`
}

/** A day `n` days after `day` (before, for a negative n). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const at = new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, (d ?? 1) + n))
  return at.toISOString().slice(0, 10)
}

const weekdayOf = (day: string): number => new Date(`${day}T00:00:00.000Z`).getUTCDay()

/** The words and numbers of a line, lower-case, in order. */
const tokensOf = (line: string): string[] =>
  line
    .slice(0, LINE_CHARS)
    .toLowerCase()
    .match(/[a-z]+|\d+/g) ?? []

const isYear = (t: string | undefined) => t !== undefined && /^\d{4}$/.test(t)
const isDayNumber = (t: string | undefined) => t !== undefined && /^\d{1,2}$/.test(t)

/** A month and a day found in the tokens ("nov 3", "3 november"), with the year when given. */
function monthDay(
  tokens: readonly string[],
): { month: number; day: number; year: number | null } | null {
  for (let i = 0; i < tokens.length; i += 1) {
    const month = MONTHS[tokens[i] ?? '']
    if (month === undefined) continue
    const after = tokens[i + 1]
    const before = tokens[i - 1]
    if (isDayNumber(after)) {
      const year = isYear(tokens[i + 2]) ? Number(tokens[i + 2]) : null
      return { month, day: Number(after), year }
    }
    if (isDayNumber(before)) {
      const year = isYear(after) ? Number(after) : null
      return { month, day: Number(before), year }
    }
  }
  return null
}

/**
 * The day a header writes with its year ("March 9, 2026", "9 March 2026", "Mar 9, 2026"), or
 * null when the line holds no whole date.
 */
export function calendarDay(line: string): string | null {
  const found = monthDay(tokensOf(line))
  if (found?.year == null) return null
  return dayOf(found.year, found.month, found.day)
}

/**
 * The day a status line names, near the owner's today: "today", "tomorrow", "yesterday", a
 * weekday (the next one for what is coming, the last one for what came), or a month and a day
 * with or without its year (without, the year that puts it nearest today). Null when it names
 * none. `ahead` says which way a weekday points.
 */
export function statusDay(line: string, today: string, ahead: boolean): string | null {
  const tokens = tokensOf(line)
  if (tokens.includes('today')) return today
  if (tokens.includes('tomorrow')) return addDays(today, 1)
  if (tokens.includes('yesterday')) return addDays(today, -1)
  const found = monthDay(tokens)
  if (found !== null) {
    if (found.year !== null) return dayOf(found.year, found.month, found.day)
    const year = Number(today.slice(0, 4))
    const near = [year - 1, year, year + 1]
      .map((y) => dayOf(y, found.month, found.day))
      .filter((d): d is string => d !== null)
      .sort((a, b) => distance(a, today) - distance(b, today))
    return near[0] ?? null
  }
  for (const t of tokens) {
    const wanted = WEEKDAYS[t]
    if (wanted === undefined) continue
    const now = weekdayOf(today)
    const step = ahead ? (wanted - now + 7) % 7 : -((now - wanted + 7) % 7)
    return addDays(today, step)
  }
  return null
}

/** How many days apart two days are. */
const distance = (a: string, b: string): number =>
  Math.abs(Date.parse(`${a}T00:00:00.000Z`) - Date.parse(`${b}T00:00:00.000Z`)) / 86_400_000
