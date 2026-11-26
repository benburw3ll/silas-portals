// The console card (ADR-0032): the `card` glance view, "Overview", drawn in a 288 by 80 slot under
// the portal's name, about 258 by 40 for this. Four equal panes in one row, each a number over a
// short label: the Backlog, what was done from it this week, today's done of planned, and how many
// days the oldest Backlog task has waited. The numbers are the board's `counts`; none of them
// carries a state colour (the list never goes bad), and the running timer is the strip's (`now`).
import { useConnection } from '@silas/sdk/react'
import { COMPACT_STATE_TEXT } from '@silas/ui'
import type { CSSProperties, ReactNode } from 'react'
import type { Board } from '../contract.ts'
import { useBoard } from './hooks.ts'
import { ellipsis, muted, number, plainList } from './styles.ts'

type Counts = Board['counts']

/** What a pane shows when it has no number: an empty Backlog has no oldest task. */
const NONE = '--'

interface Pane {
  id: 'backlog' | 'week' | 'today' | 'oldest'
  value: ReactNode
  label: string
  /** The pane's whole sentence, on hover. */
  title: string
}

const row: CSSProperties = {
  ...plainList,
  display: 'grid',
  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
  alignItems: 'center',
  minWidth: 0,
  height: '100%',
  overflow: 'hidden',
}
const pane = (first: boolean): CSSProperties => ({
  display: 'grid',
  gap: 2,
  minWidth: 0,
  paddingLeft: first ? 0 : 10,
  borderLeft: first ? 'none' : '1px solid var(--wb-card-border)',
})
const value: CSSProperties = {
  ...number,
  ...ellipsis,
  fontSize: 18,
  fontWeight: 500,
  lineHeight: '22px',
  color: 'var(--wb-text)',
}
/** The quieter part of a value: "/4" of "1/4", the "d" of "12d". */
const tail: CSSProperties = { color: 'var(--wb-text-muted)' }
const label: CSSProperties = {
  ...ellipsis,
  fontSize: 11,
  lineHeight: '14px',
  color: 'var(--wb-text-muted)',
}

const tasks = (n: number) => `${String(n)} ${n === 1 ? 'task' : 'tasks'}`

/** The four panes, in their order, from the board's counts. */
export function panesOf(c: Counts): Pane[] {
  const oldest = c.oldestBacklogDays
  return [
    {
      id: 'backlog',
      value: String(c.backlog),
      label: 'Backlog',
      title: c.backlog === 0 ? 'Nothing in the Backlog' : `${tasks(c.backlog)} in the Backlog`,
    },
    {
      id: 'week',
      value: String(c.backlogDoneWeek),
      label: 'This week',
      title: `${String(c.backlogDoneWeek)} done from the Backlog this week`,
    },
    {
      id: 'today',
      value: (
        <>
          {c.todayDone}
          <span style={tail}>/{c.todayPlanned}</span>
        </>
      ),
      label: 'Today',
      title:
        c.todayPlanned === 0
          ? 'Nothing on today'
          : `${String(c.todayDone)} of ${tasks(c.todayPlanned)} done today`,
    },
    {
      id: 'oldest',
      value:
        oldest === null ? (
          NONE
        ) : (
          <>
            {oldest}
            <span style={tail}>d</span>
          </>
        ),
      label: 'Oldest',
      title:
        oldest === null
          ? 'Nothing in the Backlog'
          : oldest === 0
            ? 'The oldest Backlog task was added today'
            : `The oldest Backlog task has waited ${String(oldest)} ${oldest === 1 ? 'day' : 'days'}`,
    },
  ]
}

export function OverviewCard() {
  const q = useBoard()
  const offline = useConnection() === 'offline'
  const b = q.data
  if (b === undefined || offline) {
    const words = offline
      ? COMPACT_STATE_TEXT.offline
      : q.isError
        ? COMPACT_STATE_TEXT.failing
        : 'Connecting…'
    return <p style={{ ...muted, margin: 0 }}>{words}</p>
  }
  return (
    <ul data-todo-card="" aria-label="To-do at a glance" style={row}>
      {panesOf(b.counts).map((p, i) => (
        <li key={p.id} data-pane={p.id} title={p.title} style={pane(i === 0)}>
          <span style={value}>{p.value}</span>
          <span style={label}>{p.label}</span>
        </li>
      ))}
    </ul>
  )
}
