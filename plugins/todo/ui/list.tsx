// A task's row, the same on a day and in the Backlog (ADR-0055): its category's 3 px bar, a tick
// box, the title and "more", which opens the row's moves under it, the timer wheel and its Start
// among them (ui/wheel.tsx). Only the next pick carries a start of its own, with its length (#1437):
// a start on every row was clutter. Every open row on Today shows its length.
// Also the folds that keep the body short, and the segmented tabs. Skip counts and the block log
// are never shown.
import { Button, Num } from '@silas/ui'
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  done,
  MAX_TITLE_CHARS,
  plan,
  remove,
  reopen,
  repeatWords,
  shrink,
  shrinkDraft,
  skip,
  start,
  STARTER_MINUTES,
  update,
  type Board,
  type SplitStep,
  type Task,
} from '../contract.ts'
import { useDrag } from './drag.tsx'
import { CheckGlyph } from './glyphs.tsx'
import { useChange, useWidth } from './hooks.ts'
import { areaColor } from './palette.ts'
import { useFocusRing } from './panel-shared.tsx'
import {
  alertLine,
  backlogMove,
  bar,
  buttons,
  cap,
  ellipsis,
  field,
  iconButton,
  muted,
  plainList,
  quiet,
} from './styles.ts'
import { SplitReview } from './split.tsx'
import { addDays, durationWords, pickedDay } from './time.ts'
import { TimerWheel, useSettledLength, wheelMinutes } from './wheel.tsx'

/** A select in the body's look: its size and shape; its colours come from the one select rule. */
export const select: CSSProperties = {
  padding: '6px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  font: 'inherit',
  fontSize: 13,
  minWidth: 0,
  maxWidth: '100%',
}

const checkHit: CSSProperties = {
  display: 'grid',
  placeItems: 'center',
  width: 28,
  height: 28,
  padding: 0,
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--wb-text)',
  font: 'inherit',
  cursor: 'pointer',
}
const box = (on: boolean): CSSProperties => ({
  display: 'grid',
  placeItems: 'center',
  width: 16,
  height: 16,
  boxSizing: 'border-box',
  borderRadius: 4,
  border: `1.5px solid ${on ? 'var(--wb-text-secondary)' : 'var(--wb-text-muted)'}`,
})
const rowGrid = (compact: boolean, stacked: boolean): CSSProperties => ({
  display: 'grid',
  // Stacked (a week's narrow day column): the start and "more" go under the title.
  gridTemplateColumns: stacked ? '3px 28px minmax(0, 1fr)' : '3px 28px minmax(0, 1fr) auto',
  columnGap: 6,
  alignItems: stacked ? 'start' : 'center',
  minHeight: compact ? 28 : 34,
})
const moveLabel: CSSProperties = { ...cap, flex: 'none', width: 64 }
/**
 * The moves' width from which each label sits beside its controls, indented to the title: the
 * widest line (a day's Move to: Today, Tomorrow, the date, Backlog) then fits on one line. Below it
 * (the pane's two columns, the narrow body, the week's days) each label goes over its controls and
 * the moves start at the tick box, so no control wraps under a label (#1112).
 */
const MOVES_BESIDE_FROM = 420
/** A stacked row's title: it wraps, up to three lines (its tooltip has the rest). */
const threeLines: CSSProperties = {
  display: 'block',
  lineHeight: 1.3,
  maxHeight: '3.9em',
  overflow: 'hidden',
  overflowWrap: 'anywhere',
  minWidth: 0,
}

/** Where a row sits: decides which moves make sense on it. */
export type RowPlace = 'today' | 'day' | 'backlog'

export interface RowProps {
  t: Task
  b: Board
  place: RowPlace
  /** A carried task: a smaller, muted row. */
  compact?: boolean
  /** The add line pointed here ("already on the list"). */
  pointed?: boolean
  /** For a narrow column (the week's days): the title wraps, its "more" sits under it. */
  stacked?: boolean
  /** Where the task is planned, in a word ("Thursday", "Backlog"), where the list mixes days. */
  when?: string | undefined
}

/**
 * One task. Ticking it marks it done and it stays, ticked and muted, on today's list until the day
 * ends; unticking it puts it back. A dropped task is kept in the history, so Drop asks nothing.
 */
