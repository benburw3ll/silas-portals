// The list: adding a task (what, and its category from a dropdown), the open tasks grouped by
// category, the Stuck shelf, and the folds that keep the body short. Skip counts and the block
// log are never shown.
import { Button, Num } from '@silas/ui'
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type SyntheticEvent,
} from 'react'
import {
  add,
  done,
  MAX_AREA_NAME_CHARS,
  MAX_AREAS,
  MAX_TITLE_CHARS,
  remove,
  reopen,
  shrink,
  snooze,
  start,
  update,
  type Board,
  type Task,
} from '../contract.ts'
import { CheckGlyph, PlayGlyph } from './glyphs.tsx'
import { useChange } from './hooks.ts'
import { ANYWHERE_COLOR, ANYWHERE_NAME, AREA_HEX, areaColor } from './palette.ts'
import {
  alertLine,
  bar,
  buttons,
  ellipsis,
  field,
  heading,
  iconButton,
  muted,
  plainList,
  quiet,
  square,
  stack,
} from './styles.ts'
import { useFocusRing } from './panel-shared.tsx'
import { addDays, blockMinutes, isResting } from './time.ts'

/** The category select's value for "make a new one". */
const NEW = '+new'

/** A select in the body's look: its size and shape; its colours come from the one select rule. */
const select: CSSProperties = {
  padding: '6px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  font: 'inherit',
  fontSize: 13,
  minWidth: 0,
  maxWidth: '100%',
}

/**
 * Add a task: what to do, and the category it goes in. The category is asked for every time: a
 * dropdown of the ones there are, with "New category" last, which opens a field for its name. The
 * one picked stays picked, so a run of tasks for one category is type, Enter, type, Enter. No
 * autoFocus: the body never grabs the keyboard.
 */
export function AddTask({ b }: { b: Board }) {
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [fresh, setFresh] = useState('')
  const adding = useChange(add)
  const pickField = useRef<HTMLSelectElement>(null)
  const freshField = useRef<HTMLInputElement>(null)
  const naming = useRef(false)
  useEffect(() => {
    if (!naming.current) return
    naming.current = false
    freshField.current?.focus()
  })
  const areas = [...b.areas].sort((x, y) => x.sort - y.sort)
  // With no category yet, the first task names the first one.
  const choice =
    picked !== null && (picked === NEW || areas.some((a) => a.id === picked))
      ? picked
      : areas.length === 0
        ? NEW
        : ''
  const title = text.replace(/\s+/g, ' ').trim()
  const category = choice === NEW ? fresh.trim() : choice
  // A brain dump: the field clears at once, so the next line can be typed while this one saves.
  // A line that fails comes back into the field, unless something new is already typed there.
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (title === '') return
    if (category === '') {
      ;(choice === NEW ? freshField : pickField).current?.focus()
      return
    }
    const line = text
    const made = choice === NEW
    setText('')
    adding
      .mutateAsync({ title, area: category })
      .then((task) => {
        if (!made) return
        // The new category is the picked one from here on.
        setPicked(task.areaId)
        setFresh('')
      })
      .catch(() => {
        setText((now) => (now === '' ? line : now))
      })
  }
  return (
    <form aria-label="Add a task" onSubmit={submit} style={stack(6)}>
      <input
        aria-label="Task"
        placeholder="What needs doing?"
        autoComplete="off"
        enterKeyHint="done"
        maxLength={MAX_TITLE_CHARS}
        value={text}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || text === '') return
          e.preventDefault()
          setText('')
        }}
        style={{ ...field, fontSize: 14, padding: '8px 10px' }}
      />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minWidth: 0 }}>
        <select
          ref={pickField}
          aria-label="Category"
          value={choice}
          onChange={(e) => {
            setPicked(e.currentTarget.value)
            // The owner picked "New category": the next thing typed is its name.
            naming.current = e.currentTarget.value === NEW
          }}
          style={{ ...select, flex: '1 1 120px' }}
        >
          <option value="" disabled>
            Category…
          </option>
          {areas.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
          {areas.length < MAX_AREAS && <option value={NEW}>+ New category…</option>}
        </select>
        {choice === NEW && (
          <input
            ref={freshField}
            aria-label="New category name"
            placeholder={areas.length === 0 ? 'First category, such as Home' : 'Its name'}
            autoComplete="off"
            maxLength={MAX_AREA_NAME_CHARS}
            value={fresh}
            onChange={(e) => {
              setFresh(e.currentTarget.value)
            }}
            style={{ ...field, flex: '1 1 120px' }}
          />
        )}
        <Button type="submit" variant="primary" disabled={title === '' || category === ''}>
          Add
        </Button>
      </div>
      {title !== '' && category === '' && (
        <p data-add-hint="" style={muted}>
          {choice === NEW ? 'Name the category to add it.' : 'Pick a category to add it.'}
        </p>
      )}
      {adding.error !== null && (
        <p role="alert" style={alertLine}>
          {adding.error.message}
        </p>
      )}
    </form>
  )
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
const row: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '3px 28px minmax(0, 1fr) auto',
  columnGap: 8,
  alignItems: 'center',
  minHeight: 32,
}

