// Meal's widget (#358, ADR-0043): the day's list in one card, a loose food as a row and a folder
// as a header with its foods under it, the pins due last as "Pins", and the day's bar.
// A food's circle ticks it; a folder's circle ticks every food in it, one cell at a time; a food
// dragged onto a folder moves into it, and onto "Not in a folder" out of it. Under the day's bar,
// "Trained today": the split's days and Rest as chips that log the day's training. Everything else
// waits behind four folded lines at the bottom: This week (the week strip and History), Ask or
// change the plan (the AI box), Edit the list (add a food, make, rename or
// remove a folder, remove a food, with no AI) and More (End day, Fail day, a coach's PDF, Clear
// this week). On the portal's page on the hub screen (#470) the same pieces lie open side by side:
// the day's list and the edit section on the left, the week, the plan box and More on the right.
// The Fail days tile (`cards`, at the end) is the slot card with the last 7 days' fail days.
import { useAction, useConnection, useQuery } from '@silas/sdk/react'
import {
  Chip,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Num,
  ProgressBar,
  StaleBadge,
  useSlotCard,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from 'react'
import type { z } from 'zod'
import {
  ask,
  changePlan,
  clearWeek,
  dashboard,
  DAYS,
  editPlan,
  endDay,
  FAIL_WINDOW_DAYS,
  failDay,
  failDaysRead,
  importPdf,
  move,
  recent,
  toggle,
  train,
  trainingChoices,
  updated,
  type Dashboard,
  type Day,
  type Recent,
} from '../contract.ts'
import {
  countOn,
  failDaysWords,
  MEAL_FAILS_VIEW,
  sectionsFrom,
  sectionsOn,
  splitItem,
  type Folder,
  type Item,
  type Row,
} from '../glance.ts'

type Change = z.input<typeof changePlan.input>['changes'][number]
type ChangeAction = ReturnType<typeof useAction<typeof changePlan>>
type MoveAction = ReturnType<typeof useAction<typeof move>>

const WIDTH = 340
// Colours come from the family's tokens only (#358): no colour values in this file.
const GOOD = 'var(--wb-tone-good)'
const WARN = 'var(--wb-tone-warn)'
const BAD = 'var(--wb-tone-bad)'
const PRIMARY = 'var(--wb-control-primary)'
const TRACK = 'var(--wb-track)'

const muted: CSSProperties = { color: 'var(--wb-text-muted)' }
const label: CSSProperties = { ...muted, fontSize: 11, letterSpacing: 0.3 }
const card: CSSProperties = {
  background: 'var(--wb-card-bg)',
  border: '1px solid var(--wb-card-border)',
  borderRadius: 14,
  padding: '10px 12px',
  marginTop: 8,
  fontSize: 13,
  boxSizing: 'border-box',
}
const plain: CSSProperties = { all: 'unset', cursor: 'pointer', boxSizing: 'border-box' }
const pill = (bg = 'var(--wb-control-bg)', color = 'var(--wb-text)'): CSSProperties => ({
  ...plain,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '4px 10px',
  borderRadius: 999,
  fontSize: 12,
  border: '1px solid var(--wb-control-border)',
  background: bg,
  color,
})
const input: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '7px 10px',
  borderRadius: 10,
  border: '1px solid var(--wb-control-border)',
  background: TRACK,
  color: 'var(--wb-text)',
  font: 'inherit',
  fontSize: 12,
}
// A one-line text cut with an ellipsis, taking its row's room. Its length never counts in the
// body's narrowest width (`contain`): in the console's pane that width decides whether the body
// moves out to the stage, and a long "Lately" line once sent the whole body there when This week
// opened (the owner's finding, 2026-11-20).
const ellipsis: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  contain: 'inline-size',
}

const WEEKDAY: Record<Day, string> = {
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday',
  Sun: 'Sunday',
}

const days = (n: number) => `${String(n)} ${n === 1 ? 'day' : 'days'}`

/** The compact line (#295): the foods done today, the day in progress and the streak. */
export function compactLine(
  data: Dashboard | undefined,
  offline: boolean,
  failing: boolean,
): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (failing && data === undefined) {
    return { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
  }
  const n = data === undefined ? { due: 0, done: 0 } : countOn(data, data.cur)
  if (data === undefined || n.due === 0) {
    return { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
  }
  return {
    value: `${String(n.done)} of ${String(n.due)}`,
    state: `${WEEKDAY[data.cur]} · ${days(data.streak)}`,
    tone: n.done === n.due ? 'good' : 'neutral',
  }
}

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  // On the hub screen's page (#470) the frame takes the page's full width.
  const { page } = useWidgetPage()
  const data = query.data
  const today = data === undefined ? null : countOn(data, data.cur)
  const subtitle =
    data === undefined
      ? undefined
      : today !== null && today.due > 0 && today.done === today.due
        ? `${WEEKDAY[data.cur]} · everything checked`
        : WEEKDAY[data.cur]
  return (
    <WidgetFrame
      family="glass"
      title="Meals"
      subtitle={subtitle}
      compact={compactLine(data, offline, query.error !== null)}
      width={WIDTH}
      page={page ? 'wide' : undefined}
      actions={
        <>
          {/* No streak, no chip: "0 days" says nothing (#1076), as in Gratitude (#836). */}
          {data?.failed === true && (
            <span title={`You counted ${WEEKDAY[data.cur]} as a fail day (More takes it back)`}>
              <Chip tone="bad">Fail day</Chip>
            </span>
          )}
          {data !== undefined && data.streak > 0 && (
            <span title="Perfect days in a row (everything checked, optional foods skipped)">
              <Chip tone="good">
                <Num>{data.streak}</Num> {data.streak === 1 ? 'day' : 'days'}
              </Chip>
            </span>
          )}
          <StaleBadge
            updatedAt={data === undefined ? null : new Date(data.updatedAt)}
            staleAfterMs={30 * 60_000}
            offline={offline}
          />
        </>
      }
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {/* Keyed by the day in progress, so a new day starts on itself. */}
      {data !== undefined && <Body key={data.cur} data={data} />}
    </WidgetFrame>
  )
}