export function TaskRow({
  t,
  b,
  place,
  compact = false,
  pointed = false,
  stacked = false,
  when,
}: RowProps) {
  const finishing = useChange(done)
  const reopening = useChange(reopen)
  const [more, setMore] = useState(false)
  const [naming, setNaming] = useState(false)
  const renaming = useChange(update)
  const starting = useChange(start)
  const isDone = t.status === 'done'
  const running = b.running?.taskId === t.id
  // The task To-do picks next, on Today with no timer running, carries its own Start (#1437).
  const picked =
    place === 'today' && !isDone && !compact && b.running === null && b.next[0] === t.id
  const calls = [finishing, reopening, renaming, starting]
  const busy = calls.some((c) => c.isPending)
  const failed = calls.find((c) => c.error !== null)?.error ?? null
  const ring = useFocusRing()
  const me = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (pointed) me.current?.scrollIntoView({ block: 'nearest' })
  }, [pointed])
  // An open row can be dragged to a day or the Backlog (ui/drag.tsx); a done one stays put.
  const drag = useDrag()
  const lifts = drag !== null && !isDone && !naming
  const lifted = drag?.dragging?.id === t.id
  const fade = isDone || compact
  const titleStyle: CSSProperties = {
    ...(stacked ? threeLines : ellipsis),
    fontSize: compact ? 12 : 13,
    color: fade ? 'var(--wb-text-muted)' : 'var(--wb-text)',
    ...(isDone ? { textDecoration: 'line-through' } : {}),
    ...(lifts ? { cursor: 'grab' } : {}),
  }
  return (
    <li
      ref={me}
      data-task={t.id}
      data-pointed={pointed ? '' : undefined}
      data-lifted={lifted ? '' : undefined}
      onPointerDown={
        lifts
          ? (e) => {
              drag.begin(t, e)
            }
          : undefined
      }
      style={{
        borderBottom: '1px solid var(--wb-card-border)',
        borderRadius: pointed ? 6 : 0,
        outline: pointed ? '1px solid var(--wb-tone-info)' : 'none',
        outlineOffset: -1,
        opacity: lifted ? 0.45 : 1,
      }}
    >
      <div style={rowGrid(compact, stacked)}>
        <span
          aria-hidden
          style={{
            ...bar(areaColor(b.areas, t.areaId)),
            margin: '6px 0',
            ...(stacked ? { gridRow: '1 / span 2' } : {}),
          }}
        />
        <button
          type="button"
          role="checkbox"
          aria-checked={isDone}
          aria-label={`Done: ${t.title}`}
          disabled={busy}
          style={{ ...checkHit, ...ring.ring }}
          {...ring.focus}
          onClick={() => {
            if (isDone) reopening.mutate({ id: t.id })
            else finishing.mutate({ id: t.id })
          }}
        >
          <span style={box(isDone)}>{isDone && <CheckGlyph size={11} />}</span>
        </button>
        <span
          style={{ display: 'grid', gap: 6, minWidth: 0, padding: compact ? '4px 0' : '6px 0' }}
        >
          {naming ? (
            <Rename
              t={t}
              busy={renaming.isPending}
              onSave={(title) => {
                renaming.mutate(
                  { id: t.id, title },
                  {
                    onSuccess: () => {
                      setNaming(false)
                    },
                  },
                )
              }}
              onCancel={() => {
                setNaming(false)
              }}
            />
          ) : (
            <span title={t.title} style={titleStyle}>
              {t.title}
            </span>
          )}
          {failed !== null && (
            <span role="alert" style={{ ...alertLine, fontSize: 11 }}>
              {failed.message}
            </span>
          )}
        </span>
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            ...(stacked
              ? {
                  gridColumn: 3,
                  flexWrap: 'wrap',
                  rowGap: 4,
                  paddingBottom: 4,
                }
              : {}),
          }}
        >
          {/* Its length, before when (#1437): the timer it starts with, the task's own. */}
          {place === 'today' && !isDone && !running && (
            <span
              data-length=""
              style={{ ...muted, fontSize: 11, whiteSpace: 'nowrap', marginRight: 4 }}
            >
              {durationWords(t.blockMinutes)}
            </span>
          )}
          {when !== undefined && (
            <span style={{ ...muted, fontSize: 11, whiteSpace: 'nowrap', marginRight: 4 }}>
              {when}
            </span>
          )}
          {running && <span style={muted}>on the timer</span>}
          {/* The next pick alone starts in one press (#1437): one thing at a time. */}
          {picked && (
            <Button
              style={quiet}
              disabled={busy || starting.isPending}
              aria-label={`Start ${t.title}, ${durationWords(t.blockMinutes)}`}
              title={`Start a ${String(t.blockMinutes)}-minute timer`}
              onClick={() => {
                starting.mutate({ id: t.id, minutes: t.blockMinutes })
              }}
            >
              Start · {durationWords(t.blockMinutes)}
            </Button>
          )}
          {!isDone && (
            <Button
              style={{ ...quiet, ...iconButton }}
              aria-label={`More for ${t.title}`}
              aria-expanded={more}
              title="More"
              onClick={() => {
                setMore(!more)
              }}
            >
              ⋯
            </Button>
          )}
        </span>
      </div>
      {more && !isDone && (
        <Moves
          t={t}
          b={b}
          place={place}
          stacked={stacked}
          onRename={() => {
            setNaming(true)
          }}
          onDone={() => {
            setMore(false)
          }}
        />
      )}
    </li>
  )
}

