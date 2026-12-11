// Meal's widget (#358, ADR-0043) with its day bar (#1348). On top, the day bar (./daybar.tsx): which day shows,
// arrows and the week's seven days to another one, back to the calendar's first day. Under it,
// three tabs. Day is the shown day: its facts on one line, its list in one card (a loose food as
// a row, a folder as a header with its foods under it, the pins due last as "Pins"), the day's
// bar, its figure beside the training chips, its extra food (./extras.tsx), and End day and the
// Fail day switch. The day in progress is read from meal.dashboard and a day already ended from
// meal.day; a tick on one is saved through meal.tick, which puts its record right. Calendar is
// the last four weeks (./calendar.tsx): a press on a day opens it on Day. Plan is what changes
// the plan: the AI box, the edit section (add a food, make, rename or remove a folder, remove a
// food, with no AI), a coach's PDF and Clear this week. On the portal's page on the hub screen
// (#470) the same pieces lie open side by side: the day on the left with the edit section folded
// under it (it lists the plan a second time), the calendar and the plan's parts on the right.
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
import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import type { z } from 'zod'
import {
  ask,
  changePlan,
  clearWeek,
  dashboard,
  day as dayAction,
  editPlan,
  endDay,
  undoEndDay,
  FAIL_WINDOW_DAYS,
  failDay,
  failDaysRead,
  importPdf,
  move,
  recent,
  tick as tickAction,
  toggle,
  train,
  updated,
  type Dashboard,
  type Day,
  type Extra,
  type Recent,
} from '../contract.ts'
import {
  countOn,
  failDaysWords,
  MEAL_FAILS_VIEW,
  sectionsFrom,
  sectionsOfDay,
  sectionsOn,
  splitItem,
  type DaySection,
  type Folder,
  type Item,
  type Row,
} from '../glance.ts'
import { manifest } from '../manifest.ts'
import { DayFacts, DayFigure, History, partsOf, TrainingChips, weekdayOf } from './calendar.tsx'
import { DayBar } from './daybar.tsx'
import { Extras } from './extras.tsx'
import {
  BAD,
  card,
  ellipsis,
  FAINT,
  field,
  GOOD,
  label,
  MUTED,
  muted,
  pill,
  plain,
  PRIMARY,
  primaryPill,
  Quiet,
  TEXT,
  WARN,
  WEEKDAY,
} from './styles.tsx'

type Change = z.input<typeof changePlan.input>['changes'][number]
type ChangeAction = ReturnType<typeof useAction<typeof changePlan>>
type MoveAction = ReturnType<typeof useAction<typeof move>>

const WIDTH = 340
// Colours come from the family's tokens only (#358, ./styles.tsx): no colour values in this file.

