// Weight's widget in the glass family at the column's width (#359, docs/design/v1-screens.md):
// six stats in three rows of two (the latest weight, the 7-day average, the goal with its own
// Set control, and the three changes) over a 30-day sparkline, then the weigh-in box. The daily
// chart with its range buttons, the weekly averages, the logging heatmap and the streak are
// folded under "More", closed by default. In the grown console (ADR-0069, #1303) the stats stand
// in two rows of three over the daily chart at the pane's width and taller, and what More holds
// lies open under the weigh-in box: the weigh-ins of the chart's range as a table (date, weight,
// change) beside the weekly averages and the logging heatmap. The Weigh-in and goal tile
// (`cards`, at the end) is the slot card: today's weight, the 7-day average, the goal and how
// far the average is from it.
import type { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  addDays,
  BarChart,
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  Heatmap,
  Legend,
  Num,
  RangePicker,
  shortDate,
  Sparkline,
  StaleBadge,
  Stat,
  TimeSeries,
  useSlotCard,
  useWidgetPage,
  weekdayIndex,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import {
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type SyntheticEvent,
} from 'react'
import type { z } from 'zod'
import { dashboard, log, setGoal, updated, type Dashboard } from '../contract.ts'
import { daysAgo, TREND_DAYS, WEIGHT_GOAL_VIEW, weightTrend } from '../glance.ts'

type Data = z.output<typeof Dashboard>
type Delta = Data['change7']

const RANGES = ['30d', '90d', '1y', 'All'] as const
type Range = (typeof RANGES)[number]
const RANGE_DAYS: Record<Exclude<Range, 'All'>, number> = { '30d': 30, '90d': 90, '1y': 365 }
/** v0.1's limits, in lbs; kg owners get the same limits in kg. */
const LIMITS = { lb: [50, 700], kg: [22.7, 317.5] } as const

/** The column's width, as most glass widgets use. */
const WIDTH = 340
/** A full-width card's inside: the glass card's 14 px padding and 1 px border on each side. */
const INNER_W = WIDTH - 30
/** The high and low values' column, left of the sparkline, and the gap after it. */
const AXIS_W = 36
const AXIS_GAP = 4
/** The charts' widths in the column, until their boxes are measured (`ChartBox`). */
const SPARK_W = WIDTH - AXIS_W - AXIS_GAP
/** The sparkline's height with no room to spare, and the most it grows to fill the pane (#1434). */
const SPARK_H = 56
const SPARK_MAX_H = 320

const f1 = (v: number) => v.toFixed(1)
/** A change with its sign: "+1.7", "−0.8", "0.0" when flat. */
const signed = (d: number) => `${d > 0.05 ? '+' : d < -0.05 ? '−' : ''}${f1(Math.abs(d))}`
/**
 * The six stats: three rows of two in the column and the pane, two rows of three grown. Each
 * tile sits in its own cell, so the cards' stacking margin never applies.
 */
const tiles = (columns: 2 | 3): CSSProperties => ({
  display: 'grid',
  gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))`,
  gap: 8,
  margin: '8px 0',
})
/** The grown console's lower row: the history table beside the weekly and heatmap cards. */
const lower: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
  gap: 10,
  alignItems: 'start',
  marginTop: 10,
}
/** A weight's field: the weigh-in box's and the goal's. */
const field: CSSProperties = {
  width: 72,
  padding: '3px 6px',
  background: 'var(--wb-control-bg)',
  color: 'var(--wb-text-secondary)',
  border: '1px solid var(--wb-card-border)',
  borderRadius: 'var(--wb-control-radius)',
  fontFamily: 'var(--wb-font-number)',
  fontSize: 15,
}
/** The first day a range shows. */
const rangeFrom = (data: Data, range: Range) =>
  range === 'All'
    ? (data.series[0]?.date ?? data.today)
    : addDays(data.today, -RANGE_DAYS[range] + 1)
/** A range in words, as the charts' names say it. */
const rangeWords = (range: Range) => (range === 'All' ? 'the whole log' : range)
const tone = (t: Tone): CSSProperties => ({ color: `var(--wb-tone-${t}-to)` })
const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11 }
const unitWord = (unit: Data['unit']) => (unit === 'lb' ? 'lbs' : 'kg')
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
/** "Thu 11/19", as `dayLabel` writes it, with its date in the number face (#751). */
function DayLabel({ day }: { day: string }) {
  return (
    <>
      {WEEKDAYS[weekdayIndex(day)]} <Num>{shortDate(day)}</Num>
    </>
  )
}

export default function Widget() {
  // Read again at the owner's midnight too: "today" turns with no weigh-in to say so.
  const query = useQuery(dashboard, {}, { refreshOn: [updated], refreshOnDayTurn: true })
  const offline = useConnection() === 'offline'
  const { page } = useWidgetPage()
  const data = query.data
  return (
    <WidgetFrame
      family="glass"
      title="Weight"
      width={WIDTH}
      page={page ? 'wide' : undefined}
      compact={compactLine(data, query.error !== null, offline)}
      subtitle={data === undefined ? 'Loading…' : <TodayLine data={data} />}
      actions={
        <StaleBadge
          updatedAt={
            data?.updatedAt === undefined || data.updatedAt === null
              ? null
              : new Date(data.updatedAt)
          }
          staleAfterMs={30 * 60_000}
          offline={offline}
        />
      }
    >
      {query.error !== null && <p role="alert">{query.error.message}</p>}
      {data !== undefined && <Body data={data} />}
    </WidgetFrame>
  )
}

/**
 * The compact line (#295, docs/design/v1-screens.md): today's weight, and the 7-day change or a
 * nudge to weigh in, coloured as the change tile is.
 */
export function compactLine(
  data: Data | undefined,
  failed: boolean,
  offline: boolean,
): CompactLine {
  if (offline) {
    return { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
  }
  if (data === undefined) {
    return failed
      ? { value: '--', state: COMPACT_STATE_TEXT.failing, tone: COMPACT_STATE_TONE.failing }
      : { value: '--' }
  }
  if (data.current === null) {
    return { value: '--', state: COMPACT_STATE_TEXT.empty, tone: COMPACT_STATE_TONE.empty }
  }
  const entry = data.todayEntry
  if (entry === null) {
    // Not weighed yet today: the last weight and how old it is, in no tone (#1434).
    return {
      value: `${f1(data.current.weight)} ${data.unit}`,
      state: `last weighed ${daysAgo(data.current.date, data.today)}`,
      tone: 'neutral',
    }
  }
  const value = `${f1(entry.weight)} ${data.unit}`
  const change = data.change7
  if (change === null) return { value, state: 'Need 7+ days for a change', tone: 'neutral' }
  return {
    value,
    state: `${signed(change.delta)} ${data.unit} in 7 days`,
    tone: changeTone(change.delta, data.goal),
  }
}

/**
 * A change's tone (#1434): good when it moves toward the goal, from whichever side the goal was
 * set; neutral with no goal, away from it or flat. A direction alone is never a warning.
 */
function changeTone(delta: number, goal: Data['goal']): Tone {
  const way = goal?.toward
  if (way === undefined || way === null) return 'neutral'
  if (way === 'down') return delta < -0.05 ? 'good' : 'neutral'
  return delta > 0.05 ? 'good' : 'neutral'
}

/**
 * The status line: when today's weigh-in was logged, or when the last one was; on a home with no
 * weigh-ins yet, the one next step (#832). A missed day is no warning (#1434).
 */
function TodayLine({ data }: { data: Data }) {
  // The time on the owner's clock, as "today" is the owner's day, not this screen's.
  const timeZone = useOwner()?.timeZone
  const entry = data.todayEntry
  if (data.current === null) return <span>Log your first weigh-in below</span>
  if (entry === null) {
    return <span>Last weighed {daysAgo(data.current.date, data.today)}</span>
  }
  if (entry.loggedAt === null) return <span>Weighed today</span>
  const at = new Date(entry.loggedAt).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone === undefined ? {} : { timeZone }),
  })
  return <span>Weighed today at {at}</span>
}

/**
 * The resting body: up to six stats (Tiles), two to a row, the 30-day sparkline, the weigh-in box
 * and More. Grown, the stats three to a row, the daily chart, the weigh-in box and More laid open.
 * One tree in both places, so a weight being typed survives growing the console and shrinking it.
 */
function Body({ data }: { data: Data }) {
  const { page } = useWidgetPage()
  // The grown chart's range, which its history table follows: the pane line's 30 days to start.
  const [range, setRange] = useState<Range>('30d')
  return (
    <>
      <Tiles data={data} columns={page ? 3 : 2} />
      {page ? (
        <DailyCard data={data} range={range} onRange={setRange} height={220} />
      ) : (
        <Trend data={data} />
      )}
      <LogBox data={data} />
      {page ? (
        <div style={lower}>
          <HistoryTable data={data} range={range} />
          <div>
            <WeeklyCard data={data} />
            <ConsistencyCard data={data} />
          </div>
        </div>
      ) : (
        <More data={data} />
      )}
    </>
  )
}

/**
 * Up to six stats: the latest weight, the 7-day average and the goal, then the changes over 7
 * days, 30 days and since the start. A stat with no value yet is left out (#1434); the goal's
 * tile always stays, as it holds Set.
 */
function Tiles({ data, columns }: { data: Data; columns: 2 | 3 }) {
  const unit = unitWord(data.unit)
  return (
    <div data-weight-tiles={columns} style={tiles(columns)}>
      {data.current !== null && (
        <div>
          <Card title="Current">
            <Stat
              value={f1(data.current.weight)}
              unit={unit}
              sub={
                data.current.date === data.today ? (
                  'as of today'
                ) : (
                  <>
                    last weighed{' '}
                    {data.current.date < addDays(data.today, -6) ? (
                      daysAgo(data.current.date, data.today)
                    ) : (
                      <DayLabel day={data.current.date} />
                    )}
                  </>
                )
              }
            />
          </Card>
        </div>
      )}
      {data.avg7 !== null && (
        <div>
          <Card title="7-day average">
            <Stat
              value={f1(data.avg7.weight)}
              unit={unit}
              sub={
                <>
                  of <Num>{data.avg7.n}</Num> {data.avg7.n === 1 ? 'weigh-in' : 'weigh-ins'}
                </>
              }
            />
          </Card>
        </div>
      )}
      <GoalTile data={data} />
      <DeltaTile title="Change 7d" delta={data.change7} unit={unit} goal={data.goal} />
      <DeltaTile title="Change 30d" delta={data.change30} unit={unit} goal={data.goal} />
      <DeltaTile title="Since start" delta={data.sinceStart} unit={unit} goal={data.goal} />
    </div>
  )
}

/** A small quiet control in a card's title row or beside its field: text, no box. */
const quiet: CSSProperties = {
  all: 'unset',
  boxSizing: 'border-box',
  cursor: 'pointer',
  padding: '1px 4px',
  borderRadius: 4,
  color: 'var(--wb-text-secondary)',
  fontSize: 11,
  fontWeight: 600,
}

/** How far from the goal, in words: "4.6 lbs to go", "Reached", or what is still missing. */
function GoalSub({ data }: { data: Data }) {
  const goal = data.goal
  if (goal === null) return <>no goal yet</>
  if (goal.toGo === null) return <>no weigh-in yet</>
  if (goal.reached) return <span style={tone('good')}>Reached</span>
  return (
    <>
      <Num>{f1(goal.toGo)}</Num> {unitWord(data.unit)} to go
    </>
  )
}

/**
 * The goal: the goal weight and how far the 7-day average is from it, with Set (or Change) in
 * the title row. That opens a field in the tile: Save keeps the typed weight, Clear takes the
 * goal away, Cancel puts the tile back.
 */
function GoalTile({ data }: { data: Data }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const save = useAction(setGoal, { invalidates: [dashboard] })
  const unit = unitWord(data.unit)
  const [lo, hi] = LIMITS[data.unit]
  const goal = data.goal
  const close = () => {
    setEditing(false)
    setText('')
    setNote(null)
  }
  const send = (weight: number | null) => {
    save.mutate(
      { weight },
      {
        onSuccess: close,
        onError: (err: CoreError) => {
          setNote(err.message || "Couldn't save - please try again.")
        },
      },
    )
  }
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    const v = Number(text.trim().replace(',', '.'))
    if (text.trim() === '' || !Number.isFinite(v) || v < lo || v > hi) {
      setNote(`Between ${String(lo)} and ${String(hi)} ${unit}.`)
      return
    }
    send(Math.round(v * 10) / 10)
  }
  return (
    <div>
      <Card
        title="Goal"
        aside={
          editing ? undefined : (
            <button
              type="button"
              style={quiet}
              onClick={() => {
                setEditing(true)
              }}
            >
              {goal === null ? 'Set' : 'Change'}
            </button>
          )
        }
      >
        {editing ? (
          <form
            onSubmit={submit}
            style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}
          >
            <input
              aria-label={`Goal weight in ${unit}`}
              inputMode="decimal"
              maxLength={6}
              autoFocus
              placeholder={goal === null ? undefined : f1(goal.weight)}
              value={text}
              style={field}
              onChange={(e) => {
                setText(e.currentTarget.value)
                setNote(null)
              }}
            />
            <Button type="submit" variant="primary" disabled={save.isPending}>
              Save
            </Button>
            <span style={{ display: 'inline-flex', gap: 2 }}>
              {goal !== null && (
                <button
                  type="button"
                  style={quiet}
                  disabled={save.isPending}
                  onClick={() => {
                    send(null)
                  }}
                >
                  Clear
                </button>
              )}
              <button type="button" style={quiet} onClick={close}>
                Cancel
              </button>
            </span>
            {note !== null && (
              <span role="status" style={{ ...tone('warn'), fontSize: 11 }}>
                {note}
              </span>
            )}
          </form>
        ) : (
          <Stat
            value={goal === null ? '--' : f1(goal.weight)}
            {...(goal === null ? {} : { unit })}
            sub={<GoalSub data={data} />}
          />
        )}
      </Card>
    </div>
  )
}

/** The last 30 days as one sparkline: the high and low at its left, the first and last days under it. */
function Trend({ data }: { data: Data }) {
  // The points the scene's trend view shows too (#388).
  const from = addDays(data.today, -(TREND_DAYS - 1))
  const shown = weightTrend(data).points
  const values = shown.map((p) => p.value)
  const lo = values.length === 0 ? null : Math.min(...values)
  const hi = values.length === 0 ? null : Math.max(...values)
  const firstDay = shown[0]?.at ?? from
  const lastDay = shown.at(-1)?.at ?? data.today
  const start = values[0]
  const end = values.at(-1)
  const [grow, height] = useFreeHeight(SPARK_H, SPARK_MAX_H)
  return (
    <figure style={{ margin: '8px 0' }}>
      <div style={{ display: 'flex', gap: AXIS_GAP, alignItems: 'stretch' }}>
        <div
          style={{
            ...muted,
            width: AXIS_W,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            textAlign: 'right',
            fontFamily: 'var(--wb-font-number)',
          }}
        >
          <span>{hi === null ? '' : f1(hi)}</span>
          <span>{lo === null ? '' : f1(lo)}</span>
        </div>
        <ChartBox fallback={SPARK_W} style={{ flex: 1 }}>
          {(width) => (
            <div ref={grow} style={{ display: 'flex' }}>
              <Sparkline
                values={values}
                label={
                  values.length < 2 || start === undefined || end === undefined
                    ? 'Weight, last 30 days: not enough weigh-ins for a line yet'
                    : `Weight, last 30 days, from ${f1(start)} to ${f1(end)} ${unitWord(data.unit)}`
                }
                area
                width={width}
                height={height}
              />
            </div>
          )}
        </ChartBox>
      </div>
      <figcaption
        style={{
          ...muted,
          marginLeft: AXIS_W + AXIS_GAP,
          display: 'flex',
          justifyContent: 'space-between',
        }}
      >
        <Num>{shortDate(firstDay)}</Num>
        <Num>{shortDate(lastDay)}</Num>
      </figcaption>
    </figure>
  )
}

/** The nearest box that scrolls `el`: the console's pane, or the widget page's own box. */
function paneOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p !== null; p = p.parentElement) {
    if (/^(?:auto|scroll)$/.test(getComputedStyle(p).overflowY)) return p
  }
  return null
}

/**
 * The sparkline's height (#1434): `min`, and as much more as the pane has free under what it
 * holds, up to `max`, so the chart takes the pane's free height rather than leaving half of it
 * empty. Measured from the chart's own drawn height, so it settles in one step and gives the room
 * back when More opens. Without layout (a test) or a pane that scrolls, it stays at `min`.
 */
function useFreeHeight(min: number, max: number): [(el: HTMLDivElement | null) => void, number] {
  const [height, setHeight] = useState(min)
  const observer = useRef<ResizeObserver | null>(null)
  const watch = useCallback(
    (el: HTMLDivElement | null) => {
      observer.current?.disconnect()
      observer.current = null
      if (el === null || typeof ResizeObserver === 'undefined') return
      const pane = paneOf(el)
      if (pane === null) return
      const fit = () => {
        const box = pane.getBoundingClientRect()
        const held = [...pane.children].reduce(
          (bottom, child) => Math.max(bottom, child.getBoundingClientRect().bottom),
          box.top,
        )
        if (held <= box.top) return
        const pad = parseFloat(getComputedStyle(pane).paddingBottom) || 0
        const free = box.top + pane.clientTop + pane.clientHeight - pad - held
        const drawn = el.getBoundingClientRect().height
        setHeight(Math.min(max, Math.max(min, Math.floor(drawn + free))))
      }
      const o = new ResizeObserver(fit)
      o.observe(pane)
      for (const child of pane.children) o.observe(child)
      observer.current = o
    },
    [min, max],
  )
  return [watch, height]
}

/**
 * A chart's box (#750): the chart draws at the width the box is laid out at, so it fills the
 * widget's column, a kept window and the console's pane alike, at its own height and type size.
 * `contain: inline-size` keeps the chart drawn in it from widening the box, or the body's
 * narrowest width that the pane reports to the shell. `fallback` until it is measured (a closed
 * "More", or a test without layout).
 */
function ChartBox({
  fallback,
  style,
  children,
}: {
  fallback: number
  style?: CSSProperties
  children: (width: number) => ReactNode
}) {
  const [width, setWidth] = useState(fallback)
  const observer = useRef<ResizeObserver | null>(null)
  // One function for the box's life, so the observer isn't made again on every render.
  const watch = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (el === null || typeof ResizeObserver === 'undefined') return
    const fit = (w: number) => {
      if (w > 0) setWidth(Math.floor(w))
    }
    // Measured once before the first paint (unrounded, as the observer's), then on every change.
    fit(el.getBoundingClientRect().width)
    const o = new ResizeObserver(([entry]) => {
      fit(entry?.contentRect.width ?? 0)
    })
    o.observe(el)
    observer.current = o
  }, [])
  return (
    <div ref={watch} style={{ ...style, minWidth: 0, contain: 'inline-size' }}>
      {children(width)}
    </div>
  )
}

/**
 * Everything the old panel showed that the resting body doesn't, under one closed line: the daily
 * chart with its range picker, the twelve weekly averages, the heatmap and the streak.
 */
function More({ data }: { data: Data }) {
  const [range, setRange] = useState<Range>('90d')
  return (
    <details style={{ marginTop: 8 }}>
      <summary style={{ ...muted, cursor: 'pointer', fontWeight: 700 }}>More</summary>
      <div style={{ marginTop: 6 }}>
        <DailyCard data={data} range={range} onRange={setRange} height={120} />
        <WeeklyCard data={data} />
        <ConsistencyCard data={data} />
      </div>
    </details>
  )
}

/** The daily weight with its 7-day average over a range, and the range's buttons. */
function DailyCard({
  data,
  range,
  onRange,
  height,
}: {
  data: Data
  range: Range
  onRange: (r: Range) => void
  height: number
}) {
  const from = rangeFrom(data, range)
  const shown = data.series.filter((p) => p.date >= from && p.date <= data.today)
  return (
    <Card
      title="Daily weight"
      aside={<RangePicker options={RANGES} value={range} onChange={onRange} label="Range" />}
    >
      <Legend items={['daily', '7d avg']} />
      <ChartBox fallback={INNER_W}>
        {(width) => (
          <TimeSeries
            points={shown.map((p) => ({ day: p.date, value: p.weight }))}
            average={shown.map((p) => ({ day: p.date, value: p.avg7 }))}
            from={from}
            to={data.today}
            label={`Daily weight over ${rangeWords(range)}`}
            emptyText={
              data.series.length > 0
                ? `No weigh-ins in the last ${range}.`
                : 'No weigh-ins yet. Log your first one above and your trend starts here.'
            }
            singleText="One weigh-in so far - the trend line appears after a few more days."
            width={width}
            height={height}
          />
        )}
      </ChartBox>
    </Card>
  )
}

/** The twelve weekly averages as bars. */
function WeeklyCard({ data }: { data: Data }) {
  const unit = unitWord(data.unit)
  const lastWeek = data.weeks.filter((w) => w.avg !== null).at(-1)
  return (
    <Card title="Weekly average, 12 weeks">
      <ChartBox fallback={INNER_W}>
        {(width) => (
          <BarChart
            bars={data.weeks.map((w) => ({
              label: shortDate(w.start),
              value: w.avg,
              ...(w.avg === null
                ? {}
                : {
                    title: `Week of ${shortDate(w.start)}: ${f1(w.avg)} ${unit} (${String(w.n)} days)`,
                  }),
            }))}
            label="Weekly averages over 12 weeks"
            emptyText="Weekly averages appear once you start logging."
            {...(lastWeek?.avg == null ? {} : { valueText: f1(lastWeek.avg) })}
            width={width}
            height={104}
          />
        )}
      </ChartBox>
    </Card>
  )
}

/** The 12-week logging heatmap and the day streak. */
function ConsistencyCard({ data }: { data: Data }) {
  return (
    <Card title="Logging consistency">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-start' }}>
        <Heatmap
          end={data.today}
          marked={new Set(data.series.map((p) => p.date))}
          label={`Logged ${String(data.logged.days)} of ${String(data.logged.of)} days over 12 weeks`}
        />
        <Stat
          value={String(data.streak)}
          tone={data.streak > 0 ? 'good' : 'neutral'}
          sub={
            <>
              day streak
              <br />
              {/* Whole words, as the charts' names say them (#910). */}
              <Num>{data.logged.days}</Num> of <Num>{data.logged.of}</Num> days logged in{' '}
              <Num>12</Num> weeks
            </>
          }
        />
      </div>
    </Card>
  )
}

const cell: CSSProperties = { padding: '5px 6px', whiteSpace: 'nowrap' }
const headCell: CSSProperties = { ...cell, ...muted, fontWeight: 600 }
const right: CSSProperties = { textAlign: 'right' }

/**
 * The weigh-ins of the chart's range as a table, newest first (#1303): the day, the weight and its
 * change from the weigh-in before it, which may be older than the range. Plain numbers: the
 * tiles above carry the tones. It scrolls in a box of its own past about a dozen rows.
 */
function HistoryTable({ data, range }: { data: Data; range: Range }) {
  const from = rangeFrom(data, range)
  const unit = unitWord(data.unit)
  const rows = data.series
    .map((p, i) => {
      const before = data.series[i - 1]
      return { ...p, change: before === undefined ? null : p.weight - before.weight }
    })
    .filter((p) => p.date >= from && p.date <= data.today)
    .reverse()
  return (
    <Card title="History">
      {rows.length === 0 ? (
        <p style={{ ...muted, margin: 0 }}>
          {/* All is empty only with no weigh-in at all; a range says it as the chart above does. */}
          {range === 'All' ? 'No weigh-ins yet.' : `No weigh-ins in the last ${range}.`}
        </p>
      ) : (
        <div
          style={{
            maxHeight: 320,
            overflowY: 'auto',
            // WebView2 draws a bright white scrollbar on the dark card otherwise.
            scrollbarWidth: 'thin',
            scrollbarColor: 'var(--wb-control-border) transparent',
          }}
        >
          <table
            aria-label={`Weigh-ins over ${rangeWords(range)}`}
            style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}
          >
            <thead>
              <tr>
                <th scope="col" style={{ ...headCell, textAlign: 'left' }}>
                  Date
                </th>
                <th scope="col" style={{ ...headCell, ...right }}>
                  Weight
                </th>
                <th scope="col" style={{ ...headCell, ...right }}>
                  Change
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.date} style={{ borderTop: '1px solid var(--wb-card-border)' }}>
                  <td style={cell}>
                    <DayLabel day={r.date} />
                  </td>
                  <td style={{ ...cell, ...right }}>
                    <Num>{f1(r.weight)}</Num> <span style={muted}>{unit}</span>
                  </td>
                  <td style={{ ...cell, ...right }}>
                    <Num>{r.change === null ? '--' : signed(r.change)}</Num>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/**
 * A change tile, `good` when it moves toward the goal and plain otherwise (#1434). None without a
 * change: a tile with no value is not drawn.
 */
function DeltaTile({
  title,
  delta,
  unit,
  goal,
}: {
  title: string
  delta: Delta
  unit: string
  goal: Data['goal']
}) {
  if (delta === null) return null
  const d = delta.delta
  const toned = changeTone(d, goal)
  const t: Tone | undefined = toned === 'neutral' ? undefined : toned
  return (
    <div>
      <Card title={title}>
        <Stat
          value={signed(d)}
          unit={unit}
          {...(t === undefined ? {} : { tone: t })}
          sub={
            <>
              vs <Num>{f1(delta.from.weight)}</Num> on <Num>{shortDate(delta.from.date)}</Num>
            </>
          }
        />
      </Card>
    </div>
  )
}

/** The weigh-in box: v0.1 asks before replacing today's value. */
function LogBox({ data }: { data: Data }) {
  const [text, setText] = useState('')
  const [pending, setPending] = useState<number | null>(null)
  const [note, setNote] = useState<{ text: string; tone: Tone } | null>(null)
  const save = useAction(log, { invalidates: [dashboard] })
  const unit = unitWord(data.unit)
  const [lo, hi] = LIMITS[data.unit]
  const todayEntry = data.todayEntry
  const asking = pending !== null && todayEntry !== null

  const send = (weight: number) => {
    setPending(null)
    save.mutate(
      { weight },
      {
        onSuccess: (out) => {
          setText('')
          setNote({ text: `Saved ${f1(out.saved.weight)} ${unit}`, tone: 'good' })
        },
        onError: (err: CoreError) => {
          setNote({ text: err.message || "Couldn't save - please try again.", tone: 'warn' })
        },
      },
    )
  }
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    const v = Number(text.trim().replace(',', '.'))
    if (text.trim() === '' || !Number.isFinite(v) || v < lo || v > hi) {
      setPending(null)
      setNote({
        text: `Enter a weight between ${String(lo)} and ${String(hi)} ${unit}.`,
        tone: 'warn',
      })
      return
    }
    const rounded = Math.round(v * 10) / 10
    if (data.todayEntry !== null) {
      setNote(null)
      setPending(rounded)
      return
    }
    send(rounded)
  }
  return (
    <form
      onSubmit={submit}
      style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}
    >
      <input
        aria-label={`Weight in ${unit}`}
        inputMode="decimal"
        maxLength={6}
        // The latest weight shows the format and where the owner left off (#832).
        placeholder={data.current === null ? undefined : f1(data.current.weight)}
        value={text}
        style={field}
        onChange={(e) => {
          setText(e.currentTarget.value)
          // A new value starts fresh: the last answer no longer applies (#893).
          setNote(null)
        }}
      />
      <span style={{ color: 'var(--wb-text-muted)', fontSize: 11 }}>{unit}</span>
      {/* While the replace question is open, Replace is the one blue button (#893). */}
      <Button
        type="submit"
        {...(asking ? {} : { variant: 'primary' as const })}
        disabled={save.isPending}
      >
        Log
      </Button>
      {asking && (
        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <span style={tone('warn')}>
            Replace today&apos;s {f1(todayEntry.weight)} with {f1(pending)}?
          </span>
          <Button
            variant="primary"
            onClick={() => {
              send(pending)
            }}
          >
            Replace
          </Button>
          <Button
            onClick={() => {
              setPending(null)
              setText('')
            }}
          >
            Cancel
          </Button>
        </span>
      )}
      {note !== null && (
        <span role="status" style={tone(note.tone)}>
          {note.text}
        </span>
      )}
    </form>
  )
}

const cellLabel: CSSProperties = {
  ...muted,
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: '0.07em',
  textTransform: 'uppercase',
  whiteSpace: 'nowrap',
}
const cellValue: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontSize: 16,
  lineHeight: '20px',
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
  color: 'var(--wb-text)',
  whiteSpace: 'nowrap',
}

/** One of the tile's numbers over its small capital label; "--" where there is none. */
function TileCell({
  label,
  value,
  good = false,
}: {
  label: string
  value: number | null
  good?: boolean
}) {
  return (
    <span style={{ display: 'grid', minWidth: 0, justifyItems: 'start' }}>
      <span style={{ ...cellValue, ...(good ? tone('good') : {}) }}>
        {value === null ? '--' : f1(value)}
      </span>
      <span style={cellLabel}>{label}</span>
    </span>
  )
}

/**
 * The Weigh-in and goal tile (the `goal` card view, ADR-0032), drawn in a 288 by 80 slot under
 * the portal's name, four plain numbers in the owner's unit: today's weigh-in ("--" until
 * there is one, which is how the tile says the day has none yet), the 7-day average, the goal
 * weight and how far the average is from it. No colour but the good tone at the goal. A press
 * opens the body under the slot, where the weigh-in box and the goal's Set are. The owner picks
 * it; it fills no slot by default.
 */
export function GoalCard() {
  const q = useQuery(dashboard, {}, { refreshOn: [updated], refreshOnDayTurn: true })
  const offline = useConnection() === 'offline'
  const { expand } = useSlotCard()
  const data = q.data
  const words =
    offline || data === undefined
      ? offline
        ? COMPACT_STATE_TEXT.offline
        : q.error !== null
          ? COMPACT_STATE_TEXT.failing
          : 'Connecting…'
      : null
  const goal = data?.goal ?? null
  return (
    <button
      type="button"
      title="Open Weight"
      data-weight-goal-tile=""
      onClick={() => {
        expand()
      }}
      style={{
        all: 'unset',
        boxSizing: 'border-box',
        cursor: 'pointer',
        display: 'grid',
        // Each number as wide as its own words, spread over the tile's width.
        gridTemplateColumns: 'repeat(4, auto)',
        justifyContent: 'space-between',
        columnGap: 10,
        alignItems: 'center',
        width: '100%',
        minWidth: 0,
        borderRadius: 6,
      }}
    >
      {words !== null || data === undefined ? (
        <span style={{ ...muted, fontSize: 12, gridColumn: '1 / -1' }}>{words}</span>
      ) : (
        <>
          <TileCell label="Today" value={data.todayEntry?.weight ?? null} />
          <TileCell label="7-day avg" value={data.avg7?.weight ?? null} />
          <TileCell label="Goal" value={goal?.weight ?? null} />
          <TileCell
            label={goal?.reached === true ? 'At goal' : `${unitWord(data.unit)} to go`}
            value={goal?.toGo ?? null}
            good={goal?.reached === true}
          />
        </>
      )}
    </button>
  )
}

/** The cards this portal draws in a slot window, by glance view id (manifest.ts). */
export const cards = { [WEIGHT_GOAL_VIEW]: GoalCard }