type Fold = 'week' | 'ai' | 'edit' | 'more'
const FOLDS: { id: Fold; text: string }[] = [
  { id: 'week', text: 'This week' },
  { id: 'ai', text: 'Ask or change the plan' },
  { id: 'edit', text: 'Edit the list' },
  { id: 'more', text: 'More' },
]

// The grown console's section headings, and its two columns (5 to 7) side by side, the list on
// the left. Inline styles, since core's content security policy refuses a <style> element: each
// column is at least COLUMN wide, so a console grown less than two of them wraps to one, the list
// first.
const heading: CSSProperties = { ...label, fontSize: 12, fontWeight: 600, margin: '0 2px 8px' }
const COLUMN = 320
const columns: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'start' }
const column = (share: number): CSSProperties => ({
  flex: `${String(share)} 1 0`,
  minWidth: COLUMN,
})

function Body({ data }: { data: Dashboard }) {
  const [day, setDay] = useState<Day>(data.cur)
  const [fold, setFold] = useState<Fold | null>(null)
  const { page } = useWidgetPage()
  // Every folder starts open; its name folds it away for the session.
  const [shut, setShut] = useState<ReadonlySet<string>>(() => new Set())
  const [dragging, setDragging] = useState<string | null>(null)
  const tick = useAction(toggle, { invalidates: [dashboard] })
  // The moves and the edit section's changes, held here for the list and the edit section both,
  // so neither takes a drop or a change while one is pending or an AI edit runs (the server's
  // edit guard would refuse it as busy). A move's error shows in the list's alert.
  const moving = useAction(move, { invalidates: [dashboard] })
  const change = useAction(changePlan, { invalidates: [dashboard] })
  const busy = change.isPending || moving.isPending || data.editing
  const [folderError, setFolderError] = useState<Error | null>(null)
  const error = folderError ?? tick.error ?? moving.error
  // The day's list: empty folders show only in the edit section.
  const sections = sectionsOn(data, day).filter((s) => s.kind === 'food' || s.items.length > 0)
  const { due, done } = countOn(data, day)
  const pct = due === 0 ? null : Math.round((done / due) * 100)
  const flip = (id: string, was: boolean) => {
    tick.mutate({ day, id, done: !was })
  }
  // The circle ticks every food of the folder still open; on a complete one it unticks them all.
  // One cell at a time, so no two writes race; a failure stops there and says so, and the rows
  // show what did land (each tick is its own saved cell, so a retry finishes the rest).
  const tickFolder = async (f: Folder) => {
    const to = !f.complete
    setFolderError(null)
    for (const i of f.items) {
      if (i.done === to) continue
      try {
        await tick.mutateAsync({ day, id: i.row.id, done: to })
      } catch (err) {
        setFolderError(err instanceof Error ? err : new Error(String(err)))
        return
      }
    }
  }
  const openOrShut = (key: string) => {
    const next = new Set(shut)
    if (!next.delete(key)) next.add(key)
    setShut(next)
  }
  const drag = {
    onDragStart: (id: string) => {
      setDragging(id)
    },
    onDragEnd: () => {
      setDragging(null)
    },
  }
  const rows =
    sections.length === 0 ? (
      <p style={{ ...muted, fontSize: 12, margin: '4px 2px 0' }}>
        Nothing due {day === data.cur ? 'today' : `on ${day}`}. Add a food, or load a plan under
        More.
      </p>
    ) : (
      <div style={{ ...card, padding: '4px 12px' }}>
        {sections.map((s, i) =>
          s.kind === 'food' ? (
            <div
              key={s.key}
              style={{
                padding: '6px 0',
                borderTop: i === 0 ? 'none' : '1px solid var(--wb-card-border)',
              }}
            >
              <FoodRow row={s.row} done={s.done} day={day} onTick={flip} drag={drag} />
            </div>
          ) : (
            <FolderRow
              key={s.key}
              folder={s}
              day={day}
              first={i === 0}
              open={!shut.has(s.key)}
              onOpen={() => {
                openOrShut(s.key)
              }}
              onTickAll={() => {
                void tickFolder(s)
              }}
              onTick={flip}
              drag={s.pins ? undefined : drag}
              onDrop={
                s.pins || busy
                  ? undefined
                  : (id) => {
                      moving.mutate({ id, to: s.name })
                    }
              }
            />
          ),
        )}
        {dragging !== null && !busy && (
          <DropZone
            onDrop={(id) => {
              setDragging(null)
              moving.mutate({ id, to: null })
            }}
          />
        )}
      </div>
    )
  // One sentence, read out as the meter's name and shown with its counts in the number face.
  const onDay = day === data.cur ? '' : ` on ${day}`
  const bar = (
    <ProgressBar
      value={pct}
      label={`${String(done)} of ${String(due)} foods${onDay}`}
      caption={
        <>
          <Num>{done}</Num> of <Num>{due}</Num> foods{onDay}
        </>
      }
      valueText={pct === null ? '--' : `${String(pct)}%`}
      tone="good"
    />
  )
  const back = day !== data.cur && (
    <button
      type="button"
      onClick={() => {
        setDay(data.cur)
      }}
      style={{ ...plain, fontSize: 11, color: PRIMARY, marginTop: 6 }}
    >
      Back to today
    </button>
  )
  const alert = error !== null && (
    <p role="alert" style={{ ...label, color: WARN, margin: '8px 2px 0' }}>
      {error.message}
    </p>
  )

  if (page) {
    // The grown console (ADR-0069): the list on the left with the edit section under it, the
    // rest open on the right; one column when the console has no room for two, the list first.
    return (
      <div data-testid="meal-page" style={columns}>
        <div style={column(5)}>
          <section aria-label="Checklist">
            <h3 style={heading}>Checklist · {WEEKDAY[day]}</h3>
            <DayStrip data={data} day={day} onDay={setDay} />
            <div style={{ marginTop: 12 }}>{bar}</div>
            {day === data.cur && <Training data={data} />}
            {back}
            {alert}
            {rows}
          </section>
          <section style={{ marginTop: 20 }}>
            <h3 style={heading}>Edit the list</h3>
            <EditList data={data} change={change} moving={moving} busy={busy} />
          </section>
        </div>
        <div style={column(7)}>
          {/* Named by their headings; the strip on the left is the "This week" group. */}
          <section>
            <h3 style={heading}>This week</h3>
            <Week data={data} day={day} onDay={setDay} page />
          </section>
          <section style={{ marginTop: 20 }}>
            <h3 style={heading}>Ask or change the plan</h3>
            <AiBox data={data} />
          </section>
          <section style={{ marginTop: 20 }}>
            <h3 style={heading}>More</h3>
            <Menu data={data} />
          </section>
        </div>
      </div>
    )
  }

  return (
    <>
      {rows}
      <div style={{ marginTop: 12 }}>{bar}</div>
      {day === data.cur && <Training data={data} />}
      {back}
      {alert}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
        {FOLDS.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-expanded={fold === f.id}
            onClick={() => {
              setFold(fold === f.id ? null : f.id)
            }}
            style={{ ...plain, fontSize: 12, ...muted, padding: '2px 4px' }}
          >
            {f.text} <span aria-hidden="true">{fold === f.id ? '▴' : '▾'}</span>
          </button>
        ))}
      </div>
      {fold === 'week' && <Week data={data} day={day} onDay={setDay} />}
      {fold === 'ai' && <AiBox data={data} />}
      {fold === 'edit' && <EditList data={data} change={change} moving={moving} busy={busy} />}
      {fold === 'more' && <Menu data={data} />}
    </>
  )
}

