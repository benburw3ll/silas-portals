// The rest of the body: quick add (one line, never blocks), the task list (a flat list with area
// chips and Open / Done today tabs, or grouped by area on the wider layouts), the Stuck shelf, and
// the folds that keep the narrow body short. Skip counts and the block log are never shown.
import { Button, Num } from '@silas/ui'
import { useState, type CSSProperties, type ReactNode, type SyntheticEvent } from 'react'
import {
  add,
  done,
  remove,
  reopen,
  shrink,
  snooze,
  start,
  type Area,
  type Board,
  type Task,
} from '../contract.ts'
import { parseQuickAdd } from '../quick.ts'
import { CheckGlyph, PlayGlyph } from './glyphs.tsx'
import { useChange } from './hooks.ts'
import { ANYWHERE_COLOR, ANYWHERE_NAME, AREA_HEX, areaColor } from './palette.ts'
import {
  alertLine,
  bar,
  buttons,
  chip,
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

/** An area's name as a tag could spell it: "Deep work" is "deepwork", like "#deep-work". */
const tagKey = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** The area a typed tag names, if there is one. */
export function areaOfTag(areas: readonly Area[], tag: string): Area | undefined {
  const key = tagKey(tag)
  return areas.find((a) => tagKey(a.name) === key)
}

/**
 * Quick add: "sort the mail 15m #home" is a 15-minute task in Home. The line under it says what
 * Enter will add; no minutes takes the block's default, no tag is Anywhere, and a tag that names
 * no area makes one (the server's job). No autoFocus: the body never grabs the keyboard.
 */
export function QuickAdd({ b }: { b: Board }) {
  const [text, setText] = useState('')
  const adding = useChange(add)
  const parsed = parseQuickAdd(text)
  const known = parsed?.area == null ? undefined : areaOfTag(b.areas, parsed.area)
  const minutes = parsed?.minutes ?? known?.minutes ?? b.settings.blockMinutes
  // A brain dump: the field clears at once, so the next line can be typed while this one saves.
  // A line that fails comes back into the field, unless something new is already typed there.
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (parsed === null) return
    const line = text
    setText('')
    adding
      .mutateAsync({
        title: parsed.title,
        ...(parsed.minutes === null ? {} : { minutes: parsed.minutes }),
        // A known area goes by its id, so a tag in other capitals never makes a second one.
        ...(parsed.area === null ? {} : { area: known?.id ?? parsed.area }),
      })
      .catch(() => {
        setText((now) => (now === '' ? line : now))
      })
  }
  return (
    <form aria-label="Quick add" onSubmit={submit} style={stack(4)}>
      <div style={{ display: 'flex', gap: 6, minWidth: 0 }}>
        <input
          aria-label="Add a task"
          placeholder="sort the mail 15m #home"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={200}
          value={text}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || text === '') return
            e.preventDefault()
            setText('')
          }}
          style={{ ...field, flex: 1 }}
        />
        <Button type="submit" disabled={parsed === null}>
          Add
        </Button>
      </div>
      {parsed !== null && (
        <p data-preview="" style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={ellipsis}>“{parsed.title}”</span>
          <span style={{ flex: 'none' }}>
            · <Num>{minutes}</Num> min ·
          </span>
          {known !== undefined ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
              <span aria-hidden style={square(AREA_HEX[known.color])} />
              <span style={ellipsis}>{known.name}</span>
            </span>
          ) : (
            <span style={ellipsis}>
              {parsed.area === null ? ANYWHERE_NAME : `new area ${parsed.area}`}
            </span>
          )}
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
  minHeight: 30,
  borderBottom: '1px solid var(--wb-card-border)',
}

