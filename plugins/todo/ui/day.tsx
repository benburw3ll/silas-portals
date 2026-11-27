// The day and the Backlog (ADR-0055). The day: a header with ‹ and › (one day at a time) and a
// way back to today, then its rows in the server's order. Today reads the board: the open tasks
// planned for today, then the ones carried from earlier days as one muted group (Keep all,
// Backlog all), then the ones ticked today, still ticked. Another day reads todo.days. The
// Backlog: the open tasks on no day, each with its length and a one-press start.
import { Button, Num } from '@silas/ui'
import { useContext, useId, type CSSProperties } from 'react'
import { settle, type Board, type Task } from '../contract.ts'
import { BACKLOG_ZONE, useDropZone } from './drag.tsx'
import { useChange, useDay } from './hooks.ts'
import { AreaFilter, Rows, useNarrowed } from './list.tsx'
import { DoneTally } from './numbers.tsx'
import {
  alertLine,
  cap,
  heading,
  iconButton,
  muted,
  quiet,
  weekHead,
  weekHeadLine,
} from './styles.ts'
import { addDays, backlogOf, dateWords, dayHeader, picksOf, todaysTasks } from './time.ts'

const head: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  minHeight: 30,
  minWidth: 0,
}
// One line of text, never wrapped: at the narrow body's width it would end in an ellipsis first.
const dayTitle: CSSProperties = {
  margin: '0 4px',
  minWidth: 0,
  fontSize: 15,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}
const step: CSSProperties = { ...quiet, ...iconButton, fontSize: 16 }

/**
 * The one gold Start of today: the rotation's first pick that is on today's own list (not a
 * carried one), else the first such row. None while a timer runs: then the timer's Done is it.
 */
function primaryOf(b: Board, open: readonly Task[]): string | undefined {
  if (b.running !== null) return undefined
  const mine = new Set(open.map((t) => t.id))
  return picksOf(b).find((t) => mine.has(t.id))?.id ?? open[0]?.id
}

