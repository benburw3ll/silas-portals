// The week, on To-do's full page (#1098, ADR-0055): seven days side by side, Monday first, like a
// calendar's week view, and the Backlog as a column of its own at the right. Where seven don't
// fit (a smaller or upright hub screen), the days go in rows of four, then two, and the Backlog
// under them once four don't fit beside it: never a sideways scroll (weekShape). It reads todo.days
// for the seven days in one call (today from the board, as the pane does). ‹ and › step a week
// at a time and "This week" comes back. Each day: its name and date, then its tasks as stacked
// rows (the category's bar, tick, title, its length with its start, and "more" with the pane's
// moves); a day to come shows what is planned, today its open tasks, the carried group and what
// was done, a past day what was done on it. Today's column is marked calmly: its header and the
// card surface. A row moves by its own moves (to a day, the Backlog, out of it) or by a drag onto
// today, a day to come or the Backlog (ui/drag.tsx); a past day takes no drop. The week's header
// carries the tally of what was done today (ui/numbers.tsx) while this week shows.
import { useQuery } from '@silas/sdk/react'
import { addDays, Button, Num, weekStart } from '@silas/ui'
import { useContext, useState, type CSSProperties, type SyntheticEvent } from 'react'
import { add, days, MAX_TITLE_CHARS, updated, type Board, type Task } from '../contract.ts'
import { addInput } from './add.tsx'
import { BacklogColumn, TodayRows } from './day.tsx'
import { useDropZone } from './drag.tsx'
import { useChange } from './hooks.ts'
import { AreaFilter, Rows, useNarrowed } from './list.tsx'
import { DoneTally } from './numbers.tsx'
import {
  alertLine,
  cap,
  field,
  iconButton,
  muted,
  quiet,
  weekHead,
  weekHeadLine,
} from './styles.ts'
import { dateWords, weekdayWords } from './time.ts'

/** The days a week shows. */
const WEEK = 7

/** The Monday that starts the week holding `day`. */
export const weekOf = (day: string): string => weekStart(day)

/** The narrowest a day's column reads well: a title over its start, today's blue on one line. */
const DAY_MIN = 160
/** The Backlog's column beside the days, at its widest. */
const BACKLOG_MAX = 240
const GAP = 6

/** How the week lays out at a width: days in a row, and the Backlog beside them or under. */
interface WeekShape {
  perRow: 7 | 4 | 2
  beside: boolean
}

/**
 * The week at the body's width: all seven days side by side while each gets DAY_MIN, else in
 * rows of four (Monday to Thursday, then Friday to Sunday), else two; the Backlog beside them
 * while four days fit beside it, else under them. Nothing scrolls sideways or spills into the next
 * day. 0 (not measured yet) is the widest.
 */
export function weekShape(width: number): WeekShape {
  if (width <= 0) return { perRow: WEEK, beside: true }
  const fits = (n: number, room: number) => room >= n * DAY_MIN + (n - 1) * GAP
  const besideRoom = width - BACKLOG_MAX - GAP
  const beside = fits(4, besideRoom)
  const room = beside ? besideRoom : width
  return { perRow: fits(WEEK, room) ? WEEK : fits(4, room) ? 4 : 2, beside }
}

const grid = (beside: boolean): CSSProperties => ({
  display: 'grid',
  gridTemplateColumns: beside ? `minmax(0, 1fr) minmax(200px, ${String(BACKLOG_MAX)}px)` : '1fr',
  gap: GAP,
  alignItems: 'stretch',
  minWidth: 0,
})
const dayGrid = (perRow: number): CSSProperties => ({
  display: 'grid',
  gridTemplateColumns: `repeat(${String(perRow)}, minmax(0, 1fr))`,
  columnGap: GAP,
  rowGap: 14,
  alignItems: 'stretch',
  minWidth: 0,
})
const column = (today: boolean): CSSProperties => ({
  display: 'grid',
  alignContent: 'start',
  gap: 4,
  minWidth: 0,
  padding: '8px 6px 10px',
  borderRadius: 8,
  // Today: the card's surface and hairline, a calm mark; blue stays the one primary action.
  border: `1px solid ${today ? 'var(--wb-card-border)' : 'transparent'}`,
  background: today ? 'var(--wb-card-bg)' : 'transparent',
})
const stepButton: CSSProperties = { ...quiet, ...iconButton, fontSize: 16 }

/** A quick add at a day's foot: the same quick line, on that day unless it names another. */
function DayAdd({ b, day, name }: { b: Board; day: string; name: string }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [said, setSaid] = useState<string | null>(null)
  const adding = useChange(add)
  const input = addInput(text, b, day)
  // Said open or closed: an add that fails after its field closed must still say so.
  const failed = adding.error !== null && (
    <p role="alert" style={{ ...alertLine, fontSize: 11 }}>
      {adding.error.message}
    </p>
  )
  if (!open)
    return (
      <>
        <Button
          style={{ ...quiet, justifySelf: 'start', color: 'var(--wb-text-muted)' }}
          aria-label={`Add a task on ${name}`}
          onClick={() => {
            setOpen(true)
          }}
        >
          + Add
        </Button>
        {failed}
      </>
    )
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (input === null) return
    const line = text
    setText('')
    setSaid(null)
    adding
      .mutateAsync(input)
      .then((t) => {
        if (t.already) setSaid(`"${t.title}" is already on the list.`)
      })
      .catch(() => {
        setText((now) => (now === '' ? line : now))
      })
  }
  return (
    <form
      aria-label={`Add a task on ${name}`}
      onSubmit={submit}
      style={{ display: 'grid', gap: 4 }}
    >
      <input
        // The owner pressed "+ Add": the field takes the keys it was asked for.
        autoFocus
        aria-label={`New task on ${name}`}
        placeholder="Task · 25m #area"
        autoComplete="off"
        maxLength={MAX_TITLE_CHARS + 60}
        value={text}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          setText('')
          setOpen(false)
          // Put away: a failed add's line goes with it.
          adding.reset()
        }}
        onBlur={() => {
          if (text === '') setOpen(false)
        }}
        style={{ ...field, fontSize: 12, padding: '4px 6px' }}
      />
      {said !== null && (
        <p role="status" style={{ ...muted, fontSize: 11 }}>
          {said}
        </p>
      )}
      {failed}
    </form>
  )
}

