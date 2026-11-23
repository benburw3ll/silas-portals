// Birthday maths and the words for days, shared by People's server, its widget, the `/people`
// command and the birthday texts, so none of them can drift. Every day is the owner's day as
// YYYY-MM-DD (the server's ctx.dayOf(), the widget's `today` from people.list): "today" always
// comes in as an argument, and the sums run in UTC on those keys, so no clock, time zone or DST
// change moves a day. The words are fixed English, day before month ("Sat 29 Nov"); the owner
// profile carries a time zone but no date format, and a day key needs no zone. Widget-safe: no
// Node, no React.
import type { Birthday, Person, UpcomingBirthday } from './contract.ts'
import { compareNames } from './match.ts'

const MS_PER_DAY = 86_400_000
/** The daily line names the next birthday only when it is at most this many days away. */
export const DAILY_LINE_DAYS = 30
/** A daily line's limit (PortalKnows.dailyLine). */
export const DAILY_LINE_CHARS = 140

/** A birthday's month and day: a stored Birthday or an input whose year may be left out. */
export type MonthDay = Pick<Birthday, 'month' | 'day'>

const parts = (day: string): [number, number, number] => {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number)
  return [y, m, d]
}

const toUtc = (day: string): number => {
  const [y, m, d] = parts(day)
  return Date.UTC(y, m - 1, d)
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0')

/** The day key "YYYY-MM-DD" for a year, a month (1 to 12) and a day of the month. */
export const dayKey = (year: number, month: number, day: number): string =>
  `${pad(year, 4)}-${pad(month)}-${pad(day)}`

export const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0

/** The day a birthday falls on in `year`: 28 February for a 29 February one in a year without it. */
export function birthdayIn(birthday: MonthDay, year: number): string {
  const leapDay = birthday.month === 2 && birthday.day === 29 && !isLeapYear(year)
  return dayKey(year, birthday.month, leapDay ? 28 : birthday.day)
}

/** The birthday's next day on or after `today`: today itself when it is today. */
export function nextBirthday(birthday: MonthDay, today: string): string {
  const [year] = parts(today)
  const thisYear = birthdayIn(birthday, year)
  return thisYear >= today ? thisYear : birthdayIn(birthday, year + 1)
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((toUtc(to) - toUtc(from)) / MS_PER_DAY)

/** The day `n` days after `day` (before it when `n` is negative). */
export const addDays = (day: string, n: number): string =>
  new Date(toUtc(day) + n * MS_PER_DAY).toISOString().slice(0, 10)

/**
 * The age turned on `on`, a day the birthday falls on (from nextBirthday or birthdayIn): null
 * without a year, and null for a year still to come.
 */
export function turns(birthday: { readonly year?: number | null }, on: string): number | null {
  if (birthday.year == null) return null
  const age = parts(on)[0] - birthday.year
  return age < 0 ? null : age
}

/**
 * Everyone not archived whose next birthday is at most `days` days from `today` (today counts as
 * 0), today's first, then the nearest, then by name.
 */
export function upcomingBirthdays(
  people: readonly Person[],
  today: string,
  days: number,
): UpcomingBirthday[] {
  const coming: UpcomingBirthday[] = []
  for (const p of people) {
    if (p.archivedAt !== null || p.birthday === null) continue
    const on = nextBirthday(p.birthday, today)
    const inDays = daysBetween(today, on)
    if (inDays > days) continue
    coming.push({ personId: p.id, name: p.name, on, inDays, turns: turns(p.birthday, on) })
  }
  return coming.sort(
    (a, b) =>
      a.inDays - b.inDays || compareNames(a.name, b.name) || compareNames(a.personId, b.personId),
  )
}

// ---------------------------------------------------------------------------------------------
// Words

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

const monthName = (month: number): string => MONTHS[month - 1] ?? ''

/** "Sat 29 Nov": a coming day with its weekday, as the lists of birthdays show it. */
export function shortDay(day: string): string {
  const [, m, d] = parts(day)
  const weekday = WEEKDAYS[new Date(toUtc(day)).getUTCDay()] ?? ''
  return `${weekday} ${String(d)} ${monthName(m)}`
}

/** "20 Nov 2026": a day with its year, such as the day the owner met someone. */
export function fullDay(day: string): string {
  const [y, m, d] = parts(day)
  return `${String(d)} ${monthName(m)} ${String(y)}`
}

/** A birthday as it is known: "15 Apr", or "15 Apr 1990" with the year. */
export function birthdayLabel(birthday: MonthDay & { readonly year?: number | null }): string {
  const md = `${String(birthday.day)} ${monthName(birthday.month)}`
  return birthday.year == null ? md : `${md} ${String(birthday.year)}`
}

/** "today", "in 1 day", "in 12 days". */
export function inDaysLabel(n: number): string {
  if (n === 0) return 'today'
  return n === 1 ? 'in 1 day' : `in ${String(n)} days`
}

/** "Person A (turns 40)", or just the name without a year. */
export const nameWithAge = (b: Pick<UpcomingBirthday, 'name' | 'turns'>): string =>
  b.turns === null ? b.name : `${b.name} (turns ${String(b.turns)})`

/** At most `max` characters, cut at a word and marked with "…". */
function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const space = text.lastIndexOf(' ', max - 1)
  return `${text.slice(0, space > 0 ? space : max - 1).trimEnd()}…`
}

/** "Birthday today: A · B · +2 more": as many whole names as fit, and how many were left out. */
function fitList(prefix: string, items: readonly string[]): string {
  for (let shown = items.length; shown > 1; shown--) {
    const left = items.length - shown
    const line = `${prefix}${items.slice(0, shown).join(' · ')}${left > 0 ? ` · +${String(left)} more` : ''}`
    if (line.length <= DAILY_LINE_CHARS) return line
  }
  const left = items.length - 1
  return clip(
    `${prefix}${items[0] ?? ''}${left > 0 ? ` · +${String(left)} more` : ''}`,
    DAILY_LINE_CHARS,
  )
}

/**
 * People's daily line: "Birthday today: Person A (turns 40)", several joined with " · ", else
 * "Next birthday: Person A in 3 days" within DAILY_LINE_DAYS, else null. At most
 * DAILY_LINE_CHARS; archived people left out.
 */
export function dailyLine(people: readonly Person[], today: string): string | null {
  const coming = upcomingBirthdays(people, today, DAILY_LINE_DAYS)
  const todays = coming.filter((b) => b.inDays === 0)
  if (todays.length > 0) return fitList('Birthday today: ', todays.map(nameWithAge))
  const next = coming[0]
  if (next === undefined) return null
  return clip(`Next birthday: ${next.name} ${inDaysLabel(next.inDays)}`, DAILY_LINE_CHARS)
}
