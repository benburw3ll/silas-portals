// Times and words for the timer and the list: pure, so the body, the console card and the tests
// share them. The countdown is always recomputed from the block's endsAt, never counted down.
import type { Board, Session, Task, TrailBlock } from '../contract.ts'
import type { z } from 'zod'

/** "14:59", or "1:02:03" from an hour: a whole number of seconds, never below zero. */
export function clockFace(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  const rest = `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  return h > 0 ? `${String(h)}:${rest}` : rest
}

/** Where a block stands at `now`: the seconds left (rounded up, so a new block reads 15:00), or over. */
export function blockTime(
  session: Pick<Session, 'endsAt'>,
  now: number,
): { left: number; over: number } {
  const ms = Date.parse(session.endsAt) - now
  return {
    left: ms > 0 ? Math.ceil(ms / 1000) : 0,
    over: ms > 0 ? 0 : Math.floor(-ms / 1000),
  }
}

/** "14:35": a time of day on the 24-hour clock, in the owner's zone (the screen's until it loads). */
export function timeOfDay(iso: string, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(Date.parse(iso))
}

/** "40 min", "1 h 40 min", "2 h". */
export function durationWords(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  if (m < 60) return `${String(m)} min`
  const h = Math.floor(m / 60)
  return m % 60 === 0 ? `${String(h)} h` : `${String(h)} h ${String(m % 60)} min`
}

/** "1 block", "5 blocks". */
export const blocksWord = (n: number) => (n === 1 ? '1 block' : `${String(n)} blocks`)

/**
 * A date field's value as a day to move to, or null: only a whole day from `today` on. Typing a
 * year, Chromium's field changes with each digit ("0002-12-25", then "0020-12-25"…), and each
 * of those would be sent and refused as gone by.
 */
export const pickedDay = (value: string, today: string): string | null =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= today ? value : null

/** The day `days` after a "YYYY-MM-DD" day. */
export const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

const MIDDAY = 'T12:00:00Z'

/** "Today", "Tomorrow", "Yesterday", else the weekday's name ("Thursday"). */
export function dayName(day: string, today: string): string {
  if (day === today) return 'Today'
  if (day === addDays(today, 1)) return 'Tomorrow'
  if (day === addDays(today, -1)) return 'Yesterday'
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', timeZone: 'UTC' }).format(
    Date.parse(`${day}${MIDDAY}`),
  )
}

/** "Mar 2" (or "2 Mar"), in the screen's own words: a day key read in UTC, so no zone moves it. */
export const dateWords = (day: string): string =>
  new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    Date.parse(`${day}${MIDDAY}`),
  )

/** "Mon", in the screen's own words; a day key read in UTC, so no zone moves it. */
export const weekdayWords = (day: string): string =>
  new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' }).format(
    Date.parse(`${day}${MIDDAY}`),
  )

/** Whole days from one "YYYY-MM-DD" day to another: 3 from Feb 27 to Mar 2. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}${MIDDAY}`) - Date.parse(`${from}${MIDDAY}`)) / 86_400_000)

/**
 * A past day in a word, for a photo's date: "today", "yesterday", "3 days ago" within the week,
 * else its date ("Feb 10"). Lower case, to sit inside a line; the caller capitalises a lead.
 */
export function pastDayWords(day: string, today: string): string {
  const n = daysBetween(day, today)
  if (n <= 0) return 'today'
  if (n === 1) return 'yesterday'
  return n < 7 ? `${String(n)} days ago` : dateWords(day)
}

/**
 * The day header's two parts, so the weekday shows on every day: the name ("Today", "Wednesday")
 * and the line beside it. Today, tomorrow and yesterday name the weekday on that line ("Sun, Nov
 * 22"); any other day's name is its weekday already, so its line is the date alone ("Nov 25").
 */
export function dayHeader(day: string, today: string): { name: string; weekday: string | null } {
  const near = day === today || day === addDays(today, 1) || day === addDays(today, -1)
  return { name: dayName(day, today), weekday: near ? weekdayWords(day) : null }
}

/**
 * Today's list from the board, in the board's order: the open tasks planned for today or before
 * (the earlier ones are carried) and the ones done today (ADR-0055).
 */
export const todaysTasks = (b: Board): Task[] =>
  b.tasks.filter(
    (t) => t.status === 'done' || (t.status === 'open' && t.day !== null && t.day <= b.day),
  )

/** The Backlog from the board: the open tasks on no day. */
export const backlogOf = (b: Board): Task[] =>
  b.tasks.filter((t) => t.status === 'open' && t.day === null)

type Block = z.infer<typeof TrailBlock>

/** Work blocks on today's trail (a break isn't one). */
export const workBlocks = (blocks: readonly Block[]) => blocks.filter((b) => b.kind === 'work')

/** The rotation's picks as tasks, best first, without the one that runs now. */
export function picksOf(b: Board): Task[] {
  const byId = new Map(b.tasks.map((t) => [t.id, t]))
  const running = b.running?.taskId ?? null
  return b.next
    .filter((id) => id !== running)
    .map((id) => byId.get(id))
    .filter((t): t is Task => t?.status === 'open')
}

/** A word for how a block ended: never a failure. */
export const OUTCOME_WORD: Record<NonNullable<Block['outcome']> | 'running', string> = {
  done: 'done',
  switched: 'moved on',
  stopped: 'stopped',
  ranLong: 'ran long',
  running: 'running',
}
