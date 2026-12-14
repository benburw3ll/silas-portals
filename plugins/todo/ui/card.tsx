// The console card (ADR-0032, #1315): the `card` glance view, "Overview", drawn in the tile's slot
// window under the portal's name. Two things worth a glance and nothing else. Left: how many
// tasks were done today, as the one large figure, "of N" beside it when anything is planned, and
// a thin line under it filled by done of planned. Right: what is on now with its countdown, else
// the Backlog task that has waited longest with how long (as the `line` and `now` views say it),
// else the next pick with its length, or that today is clear; under it, how many of the Daily
// items are done while the list has any ("2 of 3 daily", #1474) and how many wait in the
// Backlog. No state colour but amber for time's up (the block waits on the owner): the list never
// goes bad, and the tile has no button of its own (the whole tile opens the portal).
import { useConnection } from '@silas/sdk/react'
import { COMPACT_STATE_TEXT } from '@silas/ui'
import type { CSSProperties } from 'react'
import type { Board } from '../contract.ts'
import { waitingPick } from '../glance.ts'
import { useBoard, useClock } from './hooks.ts'
import { ellipsis, muted, number, warnText } from './styles.ts'
import { blockTime, clockFace, picksOf } from './time.ts'

/** What the card's right side says: a title, a quieter line under it, and whether it waits. */
interface CardNow {
  title: string
  detail: string
  /** True for time's up: the one amber state. */
  waits: boolean
}

/**
 * What is on now, for the card: the running block with its countdown (a paused one says so, an
 * untimed one has no end to count to); else "Done for today" on a closed day (#1437); else the
 * Backlog task that has waited longest, with how long; else, with an empty Backlog, the next pick
 * with its length, or that today is clear or empty. Worked out from the block's end at `now`, never counted down.
 */
export function cardNow(b: Board, now: number): CardNow {
  const r = b.running
  if (r !== null) {
    const title = r.kind === 'break' ? 'Break' : r.title
    if (r.pausedAt !== null) return { title, detail: 'paused', waits: false }
    if (r.untimed) return { title, detail: 'on the timer', waits: false }
    const left = blockTime(r, now).left
    return left > 0
      ? { title, detail: `${clockFace(left)} left`, waits: false }
      : { title, detail: "time's up", waits: true }
  }
  // A closed day reads as closed (#1437), ahead of the Backlog's pick.
  if (b.today.closed) return { title: 'Done for today', detail: '', waits: false }
  const waiting = waitingPick(b)
  if (waiting !== null) return { title: waiting.task.title, detail: waiting.words, waits: false }
  const next = picksOf(b)[0]
  if (next !== undefined) {
    return { title: next.title, detail: `next · ${String(next.blockMinutes)} min`, waits: false }
  }
  const title = b.counts.todayPlanned > 0 ? 'All clear for today' : 'Nothing on today'
  return { title, detail: '', waits: false }
}

/** O48: the board with its Daily list; once contract.ts's Board has `daily`, read b.daily. */
type WithDaily = Board & { daily?: { items: readonly { done: boolean }[] } }

/** "2 of 3 daily" while the Daily list has items (the board's `daily`, #1474); null with none. */
export function dailyWords(b: WithDaily): string | null {
  const items = b.daily?.items ?? []
  if (items.length === 0) return null
  const done = items.filter((i) => i.done).length
  return `${String(done)} of ${String(items.length)} daily`
}

/** How much of today's list is done, 0 to 1; nothing planned is nothing to fill. */
export const doneShare = (c: Board['counts']): number =>
  c.todayPlanned === 0 ? 0 : Math.min(1, c.todayDone / c.todayPlanned)

const card: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr)',
  columnGap: 14,
  alignItems: 'center',
  minWidth: 0,
  height: '100%',
  overflow: 'hidden',
}
const figure: CSSProperties = {
  ...number,
  fontSize: 20,
  fontWeight: 500,
  lineHeight: '20px',
  color: 'var(--wb-text)',
  whiteSpace: 'nowrap',
}
/** The quieter part of the figure: "of 4". */
const tail: CSSProperties = { fontSize: 12, color: 'var(--wb-text-muted)' }
const small: CSSProperties = { ...muted, ...ellipsis, fontSize: 11, lineHeight: '13px' }
/** The countdown's digits keep their width as they change, in the line's own face. */
const steady: CSSProperties = { fontVariantNumeric: 'tabular-nums' }
const track: CSSProperties = {
  display: 'block',
  height: 2,
  borderRadius: 1,
  background: 'var(--wb-track)',
  overflow: 'hidden',
}

export function OverviewCard() {
  const q = useBoard()
  const offline = useConnection() === 'offline'
  const now = useClock()
  const b = q.data
  if (b === undefined || offline) {
    const words = offline
      ? COMPACT_STATE_TEXT.offline
      : q.isError
        ? COMPACT_STATE_TEXT.failing
        : 'Connecting…'
    return <p style={{ ...muted, margin: 0 }}>{words}</p>
  }
  const c = b.counts
  const on = cardNow(b, now)
  const waiting = c.backlog === 0 ? null : `${String(c.backlog)} in the Backlog`
  // Daily before the Backlog: it is today's, and the line ends in an ellipsis where it runs out.
  const rest = [dailyWords(b), waiting].filter((w) => w !== null).join(' · ')
  const under = [on.detail === '' ? null : on.detail, rest === '' ? null : rest].filter(
    (w) => w !== null,
  )
  return (
    <div data-todo-card="" role="group" aria-label="To-do at a glance" style={card}>
      <div
        data-pane="done"
        title={
          c.todayPlanned === 0
            ? `${String(c.todayDone)} done today`
            : `${String(c.todayDone)} of ${String(c.todayPlanned)} done today`
        }
        style={{ display: 'grid', gap: 2, minWidth: 52 }}
      >
        <span style={figure}>
          {c.todayDone}
          {c.todayPlanned > 0 && <span style={tail}> of {c.todayPlanned}</span>}
        </span>
        <span aria-hidden style={track}>
          <span
            data-share=""
            style={{
              display: 'block',
              height: '100%',
              width: `${String(Math.round(doneShare(c) * 100))}%`,
              background: 'var(--wb-text-secondary)',
            }}
          />
        </span>
        <span style={small}>done today</span>
      </div>
      <div
        data-pane="now"
        style={{
          display: 'grid',
          gap: 2,
          minWidth: 0,
          paddingLeft: 14,
          borderLeft: '1px solid var(--wb-card-border)',
        }}
      >
        <span
          title={on.title}
          style={{ ...ellipsis, fontSize: 13, lineHeight: '18px', color: 'var(--wb-text)' }}
        >
          {on.title}
        </span>
        {under.length > 0 && (
          <span style={small} title={under.join(' · ')}>
            {on.detail !== '' && (
              <span data-now-detail="" style={on.waits ? warnText : steady}>
                {on.detail}
              </span>
            )}
            {on.detail !== '' && rest !== '' && ' · '}
            {rest}
          </span>
        )}
      </div>
    </div>
  )
}