/**
 * One task: its category's bar, a tick box, the title (muted while it rests: the resting day is
 * never shown), a timer button, and "more", which opens the row's two rare moves under it: another
 * category, and Drop. A dropped task is kept in the history, so Drop asks nothing.
 */
function TaskRow({ t, b }: { t: Task; b: Board }) {
  const finishing = useChange(done)
  const reopening = useChange(reopen)
  const starting = useChange(start)
  const moving = useChange(update)
  const dropping = useChange(remove)
  const [more, setMore] = useState(false)
  const isDone = t.status === 'done'
  const resting = !isDone && isResting(t, b.day)
  const running = b.running?.taskId === t.id
  const calls = [finishing, reopening, starting, moving, dropping]
  const busy = calls.some((c) => c.isPending)
  const failed = calls.find((c) => c.error !== null)?.error ?? null
  const ring = useFocusRing()
  const inArea = t.areaId !== null && b.areas.some((a) => a.id === t.areaId)
  return (
    <li data-task={t.id} style={{ borderBottom: '1px solid var(--wb-card-border)' }}>
      <div style={row}>
        <span aria-hidden style={{ ...bar(areaColor(b.areas, t.areaId)), margin: '6px 0' }} />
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
        <span style={{ display: 'grid', minWidth: 0, padding: '5px 0' }}>
          <span
            title={t.title}
            style={{
              ...ellipsis,
              fontSize: 13,
              ...(isDone || resting
                ? { color: 'var(--wb-text-muted)' }
                : { color: 'var(--wb-text)' }),
              ...(isDone ? { textDecoration: 'line-through' } : {}),
            }}
          >
            {t.title}
          </span>
          {failed !== null && (
            <span role="alert" style={{ ...alertLine, fontSize: 11 }}>
              {failed.message}
            </span>
          )}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {running && <span style={muted}>on the timer</span>}
          {!isDone && !resting && !running && (
            <Button
              style={{ ...quiet, ...iconButton }}
              aria-label={`Start a timer on ${t.title}`}
              title={`Start a ${String(blockMinutes(t, b.areas, b.settings))}-minute timer`}
              disabled={busy}
              onClick={() => {
                starting.mutate({ id: t.id })
              }}
            >
              <PlayGlyph />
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
        <div data-task-more="" style={{ ...buttons, padding: '0 0 8px 39px' }}>
          <select
            aria-label={`Category for ${t.title}`}
            value={inArea ? (t.areaId ?? '') : ''}
            disabled={busy}
            onChange={(e) => {
              moving.mutate({ id: t.id, area: e.currentTarget.value })
            }}
            style={{ ...select, padding: '3px 6px', fontSize: 12 }}
          >
            {!inArea && (
              <option value="" disabled>
                Category…
              </option>
            )}
            {[...b.areas]
              .sort((x, y) => x.sort - y.sort)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
          <Button
            style={quiet}
            disabled={busy}
            title="Takes it off the list. It stays in Done and dropped."
            onClick={() => {
              dropping.mutate({ id: t.id })
            }}
          >
            Drop
          </Button>
        </div>
      )}
    </li>
  )
}

/** Open tasks by area order, resting ones last in each, then the oldest first. */
function ordered(tasks: readonly Task[], b: Board): Task[] {
  const sort = new Map(b.areas.map((a) => [a.id, a.sort]))
  const rank = (t: Task) =>
    t.areaId === null ? Number.MAX_SAFE_INTEGER : (sort.get(t.areaId) ?? Number.MAX_SAFE_INTEGER)
  return [...tasks].sort(
    (x, y) =>
      rank(x) - rank(y) ||
      Number(isResting(x, b.day)) - Number(isResting(y, b.day)) ||
      x.createdAt.localeCompare(y.createdAt),
  )
}

/** Open tasks off the Stuck shelf: the list's own count. */
export const listed = (b: Board) => b.tasks.filter((t) => t.status === 'open' && !t.stuck)
export const stuckOf = (b: Board) => b.tasks.filter((t) => t.status === 'open' && t.stuck)

function Rows({ tasks, b }: { tasks: readonly Task[]; b: Board }) {
  return (
    <ul style={plainList}>
      {tasks.map((t) => (
        <TaskRow key={t.id} t={t} b={b} />
      ))}
    </ul>
  )
}

const NONE = ''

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

/** The task list: a heading per category with its open tasks. Done ones are in "Done and dropped". */
export function TaskList({ b }: { b: Board }) {
  const open = ordered(listed(b), b)
  const groups: { key: string; name: string; color: string; tasks: Task[] }[] = []
  for (const a of [...b.areas].sort((x, y) => x.sort - y.sort)) {
    const tasks = open.filter((t) => t.areaId === a.id)
    if (tasks.length > 0) groups.push({ key: a.id, name: a.name, color: AREA_HEX[a.color], tasks })
  }
  const known = new Set(b.areas.map((a) => a.id))
  const anywhere = open.filter((t) => t.areaId === null || !known.has(t.areaId))
  if (anywhere.length > 0)
    groups.push({ key: NONE, name: ANYWHERE_NAME, color: ANYWHERE_COLOR, tasks: anywhere })
  return (
    <div style={stack(14)} data-grouped="">
      {groups.length === 0 && <p style={muted}>Nothing open. Add a task to start.</p>}
      {groups.map((g) => (
        <section key={g.key} aria-label={g.name} style={stack(2)}>
          <h3 style={heading}>
            <span aria-hidden style={square(g.color)} />
            <span style={ellipsis}>{g.name}</span>
            <Num>{g.tasks.length}</Num>
          </h3>
          <Rows tasks={g.tasks} b={b} />
        </section>
      ))}
    </div>
  )
}

/** One stuck task: Shrink (Claude splits it into small steps), Park a week, or Drop. */
function StuckRow({ t, b }: { t: Task; b: Board }) {
  const shrinking = useChange(shrink)
  const parking = useChange(snooze)
  const dropping = useChange(remove)
  // Drop asks once more on the button itself: a stuck task was meant, once.
  const [sure, setSure] = useState(false)
  const busy = shrinking.isPending || parking.isPending || dropping.isPending
  const failed = shrinking.error ?? parking.error ?? dropping.error
  return (
    <li
      data-stuck={t.id}
      style={{
        display: 'grid',
        gridTemplateColumns: '3px minmax(0, 1fr)',
        columnGap: 10,
        padding: '6px 0',
        borderBottom: '1px solid var(--wb-card-border)',
      }}
    >
      <span aria-hidden style={bar(areaColor(b.areas, t.areaId))} />
      <div style={stack(6)}>
        <span title={t.title} style={{ ...ellipsis, fontSize: 13 }}>
          {t.title}
        </span>
        <div style={buttons}>
          <Button
            disabled={busy}
            onClick={() => {
              shrinking.mutate({ id: t.id })
            }}
          >
            {shrinking.isPending ? 'Shrinking…' : 'Shrink'}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              parking.mutate({ id: t.id, until: addDays(b.day, 7) })
            }}
          >
            Park a week
          </Button>
          <Button
            style={quiet}
            disabled={busy}
            onClick={() => {
              if (sure) dropping.mutate({ id: t.id })
              else setSure(true)
            }}
            onBlur={() => {
              setSure(false)
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || !sure) return
              e.preventDefault()
              setSure(false)
            }}
          >
            {sure ? 'Yes, drop it' : 'Drop'}
          </Button>
        </div>
        {failed !== null && (
          <p role="alert" style={alertLine}>
            {failed.message}
          </p>
        )}
      </div>
    </li>
  )
}

/** The Stuck shelf: tasks put off on several days, out of the rotation until dealt with. */
export function StuckShelf({ b }: { b: Board }) {
  const stuck = stuckOf(b)
  if (stuck.length === 0) return <p style={muted}>Nothing stuck.</p>
  return (
    <div style={stack(6)} data-shelf="">
      <p style={muted}>These keep slipping. Make one smaller, park it, or let it go.</p>
      <ul style={plainList}>
        {stuck.map((t) => (
          <StuckRow key={t.id} t={t} b={b} />
        ))}
      </ul>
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
  count?: number
  /** The heading's level: 3 inside a part that has its own h2. */
  level?: 2 | 3
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ring = useFocusRing()
  const H = props.level === 3 ? 'h3' : 'h2'
  return (
    <section aria-label={props.label} style={stack(8)} data-fold={props.label}>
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