const input = field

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
    state: `${WEEKDAY[data.cur]} · ${String(data.streak)} perfect ${data.streak === 1 ? 'day' : 'days'}`,
    tone: n.done === n.due ? 'good' : 'neutral',
  }
}

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  // The calendar's four weeks, read with the body: the day bar's week, a day's facts and the
  // Calendar tab all come from them, and with the weeks already read the calendar paints in its
  // first frame instead of "Loading…" (the lead's finding on the console, 2026-11-26).
  const weeks = useQuery(recent, {}, { refreshOn: [updated] }).data
  const offline = useConnection() === 'offline'
  // On the hub screen's page (#470) the frame takes the page's full width.
  const { page } = useWidgetPage()
  const data = query.data
  // The day shown (#1348): a day already ended the owner went back to, else the day in progress.
  const [picked, setPicked] = useState<string | null>(null)
  const from = weeks?.days[0]?.date
  const date =
    data === undefined
      ? undefined
      : picked !== null && from !== undefined && picked >= from && picked < data.date
        ? picked
        : data.date
  const past = data !== undefined && date !== undefined && date !== data.date
  const today = data === undefined ? null : countOn(data, data.cur)
  const day = date === undefined ? undefined : weekdayOf(date)
  const subtitle =
    data === undefined || date === undefined || day === undefined
      ? undefined
      : past
        ? `${WEEKDAY[day]} · ${partsOf(date).month} ${String(partsOf(date).dom)}`
        : today !== null && today.due > 0 && today.done === today.due
          ? `${WEEKDAY[data.cur]} · everything checked`
          : WEEKDAY[data.cur]
  const failed = past
    ? weeks?.days.find((d) => d.date === date)?.state === 'failed'
    : data?.failed === true
  return (
    <WidgetFrame
      family="glass"
      title={manifest.name}
      subtitle={subtitle}
      compact={compactLine(data, offline, query.error !== null)}
      width={WIDTH}
      page={page ? 'wide' : undefined}
      actions={
        <>
          {/* No streak, no chip: "0 days" says nothing (#1076). */}
          {failed && day !== undefined && (
            <span title={`${WEEKDAY[day]} is a fail day (its Fail day switch takes it back)`}>
              <Chip tone="bad">Fail day</Chip>
            </span>
          )}
          {data !== undefined && data.streak > 0 && (
            <span title="Perfect days in a row (everything checked, optional foods skipped)">
              <Chip tone="good">
                <Num>{data.streak}</Num> perfect {data.streak === 1 ? 'day' : 'days'}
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
      {data !== undefined && date !== undefined && (
        <Body
          data={data}
          weeks={weeks}
          date={date}
          onDate={(d) => {
            // The day in progress is followed, not pinned: the next morning it is the new day.
            setPicked(d >= data.date ? null : d)
          }}
        />
      )}
    </WidgetFrame>
  )
}

type Tab = 'day' | 'calendar' | 'plan'
const TABS: { id: Tab; text: string }[] = [
  { id: 'day', text: 'Day' },
  { id: 'calendar', text: 'Calendar' },
  { id: 'plan', text: 'Plan' },
]

// The grown console's section headings, and its two columns (5 to 7) side by side, the day on
// the left. Inline styles, since core's content security policy refuses a <style> element: each
// column is at least COLUMN wide, so a console grown less than two of them wraps to one, the day
// first.
const heading: CSSProperties = { ...label, fontSize: 12, fontWeight: 600, margin: '0 2px 8px' }
const COLUMN = 320
const columns: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'start' }
const column = (share: number): CSSProperties => ({
  flex: `${String(share)} 1 0`,
  minWidth: COLUMN,
})
/** A section's name inside a tab. */
const section: CSSProperties = { ...label, margin: '14px 2px 0' }

/**
 * The body (#1348): the day bar on top, then three tabs. Day is the shown day, read and put
 * right; Calendar is the four weeks, where a press opens that day on Day; Plan is what changes
 * the plan. On the hub's page the same pieces lie open side by side, with no tabs.
 */
function Body(props: {
  data: Dashboard
  weeks: Recent | undefined
  date: string
  onDate: (date: string) => void
}) {
  const { data, weeks, date } = props
  const [tab, setTab] = useState<Tab>('day')
  const [editing, setEditing] = useState(false)
  const { page } = useWidgetPage()
  // The moves and the edit section's changes, held here for the list and the edit section both,
  // so neither takes a drop or a change while one is pending or an AI edit runs (the server's
  // edit guard would refuse it as busy). A move's error shows in the list's alert.
  const moving = useAction(move, { invalidates: [dashboard] })
  const change = useAction(changePlan, { invalidates: [dashboard] })
  const busy = change.isPending || moving.isPending || data.editing
  const today = data.date
  const unit = weeks?.weightUnit ?? null
  const facts = weeks?.days.find((d) => d.date === date)
  const bar = (
    <DayBar
      date={date}
      today={today}
      from={weeks?.days[0]?.date ?? today}
      days={weeks?.days}
      unit={unit}
      onDate={props.onDate}
    />
  )
  const split = data.split.map((s) => s.name)
  const dayPane = (
    <>
      {facts !== undefined && <DayFacts d={facts} unit={unit} />}
      {date === today ? (
        <Today data={data} moving={moving} busy={busy} />
      ) : (
        // Keyed by the day, so each day starts with its own folders open and no stale error.
        <Past
          key={date}
          date={date}
          split={split}
          failDays={data.failDays}
          cheatDay={data.cheatDay}
        />
      )}
    </>
  )

  if (page) {
    // The grown console (ADR-0069): the day on the left with the edit section under it, the rest
    // open on the right; one column when the console has no room for two, the day first. The
    // edit section lists the whole plan again, so it waits behind its heading here too.
    return (
      <div data-testid="meal-page" style={columns}>
        <div style={column(5)}>
          <section aria-label="Checklist">
            <h3 style={heading}>Checklist · {WEEKDAY[weekdayOf(date)]}</h3>
            {bar}
            {dayPane}
          </section>
          <section style={{ marginTop: 20 }}>
            <h3 style={{ ...heading, margin: '0 0 8px' }}>
              <button
                type="button"
                aria-expanded={editing}
                onClick={() => {
                  setEditing(!editing)
                }}
                style={{ ...plain, padding: '0 2px', borderRadius: 6 }}
              >
                Edit the list <span aria-hidden="true">{editing ? '▴' : '▾'}</span>
              </button>
            </h3>
            {editing && <EditList data={data} change={change} moving={moving} busy={busy} />}
          </section>
        </div>
        <div style={column(7)}>
          <section>
            <h3 style={heading}>Calendar</h3>
            <History page date={date} onDate={props.onDate} />
          </section>
          <section style={{ marginTop: 20 }}>
            <h3 style={heading}>Ask or change the plan</h3>
            <AiBox data={data} />
          </section>
          <section style={{ marginTop: 20 }}>
            <h3 style={heading}>Plan file</h3>
            <PlanFile />
          </section>
        </div>
      </div>
    )
  }

  return (
    <>
      {bar}
      <div
        role="tablist"
        aria-label={manifest.name}
        style={{
          display: 'flex',
          gap: 18,
          margin: '12px 2px 0',
          borderBottom: '1px solid var(--wb-card-border)',
        }}
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => {
              setTab(t.id)
            }}
            style={{
              ...plain,
              fontSize: 12,
              padding: '4px 0 6px',
              marginBottom: -1,
              color: tab === t.id ? TEXT : MUTED,
              fontWeight: tab === t.id ? 600 : 400,
              borderBottom: `2px solid ${tab === t.id ? TEXT : 'transparent'}`,
            }}
          >
            {t.text}
          </button>
        ))}
      </div>
      {tab === 'day' && dayPane}
      {tab === 'calendar' && (
        <History
          date={date}
          onDate={(d) => {
            // A pressed day opens on the Day tab, ready to read and put right.
            props.onDate(d)
            setTab('day')
          }}
        />
      )}
      {tab === 'plan' && (
        <>
          <div style={section}>Ask or change the plan</div>
          <AiBox data={data} />
          <div style={section}>Edit the list</div>
          <EditList data={data} change={change} moving={moving} busy={busy} />
          <div style={section}>Plan file</div>
          <PlanFile />
        </>
      )}
    </>
  )
}

