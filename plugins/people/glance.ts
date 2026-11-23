// People's glance views (#1007) and the words the body shares with them: how many people are
// kept and the next birthday as a line (the rail and the body's subtitle, #1128), the next
// birthday as a due item, and the Coming up rows (the body's and the console tile's). The
// server's glance hook and the widget build them with these same functions, from a list of
// birthdays already in order (dates.ts' upcomingBirthdays, or people.upcoming), so the scene and
// the body can't drift. Widget-safe: no Node, no React.
import type { DueGlance, LineGlance } from '@silas/sdk'
import { DEFAULT_UPCOMING_DAYS, type UpcomingBirthday } from './contract.ts'
import { inDaysLabel, shortDay } from './dates.ts'

/** The `line` view, in place of the free one: the people kept and a birthday close by. */
export const PEOPLE_LINE_VIEW = 'line'
/** The `due` view: the next birthday, with no clock time (`at` is null). */
export const PEOPLE_NEXT_VIEW = 'next'
/** The `card` view: the Coming up tile, drawn by the widget's `cards.coming`. */
export const PEOPLE_COMING_VIEW = 'coming'

/** How far ahead the views look: every person's next birthday falls within it. */
export const YEAR_DAYS = 366
/** The Coming up tile's rows: the next three birthdays fill a console tile. */
export const TILE_ROWS = 3
/** The Coming up tile's words before anyone has a birthday. */
export const NO_BIRTHDAYS = 'No birthdays yet'
/** The `line` view and the subtitle with nobody kept. */
export const NO_ONE = 'No one yet'

/** The birthdays on the nearest day of the list: one, or several sharing it. */
function nearest(birthdays: readonly UpcomingBirthday[]): UpcomingBirthday[] {
  const first = birthdays[0]
  return first === undefined ? [] : birthdays.filter((b) => b.inDays === first.inDays)
}

/**
 * Names in a sentence, at most `max` of them: "Person A", "Person A and Person B",
 * "Person A, Person B and 2 more", or with `max` 1, "Person A and 1 more".
 */
export function names(birthdays: readonly Pick<UpcomingBirthday, 'name'>[], max: number): string {
  const shown = birthdays.slice(0, Math.max(1, max)).map((b) => b.name)
  const left = birthdays.length - shown.length
  if (left > 0) return `${shown.join(', ')} and ${String(left)} more`
  const last = shown.pop() ?? ''
  return shown.length === 0 ? last : `${shown.join(', ')} and ${last}`
}

/** "Today" or "6d": the days to a birthday in a short value. */
export const daysShort = (n: number): string => (n === 0 ? 'Today' : `${String(n)}d`)

/** "1 person", "12 people". */
const peopleCount = (n: number): string => `${String(n)} ${n === 1 ? 'person' : 'people'}`

/**
 * The line the rail and the body's subtitle both read: "No one yet" with nobody kept; "12 people ·
 * Person B's birthday in 6d" ("… today", or "2 birthdays in 6d" when several share the day) when
 * the nearest birthday is at most DEFAULT_UPCOMING_DAYS away; else "12 people". `count` is the
 * people kept, archived people left out; `birthdays` is in order, nearest first.
 */
export function peopleLine(count: number, birthdays: readonly UpcomingBirthday[]): string {
  if (count <= 0) return NO_ONE
  const kept = peopleCount(count)
  const day = nearest(birthdays)
  const first = day[0]
  if (first === undefined || first.inDays > DEFAULT_UPCOMING_DAYS) return kept
  const whose = day.length === 1 ? `${first.name}'s birthday` : `${String(day.length)} birthdays`
  const when = first.inDays === 0 ? 'today' : `in ${daysShort(first.inDays)}`
  return `${kept} · ${whose} ${when}`
}

/**
 * The `line` view: peopleLine as one sentence (the value; no state of its own, so the rail shows
 * it whole), always neutral: a person or a birthday is never a state to warn about.
 */
export function nextLine(count: number, birthdays: readonly UpcomingBirthday[]): LineGlance {
  return { value: peopleLine(count, birthdays), state: '', tone: 'neutral' }
}

/**
 * The `due` view: title "Person B · Sat 29 Nov", state "in 6 days" or "today", and `at` null: a
 * birthday has no clock time, so the strip never counts down to it. Null with no birthday.
 */
export function nextDue(birthdays: readonly UpcomingBirthday[]): DueGlance | null {
  const day = nearest(birthdays)
  const first = day[0]
  if (first === undefined) return null
  return {
    title: `${names(day, 1)} · ${shortDay(first.on)}`,
    at: null,
    state: inDaysLabel(first.inDays),
  }
}

/** One Coming up row, as the body's list and the console tile show it. */
export interface ComingRow {
  personId: string
  name: string
  /** "Today", else "Sat 29 Nov": the number face. */
  day: string
  /** "turns 40", only when the year is known. */
  turns: string | null
  /** "6d" at the right; empty for today, which the day already says. */
  inDays: string
}

export function comingRow(b: UpcomingBirthday): ComingRow {
  return {
    personId: b.personId,
    name: b.name,
    day: b.inDays === 0 ? 'Today' : shortDay(b.on),
    turns: b.turns === null || b.turns === 0 ? null : `turns ${String(b.turns)}`,
    inDays: b.inDays === 0 ? '' : daysShort(b.inDays),
  }
}

/** The Coming up tile's rows: the next TILE_ROWS birthdays. */
export const tileRows = (birthdays: readonly UpcomingBirthday[]): ComingRow[] =>
  birthdays.slice(0, TILE_ROWS).map(comingRow)