/** The carried tasks: one compact, muted group with Keep all and Backlog all. Never red. */
function Carried(props: { tasks: Task[]; b: Board; pointed: string | null; stacked: boolean }) {
  const settling = useChange(settle)
  const { tasks, b } = props
  // What the owner sees is what is settled: the ids, unless there are more than one call takes.
  const ids = tasks.length <= 100 ? { ids: tasks.map((t) => t.id) } : {}
  return (
    <section aria-label="From earlier days" data-carried="" style={{ display: 'grid', gap: 2 }}>
      <div style={{ ...head, gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <h3 style={heading}>
          <span>From earlier days</span>
          <Num>{tasks.length}</Num>
        </h3>
        <span style={{ display: 'flex', gap: 2, marginLeft: 'auto' }}>
          <Button
            style={quiet}
            disabled={settling.isPending}
            title="Puts them on today's list."
            onClick={() => {
              settling.mutate({ choice: 'keep', ...ids })
            }}
          >
            Keep all
          </Button>
          <Button
            style={quiet}
            disabled={settling.isPending}
            title="Puts them in the Backlog."
            onClick={() => {
              settling.mutate({ choice: 'backlog', ...ids })
            }}
          >
            Backlog all
          </Button>
        </span>
      </div>
      <Rows
        tasks={tasks}
        b={b}
        place="today"
        compact
        pointed={props.pointed}
        stacked={props.stacked}
      />
      {settling.error !== null && (
        <p role="alert" style={alertLine}>
          {settling.error.message}
        </p>
      )}
    </section>
  )
}

/** Today's rows from the board; stacked in a narrow column (the week's today). */
export function TodayRows(props: {
  b: Board
  pointed: string | null
  stacked?: boolean
  /** The lists show one category only (the strip's pressed chip): an empty list says so. */
  narrowed?: boolean
}) {
  const { b, pointed } = props
  const stacked = props.stacked ?? false
  const tasks = todaysTasks(b)
  const open = tasks.filter((t) => t.status === 'open' && !t.carried)
  const carried = tasks.filter((t) => t.status === 'open' && t.carried)
  const ticked = tasks.filter((t) => t.status === 'done')
  if (tasks.length === 0) {
    return (
      <p style={muted}>
        {props.narrowed === true
          ? 'Nothing in this category today.'
          : 'Nothing on the bench. Add one line to start.'}
      </p>
    )
  }
  return (
    <>
      {open.length > 0 && (
        <Rows
          tasks={open}
          b={b}
          place="today"
          primaryId={primaryOf(b, open)}
          pointed={pointed}
          stacked={stacked}
        />
      )}
      {open.length === 0 && ticked.length > 0 && carried.length === 0 && (
        <p style={muted}>All clear for today.</p>
      )}
      {carried.length > 0 && <Carried tasks={carried} b={b} pointed={pointed} stacked={stacked} />}
      {ticked.length > 0 && (
        <div data-ticked="" style={{ marginTop: open.length + carried.length > 0 ? 6 : 0 }}>
          <Rows tasks={ticked} b={b} place="today" pointed={pointed} stacked={stacked} />
        </div>
      )}
    </>
  )
}

/** Another day's rows, from todo.days. */
function OtherRows({ b, day, pointed }: { b: Board; day: string; pointed: string | null }) {
  const q = useDay(day)
  const read = q.data?.days.find((d) => d.day === day)?.tasks
  const tasks = useNarrowed(read ?? [])
  if (read === undefined)
    return <p style={muted}>{q.isError ? "Couldn't read that day." : 'Loading…'}</p>
  if (tasks.length === 0)
    return (
      <p style={muted}>
        {day > b.day ? 'Nothing planned. Add a line here to plan it.' : 'Nothing on this day.'}
      </p>
    )
  return <Rows tasks={tasks} b={b} place="day" pointed={pointed} />
}

/**
 * The day being looked at. `day` is today's key or another; `onStep` gives the day to show next,
 * null for today.
 */
export function DayColumn(props: {
  b: Board
  day: string
  onStep: (day: string | null) => void
  pointed: string | null
}) {
  const { b, day, onStep, pointed } = props
  const id = useId()
  const isToday = day === b.day
  const title = dayHeader(day, b.day)
  const go = (next: string) => {
    onStep(next === b.day ? null : next)
  }
  // A task dropped here is planned for this day; a day gone by takes none (ui/drag.tsx).
  const zone = useDropZone(day >= b.day ? day : null)
  const only = useContext(AreaFilter)
  return (
    <section
      aria-labelledby={id}
      data-day={day}
      {...zone}
      style={{ display: 'grid', gap: 2, minWidth: 0, alignContent: 'start', ...zone.style }}
    >
      <div style={head}>
        <Button
          style={step}
          aria-label="Previous day"
          onClick={() => {
            go(addDays(day, -1))
          }}
        >
          ‹
        </Button>
        <h2 id={id} style={dayTitle} data-day-title="">
          {title.name}{' '}
          <span style={{ ...muted, fontWeight: 400 }}>
            · {title.weekday !== null && `${title.weekday}, `}
            <Num>{dateWords(day)}</Num>
          </span>
        </h2>
        <Button
          style={step}
          aria-label="Next day"
          onClick={() => {
            go(addDays(day, 1))
          }}
        >
          ›
        </Button>
        {!isToday && (
          <Button
            style={{ ...quiet, marginLeft: 'auto' }}
            aria-label="Back to today"
            onClick={() => {
              onStep(null)
            }}
          >
            Today
          </Button>
        )}
        {isToday && <DoneTally b={b} />}
      </div>
      {isToday ? (
        <TodayRows b={b} pointed={pointed} narrowed={only !== null} />
      ) : (
        <OtherRows b={b} day={day} pointed={pointed} />
      )}
    </section>
  )
}

/** The Backlog: what the owner put off, each with its length and a one-press start. */
export function BacklogColumn(props: { b: Board; pointed: string | null; stacked?: boolean }) {
  const { b, pointed } = props
  const tasks = backlogOf(b)
  // A task dropped here goes to the Backlog (ui/drag.tsx).
  const zone = useDropZone(BACKLOG_ZONE)
  const only = useContext(AreaFilter)
  return (
    <section
      aria-label="Backlog"
      data-backlog=""
      {...zone}
      style={{ display: 'grid', gap: 2, minWidth: 0, alignContent: 'start', ...zone.style }}
    >
      {props.stacked === true ? (
        // Beside the week's days: headed as a day is (a label over a line), so the rows line up.
        <h2 style={weekHead}>
          <span style={cap}>Backlog</span>
          <span style={weekHeadLine}>
            <Num>{tasks.length}</Num> {tasks.length === 1 ? 'task' : 'tasks'}
          </span>
        </h2>
      ) : (
        <div style={head}>
          <h2 style={heading}>
            <span>Backlog</span>
            {tasks.length > 0 && <Num>{tasks.length}</Num>}
          </h2>
        </div>
      )}
      {tasks.length === 0 ? (
        <p style={muted}>
          {only === null ? (
            <>Nothing put off. End a line with &ldquo;backlog&rdquo; to put it here.</>
          ) : (
            'Nothing in this category here.'
          )}
        </p>
      ) : (
        <Rows
          tasks={tasks}
          b={b}
          place="backlog"
          pointed={pointed}
          stacked={props.stacked ?? false}
        />
      )}
    </section>
  )
}