/** The day in progress: its list from the week's ticks, with folders to drag a food into. */
function Today(props: { data: Dashboard; moving: MoveAction; busy: boolean }) {
  const { data } = props
  const tick = useAction(toggle, { invalidates: [dashboard] })
  // The day's list: empty folders show only in the edit section.
  const sections = sectionsOn(data, data.cur).filter((s) => s.kind === 'food' || s.items.length > 0)
  return (
    <DayPane
      view={{
        date: data.date,
        day: data.cur,
        today: true,
        sections,
        ...countOn(data, data.cur),
        trained: data.trained,
        failed: data.failed,
        extras: data.extras,
      }}
      split={data.split.map((s) => s.name)}
      failDays={data.failDays}
      cheatDay={data.cheatDay}
      onTick={(id, done) => tick.mutateAsync({ day: data.cur, id, done })}
      error={tick.error ?? props.moving.error}
      onMove={
        props.busy
          ? undefined
          : (id, to) => {
              props.moving.mutate({ id, to })
            }
      }
    />
  )
}

/**
 * A day already ended (#1348): its list as meal.day reads it (its record's foods, or the plan it
 * had with no record), each tick saved at once through meal.tick, which puts the day's record,
 * the perfect days and the streak right.
 */
function Past(props: {
  date: string
  split: readonly string[]
  failDays: number
  cheatDay: Day | null
}) {
  const { date } = props
  const query = useQuery(dayAction, { date }, { refreshOn: [updated] })
  const tick = useAction(tickAction, { invalidates: [dayAction, recent, dashboard] })
  const view = query.data
  if (query.error !== null) {
    return (
      <p role="alert" style={{ ...label, color: WARN, margin: '10px 2px 0' }}>
        {query.error.message}
      </p>
    )
  }
  if (view === undefined) return <p style={{ ...muted, fontSize: 12, marginTop: 12 }}>Loading…</p>
  return (
    <DayPane
      view={{
        date,
        day: view.day,
        today: false,
        sections: sectionsOfDay(view),
        due: view.due,
        done: view.done,
        trained: view.trained,
        failed: view.failed,
        extras: view.extras,
      }}
      split={props.split}
      failDays={props.failDays}
      cheatDay={props.cheatDay}
      onTick={(id, done) => tick.mutateAsync({ date, id, done })}
      error={tick.error}
      onMove={undefined}
    />
  )
}