/** The title as a field: Enter saves, Escape (or leaving it) keeps the old one. No autoFocus grab. */
function Rename(props: {
  t: Task
  busy: boolean
  onSave: (title: string) => void
  onCancel: () => void
}) {
  const [text, setText] = useState(props.t.title)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // The owner pressed Rename: the field takes the keys it was asked for.
    input.current?.focus()
    input.current?.select()
  }, [])
  return (
    <input
      ref={input}
      aria-label={`New name for ${props.t.title}`}
      value={text}
      maxLength={MAX_TITLE_CHARS}
      disabled={props.busy}
      onChange={(e) => {
        setText(e.currentTarget.value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          props.onCancel()
        }
        if (e.key !== 'Enter') return
        e.preventDefault()
        const title = text.replace(/\s+/g, ' ').trim()
        if (title === '' || title === props.t.title) props.onCancel()
        else props.onSave(title)
      }}
      onBlur={props.onCancel}
      style={{ ...field, padding: '3px 8px' }}
    />
  )
}

/** One labelled line of a row's moves: the label beside its controls, or over them. */
function MoveLine(props: { label: string; beside: boolean; group?: string; children: ReactNode }) {
  return (
    <div
      role={props.group === undefined ? undefined : 'group'}
      aria-label={props.group}
      style={
        props.beside
          ? { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }
          : { display: 'grid', gap: 4, minWidth: 0 }
      }
    >
      <span style={props.beside ? moveLabel : cap}>{props.label}</span>
      <div style={{ ...buttons, gap: 6, flex: '1 1 auto' }}>{props.children}</div>
    </div>
  )
}

/**
 * A row's moves, under it: move it to today, tomorrow, a picked day or the Backlog; its timer,
 * the wheel that sets its length and Start beside it; its category; its room once rooms are set
 * up; then Rename, Just 5 min, Not now (today's rows), Shrink it and Drop. Each label sits beside
 * its controls where a whole line fits, else over them (MOVES_BESIDE_FROM).
 */