/** One task: its area's bar, a tick box, the title (muted while it rests: the resting day is never shown), its block and Start. */
function TaskRow({ t, b }: { t: Task; b: Board }) {
  const finishing = useChange(done)
  const reopening = useChange(reopen)
  const starting = useChange(start)
  const isDone = t.status === 'done'
  const resting = !isDone && isResting(t, b.day)
  const busy = finishing.isPending || reopening.isPending || starting.isPending
  const failed = finishing.error ?? reopening.error ?? starting.error
  const ring = useFocusRing()
  return (
    <li data-task={t.id} style={row}>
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
      <span style={{ display: 'grid', minWidth: 0, padding: '4px 0' }}>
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
        {!isDone && (
          <span style={muted}>
            <Num>{blockMinutes(t, b.areas, b.settings)}</Num> min
          </span>
        )}
        {!isDone && !resting && (
          <Button
            style={{ ...quiet, ...iconButton }}
            aria-label={`Start ${t.title}`}
            title="Start"
            disabled={busy}
            onClick={() => {
              starting.mutate({ id: t.id })
            }}
          >
            <PlayGlyph />
          </Button>
        )}
      </span>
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

const ALL = '*'
const NONE = ''

/** Segmented tabs: pressed buttons in a group, never RangePicker. */
function Tabs<T extends string>(props: {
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

/**
 * The task list. Flat (the narrow body's fold): Open / Done today tabs and a chip per area. Grouped
 * (the wider layouts): a heading per area with its tasks, then the ones done today, folded.
 */
export function TaskList({ b, grouped }: { b: Board; grouped: boolean }) {
  const [tab, setTab] = useState<'open' | 'done'>('open')
  const [area, setArea] = useState<string>(ALL)
  const open = ordered(listed(b), b)
  const doneToday = b.tasks.filter((t) => t.status === 'done')
  if (grouped) {
    const groups: { key: string; name: string; color: string; tasks: Task[] }[] = []
    for (const a of [...b.areas].sort((x, y) => x.sort - y.sort)) {
      const tasks = open.filter((t) => t.areaId === a.id)
      if (tasks.length > 0)
        groups.push({ key: a.id, name: a.name, color: AREA_HEX[a.color], tasks })
    }
    const known = new Set(b.areas.map((a) => a.id))
    const anywhere = open.filter((t) => t.areaId === null || !known.has(t.areaId))
    if (anywhere.length > 0)
      groups.push({ key: NONE, name: ANYWHERE_NAME, color: ANYWHERE_COLOR, tasks: anywhere })
    return (
      <div style={stack(14)} data-grouped="">
        {groups.length === 0 && <p style={muted}>Nothing open. Add one line to start.</p>}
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
        {doneToday.length > 0 && (
          <Fold label="Done today" count={doneToday.length} level={3}>
            {() => <Rows tasks={doneToday} b={b} />}
          </Fold>
        )}
      </div>
    )
  }
  const pool = tab === 'open' ? open : doneToday
  const present = b.areas.filter((a) => pool.some((t) => t.areaId === a.id))
  const anywhere = pool.some((t) => t.areaId === null || !present.some((a) => a.id === t.areaId))
  const shown = pool.filter((t) =>
    area === ALL
      ? true
      : area === NONE
        ? t.areaId === null || !b.areas.some((a) => a.id === t.areaId)
        : t.areaId === area,
  )
  const chips: { key: string; name: string; color: string }[] = [
    ...present.map((a) => ({ key: a.id, name: a.name, color: AREA_HEX[a.color] })),
    ...(anywhere ? [{ key: NONE, name: ANYWHERE_NAME, color: ANYWHERE_COLOR }] : []),
  ]
  return (
    <div style={stack(8)} data-flat="">
      <Tabs
        label="Which tasks"
        value={tab}
        options={[
          { value: 'open', label: 'Open' },
          { value: 'done', label: 'Done today' },
        ]}
        onChange={(v) => {
          setTab(v)
          setArea(ALL)
        }}
      />
      {chips.length > 1 && (
        <div
          role="group"
          aria-label="Areas"
          style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minWidth: 0 }}
        >
          <Button
            aria-pressed={area === ALL}
            style={chip(area === ALL)}
            onClick={() => {
              setArea(ALL)
            }}
          >
            All
          </Button>
          {chips.map((c) => (
            <Button
              key={c.key}
              aria-pressed={area === c.key}
              style={chip(area === c.key)}
              onClick={() => {
                setArea(c.key)
              }}
            >
              <span aria-hidden style={square(c.color)} />
              <span style={ellipsis}>{c.name}</span>
            </Button>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p style={muted}>{tab === 'open' ? 'Nothing open here.' : 'Nothing done yet today.'}</p>
      ) : (
        <Rows tasks={shown} b={b} />
      )}
    </div>
  )
}

/** One stuck task: Shrink (Claude splits it into small steps), Park a week, or Drop. */
function StuckRow({ t, b }: { t: Task; b: Board }) {
  const shrinking = useChange(shrink)
  const parking = useChange(snooze)
  const dropping = useChange(remove)
  // Drop deletes for good, so it asks once more on the button itself.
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
            {sure ? 'Drop for good' : 'Drop'}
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