/** A day as the Day tab draws it, whichever day it is. */
interface DayShown {
  date: string
  day: Day
  /** The meal day in progress. */
  today: boolean
  sections: DaySection[]
  due: number
  done: number
  trained: readonly string[]
  failed: boolean
  extras: readonly Extra[]
}

/**
 * The Day tab's content for the shown day: its list in one card (a loose food as a row, a folder
 * as a header with its foods under it, the pins due last as "Pins"), the day's bar, its figure
 * beside its training chips, its extra food, and its buttons. A food's circle ticks it; a
 * folder's circle ticks every food in it, one at a time. With `onMove` (the day in progress), a
 * food dragged onto a folder moves into it, and onto "Not in a folder" out of it.
 */
function DayPane(props: {
  view: DayShown
  split: readonly string[]
  failDays: number
  /** The weekday the cheat meal is on, when the owner set one. */
  cheatDay: Day | null
  onTick: (id: string, done: boolean) => Promise<unknown>
  error: Error | null
  onMove: ((id: string, to: string | null) => void) | undefined
}) {
  const { view } = props
  const { day, sections, due, done } = view
  // Every folder starts open; its name folds it away for the session.
  const [shut, setShut] = useState<ReadonlySet<string>>(() => new Set())
  const [dragging, setDragging] = useState<string | null>(null)
  const [folderError, setFolderError] = useState<Error | null>(null)
  const error = folderError ?? props.error
  const pct = due === 0 ? null : Math.round((done / due) * 100)
  const flip = (id: string, was: boolean) => {
    setFolderError(null)
    // A failure shows through `error`, from the action that made the tick.
    props.onTick(id, !was).catch(() => undefined)
  }
  // The circle ticks every food of the folder still open; on a complete one it unticks them all.
  // One at a time, so no two writes race; a failure stops there and says so, and the rows show
  // what did land (each tick is its own saved cell, so a retry finishes the rest).
  const tickFolder = async (f: Folder) => {
    const to = !f.complete
    setFolderError(null)
    for (const i of f.items) {
      if (i.done === to) continue
      try {
        await props.onTick(i.row.id, to)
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
  const drag =
    props.onMove === undefined
      ? undefined
      : {
          onDragStart: (id: string) => {
            setDragging(id)
          },
          onDragEnd: () => {
            setDragging(null)
          },
        }
  const onMove = props.onMove
  const rows =
    sections.length === 0 ? (
      <p style={{ ...muted, fontSize: 12, margin: '12px 2px 0' }}>
        {view.today
          ? 'Nothing due today. Add a food, or load a plan, on the Plan tab.'
          : `Nothing was due on ${WEEKDAY[day]}.`}
      </p>
    ) : (
      <div style={{ ...card, padding: '4px 12px', marginTop: 10 }}>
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
                s.pins || onMove === undefined
                  ? undefined
                  : (id) => {
                      onMove(id, s.name)
                    }
              }
            />
          ),
        )}
        {dragging !== null && onMove !== undefined && (
          <DropZone
            onDrop={(id) => {
              setDragging(null)
              onMove(id, null)
            }}
          />
        )}
      </div>
    )
  // One sentence, read out as the meter's name and shown with its counts in the number face.
  const onDay = view.today ? '' : ` on ${day}`
  return (
    <>
      {rows}
      <div style={{ marginTop: 12 }}>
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
      </div>
      <Training view={view} split={props.split} />
      <Extras
        date={view.date}
        day={day}
        today={view.today}
        extras={view.extras}
        failed={view.failed}
        cheatDay={props.cheatDay === day}
      />
      {error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '8px 2px 0' }}>
          {error.message}
        </p>
      )}
      <DayActions view={view} failDays={props.failDays} />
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
  /** Sends one change; `landed` runs once it lands, so a refusal leaves what was typed in place. */
  const run = (c: Change, landed?: () => void) => {
    change.mutate({ changes: [c] }, landed === undefined ? undefined : { onSuccess: landed })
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
      <Quiet
        label={`Remove ${r.text}`}
        armed={armed === `food:${r.id}`}
        size={armed === `food:${r.id}` ? 11 : 14}
        disabled={busy}
        onBlur={disarm}
        onClick={() => {
          twice(`food:${r.id}`, () => {
            // By its id: a stale list then removes this food or none, never another by a part.
            run({ op: 'remove_item', id: r.id })
          })
        }}
      >
        {armed === `food:${r.id}` ? 'Tap again to remove' : '×'}
      </Quiet>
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
          run({ op: 'add_item', text }, () => {
            setFood((now) => (now.trim() === text ? '' : now))
          })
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
          run({ op: 'add_folder', folder: text }, () => {
            setFolder((now) => (now.trim() === text ? '' : now))
          })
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
                        if (busy) return
                        if (text === '' || text === s.name) {
                          setRenaming(null)
                          return
                        }
                        // Open until it lands: a refused name stays in the box to change.
                        run({ op: 'rename_folder', folder: s.name, text }, () => {
                          setRenaming(null)
                        })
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
                      <Quiet
                        label={`Rename ${s.name}`}
                        hot={PRIMARY}
                        disabled={busy}
                        onClick={() => {
                          setRenaming({ name: s.name, text: s.name })
                        }}
                      >
                        Rename
                      </Quiet>
                      <Quiet
                        label={`Remove folder ${s.name}`}
                        armed={armed === `folder:${s.name}`}
                        disabled={busy}
                        onBlur={disarm}
                        onClick={() => {
                          twice(`folder:${s.name}`, () => {
                            run({ op: 'remove_folder', folder: s.name })
                          })
                        }}
                      >
                        {armed === `folder:${s.name}` ? 'Tap again to remove' : 'Remove folder'}
                      </Quiet>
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

/**
 * What was trained on the shown day (the owner's asks, 2026-11-22 and 2026-11-29): its body
 * figure beside the split's days and Rest as chips, those logged lit (./calendar.tsx's
 * TrainingChips). A tap saves at once: the day in progress with no date, a day already ended with
 * its own. Silas logs the same from chat (meal.train). Nothing with no split.
 */
function Training({ view, split }: { view: DayShown; split: readonly string[] }) {
  const log = useAction(train, { invalidates: [dashboard, recent, dayAction] })
  if (split.length === 0) return null
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12 }}>
        <span
          aria-hidden="true"
          style={{
            flex: 'none',
            width: 58,
            height: 46,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <DayFigure trained={view.trained} height={44} />
        </span>
        <TrainingChips
          split={split}
          trained={view.trained}
          name={view.today ? 'Trained today' : `Trained on ${WEEKDAY[view.day]}`}
          words={
            view.today
              ? { logged: 'Trained today', none: 'Trained today?' }
              : { logged: 'Trained', none: 'Trained?' }
          }
          busy={log.isPending}
          onLog={(next) => {
            log.mutate(view.today ? { split: next } : { split: next, date: view.date })
          }}
          style={{ flex: 1, minWidth: 0 }}
        />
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
 * The shown day's buttons, always in sight (they were behind "More"): End day on the day in
 * progress, which logs it and moves on to the next; and the Fail day switch on any day, which
 * counts it as a fail day (never perfect) or takes that back. The count under them is the last
 * FAIL_WINDOW_DAYS days, the day in progress included.
 */
function DayActions({ view, failDays }: { view: DayShown; failDays: number }) {
  const end = useAction(endDay, { invalidates: [dashboard, recent] })
  // A stray End day is one press to take back (#1435): no confirm before it, Undo after it.
  const undo = useAction(undoEndDay, { invalidates: [dashboard, recent, dayAction] })
  const fail = useAction(failDay, {
    invalidates: [dashboard, recent, failDaysRead, dayAction],
  })
  const { failed } = view
  const error = end.error ?? undo.error ?? fail.error
  const said = undo.data?.result ?? end.data?.result
  return (
    <div style={{ ...card, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
      {view.today && (
        <button
          type="button"
          title="Log today now and move on to tomorrow"
          disabled={end.isPending}
          onClick={() => {
            undo.reset()
            end.mutate({})
          }}
          style={pill()}
        >
          End {view.day}
        </button>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={failed}
        title={
          failed
            ? `Take back the fail day on ${WEEKDAY[view.day]}`
            : `Count ${WEEKDAY[view.day]} as a fail day: it won't be a perfect day`
        }
        disabled={fail.isPending}
        onClick={() => {
          fail.mutate(view.today ? { failed: !failed } : { failed: !failed, date: view.date })
        }}
        style={{
          ...pill(failed ? 'transparent' : undefined, failed ? BAD : 'var(--wb-text)'),
          border: `1px solid ${failed ? BAD : 'var(--wb-control-border)'}`,
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            boxSizing: 'border-box',
            border: `1px solid ${failed ? BAD : FAINT}`,
            background: failed ? BAD : 'transparent',
          }}
        />
        Fail day
      </button>
      <p style={{ ...label, margin: '4px 2px 0', width: '100%' }}>
        {failDaysWords(failDays)} in the last {FAIL_WINDOW_DAYS} days
      </p>
      {view.today && said !== undefined && (
        <p role="status" style={{ ...label, margin: '4px 2px 0', width: '100%' }}>
          {said}
          {undo.data === undefined && (
            <>
              {' '}
              <button
                type="button"
                title="Take back End day: the day before is in progress again, with its ticks"
                disabled={undo.isPending}
                onClick={() => {
                  undo.mutate(
                    {},
                    {
                      onSuccess: () => {
                        end.reset()
                      },
                    },
                  )
                }}
                style={{ ...pill(), marginLeft: 4 }}
              >
                Undo
              </button>
            </>
          )}
        </p>
      )}
      {error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '4px 2px 0', width: '100%' }}>
          {error.message}
        </p>
      )}
    </div>
  )
}

/** The plan as a file, on the Plan tab: a coach's PDF read into a new plan, and Clear this week. */
function PlanFile() {
  const clear = useAction(clearWeek, { invalidates: [dashboard, recent] })
  const [armed, setArmed] = useState(false)
  return (
    <div style={{ ...card, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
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
      {clear.error !== null && (
        <p role="alert" style={{ ...label, color: WARN, margin: '4px 2px 0', width: '100%' }}>
          {clear.error.message}
        </p>
      )}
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
              style={primaryPill()}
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
      title={`Open ${manifest.name}`}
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