function Moves(props: {
  t: Task
  b: Board
  place: RowPlace
  stacked: boolean
  onRename: () => void
  onDone: () => void
}) {
  const { t, b, place, onRename, onDone } = props
  const planning = useChange(plan)
  const changing = useChange(update)
  const skipping = useChange(skip)
  const drafting = useChange(shrinkDraft)
  const shrinking = useChange(shrink)
  const dropping = useChange(remove)
  const starting = useChange(start)
  // Claude's suggested steps, under review in the split panel; null while it is closed.
  const [review, setReview] = useState<readonly SplitStep[] | null>(null)
  const calls = [planning, changing, skipping, drafting, shrinking, dropping, starting]
  const busy = calls.some((c) => c.isPending)
  // A failed split says so in its panel; everything else, under the moves.
  const failed =
    calls.find((c) => c.error !== null && !(review !== null && c === shrinking))?.error ?? null
  // The wheel's minutes keep the length the panel opened on, so turning away and back finds it.
  const [opened] = useState(t.blockMinutes)
  const length = useSettledLength(t.blockMinutes, (minutes) => {
    changing.mutate({ id: t.id, minutes })
  })
  // Start waits on nothing but another start or move: a length still saving goes with it.
  const startBusy = calls.some((c) => c !== changing && c.isPending)
  const today = b.day
  const tomorrow = addDays(today, 1)
  const closing = { onSuccess: onDone }
  const moveTo = (day: string | null) => {
    planning.mutate({ id: t.id, day }, closing)
  }
  const areas = [...b.areas].sort((x, y) => x.sort - y.sort)
  const inArea = t.areaId !== null && areas.some((a) => a.id === t.areaId)
  const line: CSSProperties = { ...buttons, gap: 6, flexWrap: 'wrap' }
  const [width, watch] = useWidth()
  // 0 is not measured yet: over, as in most places the moves open.
  const beside = width >= MOVES_BESIDE_FROM
  const indent = props.stacked ? 0 : beside ? 39 : 9
  // How it comes back, in words ("every Tue"); null for a one-off, which gets no line.
  const every = repeatWords(t)
  return (
    <div
      ref={watch}
      data-task-more=""
      data-moves={beside ? 'beside' : 'over'}
      style={{ display: 'grid', gap: 8, padding: `2px 0 10px ${String(indent)}px` }}
    >
      <MoveLine label="Move to" beside={beside} group={`Move ${t.title}`}>
        {t.day !== today && (
          <Button
            style={quiet}
            disabled={busy}
            onClick={() => {
              moveTo(today)
            }}
          >
            Today
          </Button>
        )}
        {t.day !== tomorrow && (
          <Button
            style={quiet}
            disabled={busy}
            onClick={() => {
              moveTo(tomorrow)
            }}
          >
            Tomorrow
          </Button>
        )}
        <input
          type="date"
          aria-label={`Move ${t.title} to a day`}
          min={today}
          disabled={busy}
          onChange={(e) => {
            const day = pickedDay(e.currentTarget.value, today)
            if (day !== null) moveTo(day)
          }}
          style={{ ...field, padding: '2px 6px', fontSize: 12, colorScheme: 'dark' }}
        />
        {t.day !== null && (
          <Button
            style={backlogMove}
            disabled={busy}
            onClick={() => {
              moveTo(null)
            }}
          >
            Backlog
          </Button>
        )}
      </MoveLine>
      {every !== null && (
        <MoveLine label="Repeats" beside={beside}>
          <span data-repeat="" style={{ ...muted, fontSize: 12 }}>
            {every}
          </span>
        </MoveLine>
      )}
      <MoveLine label="Timer" beside={beside} group={`Timer for ${t.title}`}>
        <TimerWheel
          value={length.pick}
          options={wheelMinutes(opened, t.blockMinutes, length.pick)}
          onChange={length.turn}
        />
        <span aria-hidden style={{ ...muted, fontSize: 12 }}>
          min
        </span>
        <Button
          disabled={startBusy}
          title={`Start a ${String(length.pick)}-minute timer`}
          onClick={() => {
            length.flush()
            starting.mutate({ id: t.id, minutes: length.pick }, closing)
          }}
        >
          Start
        </Button>
      </MoveLine>
      <MoveLine label="Category" beside={beside}>
        <select
          aria-label={`Category for ${t.title}`}
          value={inArea ? (t.areaId ?? '') : ''}
          disabled={busy}
          onChange={(e) => {
            changing.mutate({ id: t.id, area: e.currentTarget.value })
          }}
          style={{ ...select, padding: '3px 6px', fontSize: 12 }}
        >
          {!inArea && (
            <option value="" disabled>
              Category…
            </option>
          )}
          {areas.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </MoveLine>
      {b.rooms.length > 0 && (
        <MoveLine label="Room" beside={beside}>
          <select
            aria-label={`Room for ${t.title}`}
            value={t.roomId ?? ''}
            disabled={busy}
            onChange={(e) => {
              const room = e.currentTarget.value
              changing.mutate({ id: t.id, room: room === '' ? null : room })
            }}
            style={{ ...select, padding: '3px 6px', fontSize: 12 }}
          >
            <option value="">No room</option>
            {[...b.rooms]
              .sort((x, y) => x.sort - y.sort)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
          </select>
        </MoveLine>
      )}
      <div style={line}>
        <Button
          style={quiet}
          disabled={busy}
          onClick={() => {
            onRename()
            onDone()
          }}
        >
          Rename
        </Button>
        <Button
          style={quiet}
          disabled={busy}
          title="A short start. The task keeps its own length."
          onClick={() => {
            starting.mutate({ id: t.id, minutes: STARTER_MINUTES }, closing)
          }}
        >
          Just {STARTER_MINUTES} min
        </Button>
        {place === 'today' && !t.carried && (
          <Button
            style={quiet}
            disabled={busy}
            title="It goes last on today's list. It stays on today."
            onClick={() => {
              skipping.mutate({ id: t.id }, closing)
            }}
          >
            Not now
          </Button>
        )}
        {/* A repeating chore isn't split: its steps wouldn't repeat (the server refuses too). */}
        {every === null && (
          <Button
            style={quiet}
            disabled={busy}
            title="Suggests up to three small steps to look over before the task is split. Uses Claude."
            onClick={() => {
              drafting.mutate(
                { id: t.id },
                {
                  onSuccess: (out) => {
                    shrinking.reset()
                    setReview(out.steps)
                  },
                },
              )
            }}
          >
            {drafting.isPending ? 'Shrinking…' : 'Shrink it'}
          </Button>
        )}
        <Button
          style={quiet}
          disabled={busy}
          title="Takes it off the list. It stays in Done and dropped."
          onClick={() => {
            dropping.mutate({ id: t.id }, closing)
          }}
        >
          Drop
        </Button>
      </div>
      {failed !== null && (
        <p role="alert" style={alertLine}>
          {failed.message}
        </p>
      )}
      {review !== null && (
        <SplitReview
          title={t.title}
          steps={review}
          busy={shrinking.isPending}
          error={shrinking.error?.message ?? null}
          onCancel={() => {
            setReview(null)
          }}
          onConfirm={(steps) => {
            shrinking.mutate({ id: t.id, steps }, closing)
          }}
        />
      )}
    </div>
  )
}

/**
 * The one category the lists are narrowed to (the strip's pressed chip, ui/areas.tsx), or null for
 * every task. The screen's only: nothing is saved.
 */
export const AreaFilter = createContext<string | null>(null)

/** The tasks the pressed chip leaves: all of them with none pressed. */
export function useNarrowed<T extends Pick<Task, 'areaId'>>(tasks: readonly T[]): readonly T[] {
  const only = useContext(AreaFilter)
  return only === null ? tasks : tasks.filter((t) => t.areaId === only)
}

/** Rows in the order given. */
export function Rows(props: {
  tasks: readonly Task[]
  b: Board
  place: RowPlace
  compact?: boolean
  pointed?: string | null
  stacked?: boolean
}) {
  const tasks = useNarrowed(props.tasks)
  return (
    <ul style={plainList}>
      {tasks.map((t) => (
        <TaskRow
          key={t.id}
          t={t}
          b={props.b}
          place={props.place}
          compact={props.compact ?? false}
          pointed={t.id === props.pointed}
          stacked={props.stacked ?? false}
        />
      ))}
    </ul>
  )
}

/** Segmented tabs: pressed buttons in a group, never RangePicker. */
export function Tabs<T extends string>(props: {
  label: string
  value: T
  options: readonly { value: T; label: ReactNode }[]
  onChange: (v: T) => void
}) {
  return (
    <div
      role="group"
      aria-label={props.label}
      style={{
        display: 'inline-flex',
        gap: 2,
        padding: 2,
        borderRadius: 7,
        border: '1px solid var(--wb-control-border)',
        justifySelf: 'start',
      }}
    >
      {props.options.map((o) => {
        const on = o.value === props.value
        return (
          <Button
            key={o.value}
            aria-pressed={on}
            style={{
              padding: '2px 10px',
              fontSize: 12,
              border: 'none',
              background: on ? 'var(--wb-track)' : 'transparent',
              color: on ? 'var(--wb-text)' : 'var(--wb-text-secondary)',
            }}
            onClick={() => {
              props.onChange(o.value)
            }}
          >
            {o.label}
          </Button>
        )
      })}
    </div>
  )
}

const foldButton: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  minHeight: 32,
  padding: '4px 2px',
  border: 'none',
  borderTop: '1px solid var(--wb-card-border)',
  borderRadius: 0,
  background: 'transparent',
  color: 'var(--wb-text-secondary)',
  font: 'inherit',
  fontSize: 13,
  fontWeight: 600,
  textAlign: 'left',
  cursor: 'pointer',
}

/** A fold: one line with a count, closed until pressed. Its children get a way to close it. */
export function Fold(props: {
  label: string
  count?: number | undefined
  /** The heading's level: 3 inside a part that has its own h2. */
  level?: 2 | 3
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ring = useFocusRing()
  const H = props.level === 3 ? 'h3' : 'h2'
  return (
    <section
      aria-label={props.label}
      style={{ display: 'grid', gap: 8, minWidth: 0 }}
      data-fold={props.label}
    >
      <H style={{ margin: 0, fontSize: 'inherit' }}>
        <button
          type="button"
          aria-expanded={open}
          style={{ ...foldButton, ...ring.ring }}
          {...ring.focus}
          onClick={() => {
            setOpen(!open)
          }}
        >
          <span style={ellipsis}>
            {props.label}
            {props.count !== undefined && (
              <>
                {' '}
                (<Num>{props.count}</Num>)
              </>
            )}
          </span>
          <span aria-hidden style={{ marginLeft: 'auto', color: 'var(--wb-text-muted)' }}>
            {open ? '▾' : '▸'}
          </span>
        </button>
      </H>
      {open &&
        props.children(() => {
          setOpen(false)
        })}
    </section>
  )
}
