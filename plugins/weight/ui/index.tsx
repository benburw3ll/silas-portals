// Weight's widget in the glass family at the column's width (#359, docs/design/v1-screens.md):
// four stats in two rows of two over a 30-day sparkline, then the weigh-in box. The daily chart
// with its range buttons, the weekly averages, the logging heatmap and the streak are folded
// under "More", closed by default.
import type { CoreError } from '@silas/sdk/client'
import { useAction, useConnection, useQuery } from '@silas/sdk/react'
import {
  addDays,
  BarChart,
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  dayLabel,
  Heatmap,
  Legend,
  RangePicker,
  shortDate,
  Sparkline,
  StaleBadge,
  Stat,
  TimeSeries,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import { useCallback, useRef, useState, type CSSProperties, type SyntheticEvent } from 'react'
import type { z } from 'zod'
import { dashboard, log, updated, type Dashboard } from '../contract.ts'
import { TREND_DAYS, weightTrend } from '../glance.ts'

type Data = z.output<typeof Dashboard>
type Delta = Data['change7']

const RANGES = ['30d', '90d', '1y', 'All'] as const
type Range = (typeof RANGES)[number]
const RANGE_DAYS: Record<Exclude<Range, 'All'>, number> = { '30d': 30, '90d': 90, '1y': 365 }
/** v0.1's limits, in lbs; kg owners get the same limits in kg. */
const LIMITS = { lb: [50, 700], kg: [22.7, 317.5] } as const

/** The column's width, as most glass widgets use: the frame's, in the widget window and kept open. */
const WIDTH = 340
/** The narrowest body the charts are drawn for, whatever the box measures. */
const MIN_WIDTH = 200
/** A full-width card's chrome: the glass card's 14 px padding and 1 px border on each side. */
const CARD_SIDES = 30
/** The high and low values' column, left of the sparkline, and the gap after it. */
const AXIS_W = 36
const AXIS_GAP = 4

/**
 * The body's width from its own box (#750): the frame's in the widget window and kept open, the
 * pane's in the console, the column's on the hub page. The charts take it, so the line ends above
 * its last date everywhere. WIDTH until measured, and where nothing measures (tests).
 */
function useBodyWidth(): [number, (el: HTMLDivElement | null) => void] {
  const [width, setWidth] = useState(WIDTH)
  const observer = useRef<ResizeObserver | null>(null)
  // One function for the body's life, so the observer isn't made again on every render.
  const watch = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (el === null || typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(([entry]) => {
      const measured = Math.floor(entry?.contentRect.width ?? 0)
      if (measured > 0) setWidth(Math.max(MIN_WIDTH, measured))
    })
    o.observe(el)
    observer.current = o
  }, [])
  return [width, watch]
}

const f1 = (v: number) => v.toFixed(1)
/** Two rows of two. Each tile sits in its own cell, so the cards' stacking margin never applies. */
const TILES: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 8,
  margin: '8px 0',
}
const tone = (t: Tone): CSSProperties => ({ color: `var(--wb-tone-${t}-to)` })
const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11 }
const unitWord = (unit: Data['unit']) => (unit === 'lb' ? 'lbs' : 'kg')

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const data = query.data
  return (
    <WidgetFrame
      family="glass"
      title="Weight"
      width={WIDTH}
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
function compactLine(data: Data | undefined, failed: boolean, offline: boolean): CompactLine {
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
  if (entry === null) return { value: '--', state: 'No weigh-in today', tone: 'warn' }
  const value = `${f1(entry.weight)} ${data.unit}`
  const change = data.change7
  if (change === null) return { value, state: 'Need 7+ days for a change', tone: 'neutral' }
  const d = change.delta
  const sign = d > 0.05 ? '+' : d < -0.05 ? '−' : ''
  return {
    value,
    state: `${sign}${f1(Math.abs(d))} ${data.unit} in 7 days`,
    tone: d < -0.05 ? 'good' : d > 0.05 ? 'warn' : 'neutral',
  }
}

/** The status line: when today's weigh-in was logged, or a nudge to log one. */
function TodayLine({ data }: { data: Data }) {
  const entry = data.todayEntry
  if (entry === null) return <span style={tone('warn')}>No weigh-in today</span>
  if (entry.loggedAt === null) return <span>Weighed today</span>
  const at = new Date(entry.loggedAt).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  })
  return <span>Weighed today at {at}</span>
}

/** The resting body: four stats in two rows of two, the 30-day sparkline, the weigh-in box. */
function Body({ data }: { data: Data }) {
  const unit = unitWord(data.unit)
  const none = data.current === null
  const [width, watch] = useBodyWidth()
  return (
    <div ref={watch}>
      <div style={TILES}>
        <div>
          <Card title="Current">
            {data.current === null ? (
              <Stat value="--" sub="no data yet" />
            ) : (
              <Stat
                value={f1(data.current.weight)}
                unit={unit}
                sub={`as of ${dayLabel(data.current.date)}`}
              />
            )}
          </Card>
        </div>
        <DeltaTile
          title="Change 7d"
          delta={data.change7}
          unit={unit}
          empty={none ? 'no data yet' : 'need 7+ days'}
        />
        <DeltaTile
          title="Change 30d"
          delta={data.change30}
          unit={unit}
          empty={none ? 'no data yet' : 'need 30+ days'}
        />
        <DeltaTile
          title="Since start"
          delta={data.sinceStart}
          unit={unit}
          empty={none ? 'no data yet' : 'need 2+ entries'}
        />
      </div>
      <Trend data={data} width={width} />
      <LogBox data={data} />
      <More data={data} width={width} />
    </div>
  )
}