interface Drag {
  onDragStart: (id: string) => void
  onDragEnd: () => void
}

/** One food on the day: its circle ticks it; draggable into or out of a folder. */
function FoodRow(props: {
  row: Row
  done: boolean
  day: Day
  onTick: (id: string, was: boolean) => void
  drag: Drag | undefined
  small?: boolean
}) {
  const { row, done: on, day } = props
  const { name, amount } = splitItem(row.text)
  return (
    <div
      draggable={props.drag !== undefined}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', row.id)
        props.drag?.onDragStart(row.id)
      }}
      onDragEnd={() => {
        props.drag?.onDragEnd()
      }}
      title={props.drag === undefined ? undefined : 'Drag onto a folder, or out of it'}
    >
      <button
        type="button"
        aria-label={`${row.text} on ${day}`}
        aria-pressed={on}
        onClick={() => {
          props.onTick(row.id, on)
        }}
        style={{
          ...plain,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          width: '100%',
          padding: '4px 0',
        }}
      >
        <Circle on={on} small={props.small === true} />
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflowWrap: 'anywhere',
            color: on ? 'var(--wb-text-muted)' : 'var(--wb-text)',
            textDecoration: on ? 'line-through' : 'none',
          }}
        >
          {name}
        </span>
        {amount !== null && <span style={{ ...muted, fontSize: 12, flex: 'none' }}>{amount}</span>}
      </button>
    </div>
  )
}

