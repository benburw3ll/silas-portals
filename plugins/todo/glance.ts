// To-do's glance (#388): the `now` view, what is on now or next, built by the same function the
// server's glance hook and the widget use, so the scene and the widget can't drift; and its own
// `line` view (#1042), what the console's rail says for it. Widget-safe: no Node, no React.
import type { DueGlance, LineGlance } from '@silas/sdk'
import type { Board } from './contract.ts'

/** The glance view the console's strip reads first: what is on now or next. */
export const NOW_VIEW = 'now'

/** The `now` view's state words. */
export const NOW_STATES = {
  running: 'running',
  timeUp: "time's up",
  break: 'break',
  paused: 'paused',
  next: 'next',
  closed: 'done for today',
} as const

/**
 * What is on now: the running block until its end, the break, the next pick from today's list,
 * or "Nothing left today" (the Backlog and the days to come are never picked by themselves). A
 * block past its end reads "time's up", even before the tick has said so.
 */
export function nowGlance(
  board: Pick<Board, 'running' | 'next' | 'tasks' | 'today'>,
  now: Date,
): DueGlance {
  const r = board.running
  if (r !== null) {
    // A paused block counts down to nothing until it is resumed.
    if (r.pausedAt !== null) {
      const title = r.kind === 'break' ? 'Break' : r.title
      return { title, at: null, state: NOW_STATES.paused }
    }
    const up = r.timeUpAt !== null || Date.parse(r.endsAt) <= now.getTime()
    if (r.kind === 'break') {
      return { title: 'Break', at: r.endsAt, state: up ? NOW_STATES.timeUp : NOW_STATES.break }
    }
    // An untimed block has no end to count down to.
    if (r.untimed) return { title: r.title, at: null, state: NOW_STATES.running }
    return { title: r.title, at: r.endsAt, state: up ? NOW_STATES.timeUp : NOW_STATES.running }
  }
  if (board.today.closed) return { title: 'Done for today', at: null, state: NOW_STATES.closed }
  const first = board.tasks.find((t) => t.id === board.next[0])
  return { title: first?.title ?? 'Nothing left today', at: null, state: NOW_STATES.next }
}

/**
 * The `line` view (#1042). Core's free line is the day's daily line, else "No data yet", so a list
 * with open tasks read as empty on any day before the first task was done. This says what the
 * `now` view says while a block runs or today's list has a next task; else what was done today
 * and what waits in the Backlog ("2 done today · 4 in the Backlog", #1315: the two counts worth a
 * glance, where the day's summary sentence used to be); else how many tasks are open, on any day
 * or in the Backlog. Null with no task at all, which core shows as "No data yet". A title it
 * names is one the `now` view already shows.
 */
export function lineGlance(
  board: Pick<Board, 'running' | 'next' | 'tasks' | 'today'>,
  now: Date,
): LineGlance | null {
  if (board.running !== null) {
    const on = nowGlance(board, now)
    return { value: on.title, state: on.state, tone: 'info' }
  }
  const closed = board.today.closed
  const first = closed ? undefined : board.tasks.find((t) => t.id === board.next[0])
  if (first !== undefined) return { value: first.title, state: NOW_STATES.next, tone: 'neutral' }
  const state = closed ? NOW_STATES.closed : ''
  // The board's done tasks are the ones done today.
  const done = board.tasks.filter((t) => t.status === 'done').length
  const waiting = board.tasks.filter((t) => t.status === 'open' && t.day === null).length
  if (done > 0) {
    const words = `${String(done)} done today`
    const value = waiting > 0 ? `${words} · ${String(waiting)} in the Backlog` : words
    return { value, state, tone: 'neutral' }
  }
  const open = board.tasks.filter((t) => t.status === 'open').length
  if (open > 0) return { value: `${String(open)} open`, state, tone: 'neutral' }
  return closed ? { value: 'Done for today', state, tone: 'neutral' } : null
}