/** The last 30 days as one sparkline: the high and low at its left, the first and last days under it. */
function Trend({ data, width }: { data: Data; width: number }) {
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
        <Sparkline
          values={values}
          label={
            values.length < 2 || start === undefined || end === undefined
              ? 'Weight, last 30 days: not enough weigh-ins for a line yet'
              : `Weight, last 30 days, from ${f1(start)} to ${f1(end)} ${unitWord(data.unit)}`
          }
          area
          width={width - AXIS_W - AXIS_GAP}
          height={56}
        />
      </div>
      <figcaption
        style={{
          ...muted,
          marginLeft: AXIS_W + AXIS_GAP,
          display: 'flex',
          justifyContent: 'space-between',
        }}
      >
        <span>{shortDate(firstDay)}</span>
        <span>{shortDate(lastDay)}</span>
      </figcaption>
    </figure>
  )
}

/**
 * Everything the old panel showed that the resting body doesn't, under one closed line: the daily
 * chart with its range picker, the twelve weekly averages, the heatmap and the streak.
 */
function More({ data, width }: { data: Data; width: number }) {
  const [range, setRange] = useState<Range>('90d')
  const unit = unitWord(data.unit)
  const inner = width - CARD_SIDES
  const first = data.series[0]?.date ?? data.today
  const from = range === 'All' ? first : addDays(data.today, -RANGE_DAYS[range] + 1)
  const shown = data.series.filter((p) => p.date >= from && p.date <= data.today)
  const lastWeek = data.weeks.filter((w) => w.avg !== null).at(-1)
  return (
    <details style={{ marginTop: 8 }}>
      <summary style={{ ...muted, cursor: 'pointer', fontWeight: 700 }}>More</summary>
      <div style={{ marginTop: 6 }}>
        <Card
          title="Daily weight"
          aside={<RangePicker options={RANGES} value={range} onChange={setRange} label="Range" />}
        >
          <Legend items={['daily', '7d avg']} />
          <TimeSeries
            points={shown.map((p) => ({ day: p.date, value: p.weight }))}
            average={shown.map((p) => ({ day: p.date, value: p.avg7 }))}
            from={from}
            to={data.today}
            label={`Daily weight over ${range === 'All' ? 'the whole log' : range}`}
            emptyText={
              data.series.length > 0
                ? `No weigh-ins in the last ${range}.`
                : 'No weigh-ins yet. Log your first one above and your trend starts here.'
            }
            singleText="One weigh-in so far - the trend line appears after a few more days."
            width={inner}
            height={120}
          />
        </Card>
        <Card title="Weekly average (12 wks)">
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
            width={inner}
            height={104}
          />
        </Card>
        <Card title="Logging consistency">
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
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
                  {data.logged.days}/{data.logged.of} days
                  <br />
                  logged, 12 wks
                </>
              }
            />
          </div>
        </Card>
      </div>
    </details>
  )
}

/** A change tile: `good` when down, `warn` when up, plain when flat, "--" with the reason when none. */
function DeltaTile({
  title,
  delta,
  unit,
  empty,
}: {
  title: string
  delta: Delta
  unit: string
  empty: string
}) {
  if (delta === null) {
    return (
      <div>
        <Card title={title}>
          <Stat value="--" sub={empty} />
        </Card>
      </div>
    )
  }
  const d = delta.delta
  const sign = d > 0.05 ? '+' : d < -0.05 ? '−' : ''
  const t: Tone | undefined = d < -0.05 ? 'good' : d > 0.05 ? 'warn' : undefined
  return (
    <div>
      <Card title={title}>
        <Stat
          value={`${sign}${f1(Math.abs(d))}`}
          unit={unit}
          {...(t === undefined ? {} : { tone: t })}
          sub={`vs ${f1(delta.from.weight)} on ${shortDate(delta.from.date)}`}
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
  const box: CSSProperties = {
    width: 72,
    padding: '3px 6px',
    background: 'var(--wb-control-bg)',
    color: 'var(--wb-text-secondary)',
    border: '1px solid var(--wb-card-border)',
    borderRadius: 'var(--wb-control-radius)',
    fontFamily: 'var(--wb-font-number)',
    fontSize: 15,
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
        value={text}
        style={box}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
      />
      <span style={{ color: 'var(--wb-text-muted)', fontSize: 11 }}>{unit}</span>
      <Button type="submit" variant="primary" disabled={save.isPending}>
        Log
      </Button>
      {pending !== null && data.todayEntry !== null && (
        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <span style={tone('warn')}>
            Replace today&apos;s {f1(data.todayEntry.weight)} with {f1(pending)}?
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