/** A folder on the day (or the pins as "Pins"): its header, then its foods when open. */
function FolderRow(props: {
  folder: Folder
  day: Day
  first: boolean
  open: boolean
  onOpen: () => void
  onTickAll: () => void
  onTick: (id: string, was: boolean) => void
  drag: Drag | undefined
  onDrop: ((id: string) => void) | undefined
}) {
  const { folder, day } = props
  const [over, setOver] = useState(false)
  const drop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    setOver(false)
    const id = e.dataTransfer.getData('text/plain')
    if (id !== '') props.onDrop?.(id)
  }
  const target =
    props.onDrop === undefined
      ? {}
      : {
          onDragOver: (e: DragEvent<HTMLElement>) => {
            e.preventDefault()
            setOver(true)
          },
          onDragLeave: () => {
            setOver(false)
          },
          onDrop: drop,
        }
  return (
    <section
      aria-label={folder.name}
      {...target}
      style={{
        padding: '6px 0',
        borderTop: props.first ? 'none' : '1px solid var(--wb-card-border)',
        outline: over ? `1px solid ${PRIMARY}` : 'none',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
        <button
          type="button"
          aria-label={`${folder.complete ? 'Untick' : 'Tick'} all of ${folder.name} on ${day}`}
          aria-pressed={folder.complete}
          onClick={props.onTickAll}
          style={{ ...plain, display: 'flex' }}
        >
          <Circle on={folder.complete} />
        </button>
        <button
          type="button"
          aria-expanded={props.open}
          onClick={props.onOpen}
          style={{
            ...plain,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flex: 1,
            minWidth: 0,
          }}
        >
          <span style={{ ...ellipsis, fontWeight: 600 }}>{folder.name}</span>
          <span style={{ ...muted, fontSize: 12, flex: 'none' }}>
            <Num>{folder.done}</Num> of <Num>{folder.due}</Num>
          </span>
        </button>
      </div>
      {props.open && (
        <div style={{ padding: '4px 0 0 28px' }}>
          {folder.items.map((i: Item) => (
            <FoodRow
              key={i.row.id}
              row={i.row}
              done={i.done}
              day={day}
              onTick={props.onTick}
              drag={props.drag}
              small
            />
          ))}
        </div>
      )}
    </section>
  )
}

/** Where a dragged food lands to leave its folder: at the list's end, only while dragging. */
function DropZone({ onDrop }: { onDrop: (id: string) => void }) {
  const [over, setOver] = useState(false)
  return (
    <div
      role="region"
      aria-label="Not in a folder"
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => {
        setOver(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const id = e.dataTransfer.getData('text/plain')
        if (id !== '') onDrop(id)
      }}
      style={{
        ...label,
        marginTop: 6,
        padding: '8px 10px',
        borderRadius: 10,
        border: `1px dashed ${over ? PRIMARY : 'var(--wb-text-faint)'}`,
        textAlign: 'center',
      }}
    >
      Not in a folder
    </div>
  )
}

function Circle({ on = false, small = false }: { on?: boolean; small?: boolean }) {
  const size = small ? 16 : 18
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        flex: 'none',
        borderRadius: '50%',
        boxSizing: 'border-box',
        border: `1.5px solid ${on ? GOOD : 'var(--wb-text-faint)'}`,
        background: on ? GOOD : 'transparent',
        color: 'var(--wb-control-primary-text)',
        fontSize: small ? 10 : 11,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {on ? '✓' : ''}
    </span>
  )
}

/**
 * "Edit the list": a box that adds a food and one that makes a folder, then the whole plan
 * (every folder, empty ones too) with a rename and a Remove folder per folder and a remove per
 * food. A remove takes a second tap, as Clear this week does. Everything goes through
 * meal.change_plan: no AI.
 */
