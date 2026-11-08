// Weight's widget, laid out as v0.1's: today's status and the weigh-in box, four stat tiles, the
// daily chart with its 7-day average and range buttons, then weekly averages and the logging
// heatmap with the streak.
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
  StaleBadge,
  Stat,
  TimeSeries,
  WidgetFrame,
  type CompactLine,
  type Tone,
} from '@silas/ui'
import { useState, type CSSProperties, type SyntheticEvent } from 'react'
import type { z } from 'zod'
import { dashboard, log, updated, type Dashboard } from '../contract.ts'

type Data = z.output<typeof Dashboard>
type Delta = Data['change7']

const RANGES = ['30d', '90d', '1y', 'All'] as const
type Range = (typeof RANGES)[number]
const RANGE_DAYS: Record<Exclude<Range, 'All'>, number> = { '30d': 30, '90d': 90, '1y': 365 }
/** v0.1's limits, in lbs; kg owners get the same limits in kg. */
const LIMITS = { lb: [50, 700], kg: [22.7, 317.5] } as const

const f1 = (v: number) => v.toFixed(1)
const tiles = (n: number): CSSProperties => ({
  display: 'grid',
  gridTemplateColumns: `repeat(${String(n)}, 1fr)`,
  gap: 8,
  margin: '8px 0',
})
const tone = (t: Tone): CSSProperties => ({ color: `var(--wb-tone-${t}-to)` })
const unitWord = (unit: Data['unit']) => (unit === 'lb' ? 'lbs' : 'kg')

export default function Widget() {
  const query = useQuery(dashboard, {}, { refreshOn: [updated] })
  const offline = useConnection() === 'offline'
  const data = query.data
  return (
    <WidgetFrame
      family="panel"
      title="Weight"
      width={560}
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

/** v0.1's status line: today's weigh-in, or a nudge to log one. */
function TodayLine({ data }: { data: Data }) {
  const entry = data.todayEntry
  if (entry === null) return <span style={tone('warn')}>● Log today - no weigh-in yet</span>
  const at =
    entry.loggedAt === null
      ? ''
      : ` at ${new Date(entry.loggedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
  return (
    <span style={tone('good')}>
      ✓ Today: {f1(entry.weight)} {unitWord(data.unit)} logged{at}
    </span>
  )
}

function Body({ data }: { data: Data }) {
  const [range, setRange] = useState<Range>('90d')
  const unit = unitWord(data.unit)
  const first = data.series[0]?.date ?? data.today
  const from = range === 'All' ? first : addDays(data.today, -RANGE_DAYS[range] + 1)
  const shown = data.series.filter((p) => p.date >= from && p.date <= data.today)
  const lastWeek = data.weeks.filter((w) => w.avg !== null).at(-1)
  return (
    <>
      <LogBox data={data} />
      <div style={tiles(4)}>
        <Card title="Current">
          {data.current === null ? (
            <Stat value="--" sub="no data yet" />
          ) : (
            <Stat
              value={f1(data.current.weight)}
              unit={unit}
              tone="info"
              sub={`as of ${dayLabel(data.current.date)}`}
            />
          )}
        </Card>
        <DeltaTile
          title="Change 7d"
          delta={data.change7}
          unit={unit}
          empty={data.current === null ? 'no data yet' : 'need 7+ days'}
        />
        <DeltaTile
          title="Change 30d"
          delta={data.change30}
          unit={unit}
          empty={data.current === null ? 'no data yet' : 'need 30+ days'}
        />
        <DeltaTile
          title="Since start"
          delta={data.sinceStart}
          unit={unit}
          empty={data.current === null ? 'no data yet' : 'need 2+ entries'}
        />
      </div>
      <Card
        title="Daily weight"
        aside={
          <span style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>
            <Legend items={['daily', '7d avg']} />
            <RangePicker options={RANGES} value={range} onChange={setRange} label="Range" />
          </span>
        }
      >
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
          width={538}
          height={136}
        />
      </Card>
      <div style={{ ...tiles(2), marginBottom: 0 }}>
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
            width={250}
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
    </>
  )
}

/** v0.1's change tiles: green when down, orange when up, plain when flat. */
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
      <Card title={title}>
        <Stat value="--" sub={empty} />
      </Card>
    )
  }
  const d = delta.delta
  const sign = d > 0.05 ? '+' : d < -0.05 ? '−' : ''
  const t: Tone | undefined = d < -0.05 ? 'good' : d > 0.05 ? 'warn' : undefined
  return (
    <Card title={title}>
      <Stat
        value={`${sign}${f1(Math.abs(d))}`}
        unit={unit}
        {...(t === undefined ? {} : { tone: t })}
        sub={`vs ${f1(delta.from.weight)} on ${shortDate(delta.from.date)}`}
      />
    </Card>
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
    background: '#0b0c0e',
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
