// To-do's glance (#388): the `now` view, what is on now or next, built by the same function the
// server's glance hook and the widget use, so the scene and the widget can't drift. Widget-safe:
// no Node, no React.
import type { DueGlance } from '@silas/sdk'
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