function EditList(props: {
  data: Dashboard
  change: ChangeAction
  /** A food dragged onto a folder here moves into it: the one way to fill a new, empty folder. */
  moving: MoveAction
  /** A change, a move or an AI edit is pending: every control here waits. */
  busy: boolean
}) {
  const { data, change, moving, busy } = props
  // A move's error shows in the list's alert, so it isn't said twice.
  const error = change.error
  const [food, setFood] = useState('')
  const [folder, setFolder] = useState('')
  const [armed, setArmed] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ name: string; text: string } | null>(null)
  const run = (c: Change) => {
    change.mutate({ changes: [c] })
  }
  /** Fires on the second tap of the same control; the first arms it. */
  const twice = (key: string, go: () => void) => {
    if (armed !== key) {
      setArmed(key)
      return
    }
    setArmed(null)
    go()
  }
  const disarm = () => {
    setArmed(null)
  }
  const sections = sectionsFrom(
    data.foods.map((r) => ({ folder: r.folder, item: r })),
    data.folders,
  )
  const foodLine = (r: Row, indent: boolean) => (
    <div
      key={r.id}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', r.id)
      }}
      title="Drag onto a folder to move it in"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: `3px 0 3px ${indent ? 18 : 0}px`,
      }}
    >
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{r.text}</span>
      <button
        type="button"
        aria-label={`Remove ${r.text}`}
        disabled={busy}
        onBlur={disarm}
        onClick={() => {
          twice(`food:${r.id}`, () => {
            // By its id: a stale list then removes this food or none, never another by a part.
            run({ op: 'remove_item', id: r.id })
          })
        }}
        style={{ ...plain, fontSize: 11, color: BAD, flex: 'none' }}
      >
        {armed === `food:${r.id}` ? 'Tap again to remove' : '×'}
      </button>
    </div>
  )
  return (
    <div style={{ marginTop: 8 }}>
      <form
        style={{ display: 'flex', gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault()
          const text = food.trim()
          if (text === '' || busy) return
          run({ op: 'add_item', text })
          setFood('')
        }}
      >
        <input
          aria-label="New food"
          placeholder="A food, its amount in brackets"
          value={food}
          maxLength={200}
          onChange={(e) => {
            setFood(e.currentTarget.value)
          }}
          style={input}
        />
        <button type="submit" disabled={busy} style={pill()}>
          + Add food
        </button>
      </form>
      <form
        style={{ display: 'flex', gap: 6, marginTop: 6 }}
        onSubmit={(e) => {
          e.preventDefault()
          const text = folder.trim()
          if (text === '' || busy) return
          run({ op: 'add_folder', folder: text })
          setFolder('')
        }}
      >
        <input
          aria-label="New folder name"
          placeholder="A folder, such as a meal"
          value={folder}
          maxLength={200}
          onChange={(e) => {
            setFolder(e.currentTarget.value)
          }}
          style={input}
        />
        <button type="submit" disabled={busy} style={pill()}>
          New folder
        </button>
      </form>
      {error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '8px 2px 0' }}>
          {error.message}
        </p>
      )}
      {sections.length > 0 && (
        <div style={{ ...card, padding: '4px 12px' }}>
          {sections.map((s, i) => (
            <div
              key={s.kind === 'food' ? `food:${s.item.id}` : `folder:${s.name}`}
              style={{
                padding: '4px 0',
                borderTop: i === 0 ? 'none' : '1px solid var(--wb-card-border)',
              }}
            >
              {s.kind === 'food' ? (
                foodLine(s.item, false)
              ) : (
                <section
                  aria-label={`Folder ${s.name}`}
                  onDragOver={(e) => {
                    e.preventDefault()
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    const id = e.dataTransfer.getData('text/plain')
                    if (id !== '' && !busy) moving.mutate({ id, to: s.name })
                  }}
                >
                  {renaming?.name === s.name ? (
                    <form
                      style={{ display: 'flex', gap: 6 }}
                      onSubmit={(e) => {
                        e.preventDefault()
                        const text = renaming.text.trim()
                        setRenaming(null)
                        if (text !== '' && text !== s.name && !busy) {
                          run({ op: 'rename_folder', folder: s.name, text })
                        }
                      }}
                    >
                      <input
                        aria-label={`New name for ${s.name}`}
                        value={renaming.text}
                        maxLength={200}
                        onChange={(e) => {
                          setRenaming({ name: s.name, text: e.currentTarget.value })
                        }}
                        style={input}
                      />
                      <button type="submit" disabled={busy} style={pill()}>
                        Save
                      </button>
                    </form>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ ...ellipsis, fontWeight: 600 }}>{s.name}</span>
                      <button
                        type="button"
                        aria-label={`Rename ${s.name}`}
                        disabled={busy}
                        onClick={() => {
                          setRenaming({ name: s.name, text: s.name })
                        }}
                        style={{ ...plain, fontSize: 11, color: PRIMARY, flex: 'none' }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove folder ${s.name}`}
                        disabled={busy}
                        onBlur={disarm}
                        onClick={() => {
                          twice(`folder:${s.name}`, () => {
                            run({ op: 'remove_folder', folder: s.name })
                          })
                        }}
                        style={{ ...plain, fontSize: 11, color: BAD, flex: 'none' }}
                      >
                        {armed === `folder:${s.name}` ? 'Tap again to remove' : 'Remove folder'}
                      </button>
                    </div>
                  )}
                  {s.items.length === 0 ? (
                    <p style={{ ...label, margin: '2px 0 2px 18px' }}>Empty: drag a food here.</p>
                  ) : (
                    s.items.map((r) => foodLine(r, true))
                  )}
                </section>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const isRestDay = (name: string) => name.trim().toLowerCase() === 'rest'

/**
 * "Trained today" (the owner's ask, 2026-11-22): the split's days and Rest as chips, those logged
 * for the meal day in progress lit. A tap adds a day or takes it off; Rest replaces the rest, and
 * a split day replaces Rest. Silas logs the same from chat (meal.train). Only on the day in
 * progress: an ended day's training is in its history.
 */
function Training({ data }: { data: Dashboard }) {
  const log = useAction(train, { invalidates: [dashboard] })
  if (data.split.length === 0) return null
  const choices = trainingChoices(data.split.map((s) => s.name))
  // A day the plan's split no longer has stays logged until a tap, which drops it.
  const kept = data.trained.filter((t) => choices.includes(t))
  const on = new Set(kept)
  const flip = (name: string) => {
    const next = on.has(name)
      ? kept.filter((t) => t !== name)
      : isRestDay(name)
        ? [name]
        : [...kept.filter((t) => !isRestDay(t)), name]
    log.mutate({ split: next })
  }
  return (
    <>
      <div
        role="group"
        aria-label="Trained today"
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginTop: 10 }}
      >
        <span style={{ ...label, marginRight: 2 }}>
          {kept.length === 0 ? 'Trained today?' : 'Trained today'}
        </span>
        {choices.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={on.has(name)}
            disabled={log.isPending}
            onClick={() => {
              flip(name)
            }}
            style={on.has(name) ? pill(PRIMARY, 'var(--wb-control-primary-text)') : pill()}
          >
            {name}
          </button>
        ))}
      </div>
      {log.error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '8px 2px 0' }}>
          {log.error.message}
        </p>
      )}
    </>
  )
}

/**
 * "This week": the strip of seven days (tap one to see or fix it) and History. On the page the
 * strip sits with the list instead, and History's grid keeps its ring size.
 */
function Week(props: { data: Dashboard; day: Day; onDay: (d: Day) => void; page?: boolean }) {
  return (
    <div style={{ marginTop: 8 }}>
      {props.page !== true && <DayStrip data={props.data} day={props.day} onDay={props.onDay} />}
      <History page={props.page === true} />
    </div>
  )
}

/** The strip of seven days: which day the list shows, and how far each one got. */
function DayStrip({ data, day, onDay }: { data: Dashboard; day: Day; onDay: (d: Day) => void }) {
  const curAt = DAYS.indexOf(data.cur)
  return (
    <div
      role="group"
      aria-label="This week"
      style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4 }}
    >
      {DAYS.map((d, i) => {
        const n = countOn(data, d)
        const fill =
          n.due > 0 && n.done === n.due
            ? GOOD
            : n.done > 0
              ? WARN
              : i > curAt
                ? 'transparent'
                : TRACK
        return (
          <button
            key={d}
            type="button"
            aria-label={`${d}: ${String(n.done)} of ${String(n.due)}`}
            aria-pressed={d === day}
            onClick={() => {
              onDay(d)
            }}
            style={{ ...plain, textAlign: 'center', padding: '2px 0' }}
          >
            <div
              style={{
                fontSize: 11,
                color: d === day ? PRIMARY : 'var(--wb-text-muted)',
                fontWeight: d === day ? 600 : 400,
              }}
            >
              {d.slice(0, 1)}
            </div>
            <div
              style={{
                height: 4,
                borderRadius: 2,
                marginTop: 4,
                background: TRACK,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: n.due === 0 ? 0 : `${String(Math.round((n.done / n.due) * 100))}%`,
                  background: d === data.cur && n.done < n.due ? PRIMARY : fill,
                }}
              />
            </div>
          </button>
        )
      })}
    </div>
  )
}

/**
 * End day, Fail day, a coach's PDF and Clear this week, behind "More". Fail counts the day in
 * progress as a fail day (never perfect) and, pressed again, takes it back; the count under the
 * buttons is the last FAIL_WINDOW_DAYS days, today included.
 */
function Menu({ data }: { data: Dashboard }) {
  const end = useAction(endDay, { invalidates: [dashboard, recent] })
  const fail = useAction(failDay, { invalidates: [dashboard, recent, failDaysRead] })
  const clear = useAction(clearWeek, { invalidates: [dashboard, recent] })
  const [armed, setArmed] = useState(false)
  const error = end.error ?? fail.error ?? clear.error
  return (
    <div style={{ ...card, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      <button
        type="button"
        title="Log today now and move on to tomorrow"
        disabled={end.isPending}
        onClick={() => {
          end.mutate({})
        }}
        style={pill()}
      >
        End {data.cur}
      </button>
      <button
        type="button"
        aria-pressed={data.failed}
        title={
          data.failed
            ? `Take back the fail day on ${WEEKDAY[data.cur]}`
            : `Count ${WEEKDAY[data.cur]} as a fail day: it won't be a perfect day`
        }
        disabled={fail.isPending}
        onClick={() => {
          fail.mutate({ failed: !data.failed })
        }}
        style={pill(undefined, BAD)}
      >
        {data.failed ? `Undo fail ${data.cur}` : `Fail ${data.cur}`}
      </button>
      <ImportPdf />
      <button
        type="button"
        disabled={clear.isPending}
        onBlur={() => {
          setArmed(false)
        }}
        onClick={() => {
          if (!armed) {
            setArmed(true)
            return
          }
          setArmed(false)
          clear.mutate({})
        }}
        style={pill(undefined, BAD)}
      >
        {armed ? 'Tap again to clear' : 'Clear this week'}
      </button>
      <p style={{ ...label, margin: '4px 2px 0', width: '100%' }}>
        {failDaysWords(data.failDays)} in the last {FAIL_WINDOW_DAYS} days
      </p>
      {error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '4px 2px 0', width: '100%' }}>
          {error.message}
        </p>
      )}
    </div>
  )
}

const CELL: Record<Recent['days'][number]['state'], CSSProperties> = {
  perfect: { background: GOOD },
  partial: { background: WARN, opacity: 0.6 },
  missed: { background: BAD, opacity: 0.5 },
  failed: { background: BAD },
  untracked: { border: '1px dashed var(--wb-text-faint)' },
  today: { border: `2px solid ${PRIMARY}` },
  future: { background: TRACK },
}

const STATE_WORDS: Record<Recent['days'][number]['state'], string> = {
  perfect: 'perfect',
  partial: 'partly done',
  missed: 'nothing ticked',
  failed: 'fail day',
  untracked: 'not tracked',
  today: 'today',
  future: 'to come',
}

/**
 * The last four weeks from meal.recent, and a few stats. On the page the day grid keeps about its
 * ring size: square cells across a wide column would push the plan box off the screen.
 */
function History({ page = false }: { page?: boolean }) {
  const query = useQuery(recent, {}, { refreshOn: [updated] })
  const r = query.data
  if (query.error !== null) return <p role="alert">{query.error.message}</p>
  if (r === undefined) return <p style={{ ...muted, marginTop: 12 }}>Loading…</p>
  const logged = r.days.some((d) => d.done !== null && d.state !== 'today')
  return (
    <section aria-label="History" style={{ marginTop: 12 }}>
      <div style={{ ...label, marginBottom: 6 }}>Last four weeks</div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, 1fr)',
          gap: 5,
          textAlign: 'center',
          maxWidth: page ? 320 : undefined,
        }}
      >
        {DAYS.map((d) => (
          <div key={d} style={label}>
            {d.slice(0, 1)}
          </div>
        ))}
        {r.days.map((d) => (
          <div
            key={d.date}
            role="img"
            aria-label={`${d.date}: ${STATE_WORDS[d.state]}${d.due === null ? '' : `, ${String(d.done)} of ${String(d.due)}`}`}
            title={`${d.day} ${d.date.slice(5)}: ${STATE_WORDS[d.state]}`}
            style={{ aspectRatio: '1', borderRadius: 6, boxSizing: 'border-box', ...CELL[d.state] }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 8, ...label }}>
        <Key style={CELL.perfect}>perfect</Key>
        <Key style={CELL.partial}>partial</Key>
        <Key style={CELL.failed}>fail day</Key>
        <Key style={CELL.untracked}>not tracked</Key>
      </div>

      {!logged ? (
        <p style={{ ...muted, fontSize: 12, margin: '12px 2px 0' }}>
          No days logged yet. Each morning the day before lands here, and Silas reads the same
          record.
        </p>
      ) : (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: 6,
              marginTop: 12,
            }}
          >
            <Tile name="Perfect" value={String(r.perfectDays)} />
            <Tile name="Best run" value={String(r.bestStreak)} />
            <Tile name="Done" value={r.donePct === null ? '–' : `${String(r.donePct)}%`} />
          </div>
          {r.missedMost.length > 0 && (
            <div style={card}>
              <div style={{ ...label, marginBottom: 4 }}>Most missed</div>
              {r.missedMost.map((m) => (
                <div key={m.item} style={{ display: 'flex', gap: 8, padding: '3px 0' }}>
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{m.item}</span>
                  <span style={{ ...muted, flex: 'none' }}>{days(m.missed)}</span>
                </div>
              ))}
            </div>
          )}
          <div style={card} aria-label="Lately">
            {r.lately.map((d) => (
              <div key={d.date} style={{ display: 'flex', gap: 10, padding: '4px 0' }}>
                <span style={{ ...muted, width: 52, flex: 'none' }}>
                  {d.day} {Number(d.date.slice(8))}
                </span>
                <span style={ellipsis}>
                  {d.done}/{d.due}
                  {d.missed.length > 0 &&
                    ` · ${d.missed.map((x) => splitItem(x.replace(/^[^:]*:\s*/, '')).name).join(', ')}`}
                </span>
                {d.perfect && <span style={{ color: GOOD }}>✓</span>}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

function Key({ style, children }: { style: CSSProperties; children: ReactNode }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <span style={{ width: 8, height: 8, borderRadius: 2, boxSizing: 'border-box', ...style }} />
      {children}
    </span>
  )
}

function Tile({ name, value }: { name: string; value: string }) {
  return (
    <div style={{ ...card, marginTop: 0, padding: '8px 10px' }}>
      <div style={label}>{name}</div>
      <div style={{ fontSize: 18, fontWeight: 600 }}>
        <Num>{value}</Num>
      </div>
    </div>
  )
}

/** How long a reply stays whole before it folds to its first line (#1076). */
const REPLY_FOLD_MS = 60_000

/** The last reply: its words, which one it is (a new one starts a new minute) and whether folded. */
interface Reply {
  text: string
  n: number
  folded: boolean
}

/** One box for both: ask about the results, or change the plan. */
function AiBox({ data }: { data: Dashboard }) {
  const change = useAction(editPlan, { invalidates: [dashboard] })
  const question = useAction(ask)
  const [text, setText] = useState('')
  const [reply, setReply] = useState<Reply | null>(null)
  const count = useRef(0)
  const busy = change.isPending || question.isPending || data.editing
  // A reply folds to its first line after a minute, so it doesn't read like a change log in the
  // pane (#1076). Opened again by "more", it stays open until the next one.
  const shown = reply?.n
  useEffect(() => {
    if (shown === undefined) return
    const fold = setTimeout(() => {
      setReply((r) => (r?.n === shown ? { ...r, folded: true } : r))
    }, REPLY_FOLD_MS)
    return () => {
      clearTimeout(fold)
    }
  }, [shown])
  const say = (out: string) => {
    count.current += 1
    setReply({ text: out, n: count.current, folded: false })
  }
  const go = (kind: 'ask' | 'change') => {
    const t = text.trim()
    if (t === '' || busy) return
    setReply(null)
    const done = (out: string) => {
      say(out)
      if (kind === 'change') setText('')
    }
    const failed = (err: Error) => {
      say(`Couldn't ${kind === 'ask' ? 'answer' : 'update'}: ${err.message}`)
    }
    if (kind === 'ask') {
      question.mutate(
        { question: t },
        {
          onSuccess: (o) => {
            done(o.answer)
          },
          onError: failed,
        },
      )
    } else {
      change.mutate(
        { change: t },
        {
          onSuccess: (o) => {
            done(o.result)
          },
          onError: failed,
        },
      )
    }
  }
  return (
    <div style={{ marginTop: 8 }}>
      <form
        style={{ display: 'flex', gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault()
          go(text.trim().endsWith('?') ? 'ask' : 'change')
        }}
      >
        <input
          aria-label="Change the plan or ask"
          placeholder="✨ Change the plan or ask a question"
          value={text}
          maxLength={1000}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
          style={input}
        />
        {text.trim() !== '' && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                go('ask')
              }}
              style={pill()}
            >
              Ask
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                go('change')
              }}
              style={pill(PRIMARY, 'var(--wb-control-primary-text)')}
            >
              Change
            </button>
          </>
        )}
      </form>
      {busy ? (
        <p style={replyText}>Thinking…</p>
      ) : (
        reply !== null && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, margin: '8px 2px 0' }}>
            {reply.folded ? (
              <>
                <p style={{ ...replyText, ...ellipsis, margin: 0 }}>{reply.text.split('\n')[0]}</p>
                <button
                  type="button"
                  onClick={() => {
                    setReply({ ...reply, folded: false })
                  }}
                  style={{ ...plain, fontSize: 12, color: 'var(--wb-text-secondary)' }}
                >
                  more
                </button>
              </>
            ) : (
              <p style={{ ...replyText, flex: 1, minWidth: 0, margin: 0 }}>{reply.text}</p>
            )}
            <button
              type="button"
              aria-label="Dismiss the reply"
              title="Dismiss the reply"
              onClick={() => {
                setReply(null)
              }}
              style={{ ...plain, fontSize: 12, color: 'var(--wb-text-secondary)' }}
            >
              ✕
            </button>
          </div>
        )
      )}
    </div>
  )
}

