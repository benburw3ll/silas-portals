// To-do's glance (#388): the `now` view, what is on now or next, built by the same function the
// server's glance hook and the widget use, so the scene and the widget can't drift; and its own
// `line` view (#1042), what the console's rail says for it. Widget-safe: no Node, no React.
import type { DueGlance, LineGlance } from '@silas/sdk'
import type { Board, Task } from './contract.ts'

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

/** What a glance reads of the board. */
export type GlanceBoard = Pick<Board, 'running' | 'next' | 'tasks' | 'today'> & {
  counts: Pick<Board['counts'], 'oldestBacklogDays'>
}

/**
 * The open Backlog task that has waited longest: the one made first. A task keeps no time it went
 * into the Backlog, so "waited" counts from when it was made. Undefined with an empty Backlog.
 */
export function oldestBacklog(tasks: readonly Task[]): Task | undefined {
  let oldest: Task | undefined
  for (const t of tasks) {
    if (t.status !== 'open' || t.day !== null) continue
    const older =
      oldest === undefined ||
      t.createdAt < oldest.createdAt ||
      (t.createdAt === oldest.createdAt && t.id < oldest.id)
    if (older) oldest = t
  }
  return oldest
}

/** "waiting since today", "waiting since yesterday", "waiting 12 days": whole owner days. */
export function waitingWords(days: number): string {
  if (days <= 0) return 'waiting since today'
  if (days === 1) return 'waiting since yesterday'
  return `waiting ${String(days)} days`
}

/**
 * The tile's pick while nothing runs: the open Backlog task that has waited longest, with how long
 * in owner days (the board's `counts.oldestBacklogDays`, counted with ctx.dayOf() from the same
 * task). Null with an empty Backlog, where the tile falls back to today's next pick.
 */
export function waitingPick(board: GlanceBoard): { task: Task; words: string } | null {
  const task = oldestBacklog(board.tasks)
  if (task === undefined) return null
  return { task, words: waitingWords(board.counts.oldestBacklogDays ?? 0) }
}

/**
 * What is on now: the running block until its end, or the break; else "Done for today" once the
 * day is closed (#1437); else the Backlog task that has waited longest ("waiting 12 days"); else,
 * with an empty Backlog, the next pick from today's list, or "Nothing left today". A block past its end reads
 * "time's up", even before the tick has said so.
 */
export function nowGlance(board: GlanceBoard, now: Date): DueGlance {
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
  // A closed day reads as closed (#1437), ahead of the Backlog's pick.
  if (board.today.closed) return { title: 'Done for today', at: null, state: NOW_STATES.closed }
  const waiting = waitingPick(board)
  if (waiting !== null) return { title: waiting.task.title, at: null, state: waiting.words }
  const first = board.tasks.find((t) => t.id === board.next[0])
  // Nothing left has no state word, so the console never names it as what is next (#1433).
  if (first === undefined) return { title: 'Nothing left today', at: null, state: '' }
  return { title: first.title, at: null, state: NOW_STATES.next }
}

/**
 * The `line` view (#1042), the tile's one-line form. Core's free line is the day's daily line,
 * else "No data yet", so a list with open tasks read as empty on any day before the first task
 * was done. This says what the `now` view says while a block runs; else, on an open day, the
 * Backlog task that has waited longest, with how long, then today's next task; else what was done today ("2 done
 * today"); else how many tasks are open on the days to come. Null with no task at all, which core
 * shows as "No data yet". A title it names is one the `now` view already shows.
 */
export function lineGlance(board: GlanceBoard, now: Date): LineGlance | null {
  if (board.running !== null) {
    const on = nowGlance(board, now)
    return { value: on.title, state: on.state, tone: 'info' }
  }
  // The board's done tasks are the ones done today.
  const done = board.tasks.filter((t) => t.status === 'done').length
  // A closed day reads as closed (#1437), ahead of the Backlog's pick: "Done for today · 2 done".
  if (board.today.closed) {
    return {
      value: 'Done for today',
      state: done > 0 ? `${String(done)} done` : '',
      tone: 'neutral',
    }
  }
  const waiting = waitingPick(board)
  if (waiting !== null) return { value: waiting.task.title, state: waiting.words, tone: 'neutral' }
  const first = board.tasks.find((t) => t.id === board.next[0])
  if (first !== undefined) return { value: first.title, state: NOW_STATES.next, tone: 'neutral' }
  if (done > 0) return { value: `${String(done)} done today`, state: '', tone: 'neutral' }
  const open = board.tasks.filter((t) => t.status === 'open').length
  if (open > 0) return { value: `${String(open)} open`, state: '', tone: 'neutral' }
  return null
}