/** One day of the week. */
function DayCell(props: {
  b: Board
  day: string
  tasks: Task[] | undefined
  failed: boolean
  pointed: string | null
}) {
  const { b, day, pointed } = props
  const isToday = day === b.day
  const past = day < b.day
  const weekday = weekdayWords(day)
  const name = `${weekday}, ${dateWords(day)}`
  const narrowed = useNarrowed(props.tasks ?? [])
  const tasks = props.tasks === undefined ? undefined : narrowed
  // A pressed category chip: an empty today says so, as the day view's does.
  const only = useContext(AreaFilter)
  // A task dropped on today or a day to come is planned for it; a past day takes none.
  const zone = useDropZone(past ? null : day)
  return (
    <section
      aria-label={isToday ? `Today, ${name}` : name}
      data-week-day={day}
      data-today={isToday ? '' : undefined}
      {...zone}
      style={{ ...column(isToday), ...zone.style }}
    >
      <h3 style={weekHead}>
        <span style={{ ...cap, color: isToday ? 'var(--wb-text)' : 'var(--wb-text-muted)' }}>
          {isToday ? `Today · ${weekday}` : weekday}
        </span>
        <span
          style={{
            ...weekHeadLine,
            color: isToday
              ? 'var(--wb-text)'
              : past
                ? 'var(--wb-text-muted)'
                : 'var(--wb-text-secondary)',
          }}
        >
          <Num>{dateWords(day)}</Num>
        </span>
      </h3>
      {isToday ? (
        <TodayRows b={b} pointed={pointed} stacked narrowed={only !== null} />
      ) : tasks === undefined ? (
        <p style={{ ...muted, fontSize: 11 }}>{props.failed ? "Couldn't read it." : 'Loading…'}</p>
      ) : (
        tasks.length > 0 && <Rows tasks={tasks} b={b} place="day" pointed={pointed} stacked />
      )}
      {!past && <DayAdd b={b} day={day} name={name} />}
    </section>
  )
}

/**
 * The week from `from` (a Monday), with the arrows. `onWeek` gives the Monday to show next, null
 * for this week.
 */
export function Week(props: {
  b: Board
  from: string
  onWeek: (from: string | null) => void
  pointed: string | null
  /** The body's width, for the week's shape (weekShape); 0 until measured. */
  width: number
}) {
  const { b, from, onWeek, pointed } = props
  const shape = weekShape(props.width)
  const q = useQuery(days, { from, days: WEEK }, { refreshOn: [updated] })
  const thisWeek = weekOf(b.day)
  const shown = weekDays(from)
  const byDay = new Map((q.data?.days ?? []).map((d) => [d.day, d.tasks]))
  const go = (monday: string) => {
    onWeek(monday === thisWeek ? null : monday)
  }
  return (
    <section aria-label="Week" data-week={from} style={{ display: 'grid', gap: 8, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, minHeight: 30, minWidth: 0 }}>
        <Button
          style={stepButton}
          aria-label="Previous week"
          onClick={() => {
            go(addDays(from, -WEEK))
          }}
        >
          ‹
        </Button>
        <h2
          data-week-title=""
          style={{ margin: '0 4px', fontSize: 15, fontWeight: 600, whiteSpace: 'nowrap' }}
        >
          <Num>{dateWords(from)}</Num> – <Num>{dateWords(addDays(from, WEEK - 1))}</Num>
        </h2>
        <Button
          style={stepButton}
          aria-label="Next week"
          onClick={() => {
            go(addDays(from, WEEK))
          }}
        >
          ›
        </Button>
        {from !== thisWeek && (
          <Button
            style={{ ...quiet, marginLeft: 'auto' }}
            aria-label="Back to this week"
            onClick={() => {
              onWeek(null)
            }}
          >
            This week
          </Button>
        )}
        {from === thisWeek && <DoneTally b={b} />}
      </div>
      <div
        style={grid(shape.beside)}
        data-week-grid=""
        data-per-row={shape.perRow}
        data-backlog-at={shape.beside ? 'beside' : 'under'}
      >
        <div style={dayGrid(shape.perRow)}>
          {shown.map((day) => (
            <DayCell
              key={day}
              b={b}
              day={day}
              tasks={byDay.get(day)}
              failed={q.isError}
              pointed={pointed}
            />
          ))}
        </div>
        <div
          data-col="backlog"
          style={{
            display: 'grid',
            alignContent: 'start',
            gap: 4,
            minWidth: 0,
            padding: shape.beside ? '8px 6px 10px' : '12px 0 0',
            borderLeft: shape.beside ? '1px solid var(--wb-card-border)' : 'none',
            borderTop: shape.beside ? 'none' : '1px solid var(--wb-card-border)',
          }}
        >
          <BacklogColumn b={b} pointed={pointed} stacked={shape.beside} />
        </div>
      </div>
    </section>
  )
}

/** The seven days a week from `from` shows: the add line counts them as on the screen. */
export const weekDays = (from: string): string[] =>
  Array.from({ length: WEEK }, (_, i) => addDays(from, i))