/** The plan box's reply: small, kept whole up to 260 px, then it scrolls. */
const replyText: CSSProperties = {
  fontSize: 12,
  whiteSpace: 'pre-wrap',
  margin: '8px 2px 0',
  maxHeight: 260,
  overflowY: 'auto',
  color: 'var(--wb-text-secondary)',
}

/** A coach's PDF goes to Claude, and becomes the plan. */
function ImportPdf() {
  const file = useRef<HTMLInputElement>(null)
  const run = useAction(importPdf, { invalidates: [dashboard] })
  const [text, setText] = useState('New plan PDF')
  const pick = (f: File) => {
    setText('Reading plan…')
    const reader = new FileReader()
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : ''
      run.mutate(
        { pdf: url.slice(url.indexOf(',') + 1) },
        {
          onSuccess: () => {
            setText('New plan loaded ✓')
          },
          onError: () => {
            setText('Import failed, tap to retry')
          },
        },
      )
    }
    reader.onerror = () => {
      setText('Import failed, tap to retry')
    }
    reader.readAsDataURL(f)
  }
  return (
    <>
      <button
        type="button"
        disabled={run.isPending}
        onClick={() => file.current?.click()}
        style={pill()}
      >
        {text}
      </button>
      <input
        ref={file}
        type="file"
        accept="application/pdf"
        aria-label="Plan PDF"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0]
          if (f !== undefined) pick(f)
          e.currentTarget.value = ''
        }}
      />
    </>
  )
}

/**
 * The Fail days tile (the `fails` card view, ADR-0032), drawn in a 288 by 80 slot under the
 * portal's name: the fail days in the last FAIL_WINDOW_DAYS days, the day in progress included,
 * as one big number and its words, and whether today is one. A press opens the body under the
 * slot. The owner picks it in the hub; it fills no slot by default.
 */
export function FailTile() {
  const q = useQuery(failDaysRead, { days: FAIL_WINDOW_DAYS }, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const { expand } = useSlotCard()
  const r = q.data
  const words =
    offline || r === undefined
      ? offline
        ? COMPACT_STATE_TEXT.offline
        : q.error !== null
          ? COMPACT_STATE_TEXT.failing
          : 'Connecting…'
      : null
  return (
    <button
      type="button"
      title="Open Meals"
      data-meal-fail-tile=""
      onClick={() => {
        expand()
      }}
      style={{
        ...plain,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        minWidth: 0,
        borderRadius: 6,
      }}
    >
      {words !== null || r === undefined ? (
        <span style={muted}>{words}</span>
      ) : (
        <>
          <span
            style={{
              fontSize: 28,
              lineHeight: '30px',
              fontWeight: 600,
              color: r.count > 0 ? BAD : 'var(--wb-text)',
            }}
          >
            <Num>{r.count}</Num>
          </span>
          {/* The words take the row's room: `ellipsis` gives its lines no width of their own. */}
          <span style={{ display: 'grid', flex: 1, minWidth: 0, fontSize: 12, lineHeight: '15px' }}>
            <span style={{ ...ellipsis, color: 'var(--wb-text)' }}>
              {r.count === 1 ? 'fail day' : 'fail days'} in {r.days} days
            </span>
            <span style={{ ...ellipsis, ...muted }}>
              {r.failedToday ? 'Today is a fail day' : `${String(r.total)} in all`}
            </span>
          </span>
        </>
      )}
    </button>
  )
}

/** The cards this portal draws in a slot window, by glance view id (manifest.ts). */
export const cards = { [MEAL_FAILS_VIEW]: FailTile }
