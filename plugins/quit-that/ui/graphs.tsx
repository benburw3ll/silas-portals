// Quit That's Graphs view for one habit, opened from its card (quit-that.series): 30 or 90 days of
// uses a day (the amount, when the limit counts it) as bars, with the plan's limit as steps and
// the 7-day average as a line; the trend to the goal in one line; the hours of the owner's day
// uses and waits come at; and "Compare habits" (off by default, never saved): every habit's 7-day
// average on one scale, each named. Inline SVG at 100% width, so the 340 px frame sets the width;
// colours are the design system's tokens. The pieces are shared with the portal's page (board.tsx).
import { useCore, useLatest, useQuery } from '@silas/sdk/react'
import { Button, RangePicker, shortDate, Toggle } from '@silas/ui'
import { useEffect, useState, type CSSProperties, type ReactNode, type SVGProps } from 'react'
import type { z } from 'zod'
import { dashboard, series, updated, type Series } from '../contract.ts'
import { perDay, shortDay } from '../shared.ts'

type SeriesData = z.output<typeof Series>
type SeriesDay = SeriesData['days'][number]

export const RANGES = ['30 days', '90 days'] as const
export type Range = (typeof RANGES)[number]
export const rangeDays = (r: Range) => (r === '30 days' ? 30 : 90)

export const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11, margin: '4px 0' }
export const row: CSSProperties = {
  display: 'flex',
  gap: 6,
  alignItems: 'center',
  flexWrap: 'wrap',
}
const chart = { width: '100%', role: 'img', style: { display: 'block', height: 'auto' } } as const

/** The chart's drawing box; the SVG scales it to the frame's width. */
const W = 300
const H = 100
const LEFT = 18
const BOTTOM = 12
const PLOT_H = H - BOTTOM

/** Line colours for compared habits: the four chart series, dashed from the fifth on. */
const seriesColour = (i: number) => `var(--wb-chart-series-${String((i % 4) + 1)})`
const seriesDash = (i: number) => (i < 4 ? undefined : '4 3')

const counted = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`

/** "0.3", or two decimals under 0.05 a day. */
const rate = (n: number) => {
  const v = Math.abs(n)
  if (v >= 0.05) return perDay(v)
  return v < 0.005 ? 'less than 0.01' : v.toFixed(2)
}

/** The line under the chart: the trend toward the goal, in plain words. */
export function trendLine(s: SeriesData): string {
  const { trend } = s
  const today = s.days.at(-1)?.day
  if (!trend.falling || trend.perDay === null) {
    return trend.perDay === null
      ? 'Not yet falling: a trend needs 7 days of averages.'
      : 'Not yet falling.'
  }
  const falling = `Falling about ${rate(trend.perDay)} a day`
  // A habit tracked only has no goal to reach (#1357).
  if (trend.goal === null) return `${falling}.`
  const goal = `the goal of ${String(trend.goal)}`
  if (trend.goalOn === null) return `${falling}; ${goal} is over a year away at this rate.`
  if (trend.goalOn === today) return `${falling}; the trend is at ${goal} already.`
  return `${falling}; at this rate it reaches ${goal} around ${shortDay(trend.goalOn)}.`
}

/** "12 AM–1 AM". */
const hourText = (h: number) => {
  const name = (x: number) => `${String(x % 12 === 0 ? 12 : x % 12)} ${x % 24 < 12 ? 'AM' : 'PM'}`
  return `${name(h)}–${name(h + 1)}`
}

/** The busiest hour of a count list, or null when all are 0. */
const peak = (counts: readonly number[]): number | null => {
  const max = Math.max(0, ...counts)
  return max === 0 ? null : counts.indexOf(max)
}

/** The path through the non-empty points, broken where a value is missing. */
type Scale = (n: number) => number
const avgsOf = (s: SeriesData) => s.days.map((d) => d.avg7)

function linePath(values: readonly (number | null)[], x: Scale, y: Scale) {
  let d = ''
  let drawing = false
  values.forEach((v, i) => {
    if (v === null) {
      drawing = false
      return
    }
    d += `${drawing ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`
    drawing = true
  })
  return d
}

/** A chart: its drawing box (`w` wide, 300 by default) scaled to its box's width, read as `label`. */
interface FrameProps {
  h: number
  w?: number
  label: string
  children: ReactNode
}
const Frame = ({ h, w = W, label, children }: FrameProps) => (
  <svg viewBox={`0 0 ${String(w)} ${String(h)}`} aria-label={label} {...chart}>
    {children}
  </svg>
)

/** An axis label. */
const Label = (props: SVGProps<SVGTextElement>) => (
  <text fontSize={8} fill="var(--wb-text-muted)" {...props} />
)

/** A line's look: a colour token, solid or dashed. */
const stroke = (colour: string, dash?: string) =>
  ({ fill: 'none', stroke: colour, strokeWidth: 1.5, strokeDasharray: dash }) as const

export interface HabitName {
  id: string
  name: string
  /** What its limit counts, and the unit: the bars are the amount in amount mode (#443). */
  limitBy?: 'uses' | 'amount'
  amountUnit?: string | null
}
/** What a habit's bars count: the amount in amount mode, else uses. */
export const dayWhat = (habit: HabitName) =>
  habit.limitBy === 'amount' ? `${habit.amountUnit ?? 'amount'} a day` : 'uses a day'

export function Graphs({ habit, onClose }: { habit: HabitName; onClose: () => void }) {
  const [range, setRange] = useState<Range>('30 days')
  const [compare, setCompare] = useState(false)
  const days = rangeDays(range)
  const q = useQuery(series, { habit: habit.id, days }, { refreshOn: [updated] })
  const s = q.data
  return (
    <section aria-label={`Graphs for ${habit.name}`}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <RangePicker options={RANGES} value={range} onChange={setRange} label="Range" />
        <Button onClick={onClose}>Back to the card</Button>
      </div>
      {q.error !== null && <p role="alert">{q.error.message}</p>}
      {s === undefined ? (
        q.error === null && <p style={muted}>Loading…</p>
      ) : (
        <>
          <DayChart name={habit.name} what={dayWhat(habit)} data={s} />
          <p style={muted}>{summary(s)}</p>
          <p data-testid="graph-trend" style={{ ...muted, color: 'var(--wb-text)' }}>
            {trendLine(s)}
          </p>
          <HourPattern name={habit.name} hours={s.hours} />
        </>
      )}
      <label style={{ ...row, ...muted }}>
        <Toggle checked={compare} onChange={setCompare} label="Compare habits" />
        Compare habits
      </label>
      {compare && <Compare days={days} />}
    </section>
  )
}

/** The range in plain words: uses, urges waited out and days over the limit. */
export function summary(s: SeriesData): string {
  const shown = s.days.filter((d) => d.had !== null)
  if (shown.length === 0) return 'Nothing logged in this range yet.'
  const had = shown.reduce((n, d) => n + (d.had ?? 0), 0)
  const waited = shown.reduce((n, d) => n + (d.waited ?? 0), 0)
  const over = shown.filter((d) => d.limit !== null && (d.total ?? 0) > d.limit).length
  const tracked = counted(shown.length, 'day')
  return `${tracked} tracked: ${counted(had, 'use')}, ${counted(waited, 'urge')} waited out, over the limit on ${counted(over, 'day')}.`
}

/** A day's bar tone, as the row's 14 bars have it: its total against the limit. */
const toneOf = (d: SeriesDay, today: boolean) =>
  today ? 'info' : d.limit === null ? 'neutral' : (d.total ?? 0) > d.limit ? 'bad' : 'good'

/** A habit's chart props: `w` is the drawing box's width (300 in the ring, wider on the page). */
interface ChartProps {
  name: string
  w?: number
}

export function DayChart({
  name,
  what,
  data,
  w = W,
}: ChartProps & { what: string; data: SeriesData }) {
  const { days } = data
  const n = days.length
  const top = Math.ceil(
    Math.max(1, ...days.map((d) => Math.max(d.total ?? 0, d.limit ?? 0, d.avg7 ?? 0))),
  )
  const slot = (w - LEFT) / Math.max(1, n)
  const barW = Math.max(1, slot * 0.7)
  const y = (v: number) => PLOT_H - (v / top) * PLOT_H
  const mid = (i: number) => LEFT + i * slot + slot / 2
  // The limit as steps: flat across each day, up or down at the day's edge, broken where none.
  let limit = ''
  let prev: number | null = null
  days.forEach((d, i) => {
    if (d.limit === null) {
      prev = null
      return
    }
    const x0 = LEFT + i * slot
    limit += `${prev === null ? 'M' : 'L'}${x0.toFixed(1)},${y(d.limit).toFixed(1)}H${(x0 + slot).toFixed(1)}`
    prev = d.limit
  })
  const avg = linePath(avgsOf(data), mid, y)
  const first = days[0]?.day
  const last = days.at(-1)?.day
  return (
    <>
      <Frame
        h={H}
        w={w}
        label={`${name}: ${what} over the last ${String(n)} days, with the limit and the 7-day average`}
      >
        <line x1={LEFT} x2={w} y1={PLOT_H} y2={PLOT_H} stroke="var(--wb-chart-grid)" />
        <Label x={0} y={8}>
          {top}
        </Label>
        <g data-testid="graph-bars">
          {days.map((d, i) => {
            const h = d.total === null ? 1 : Math.max(1, (d.total / top) * PLOT_H)
            const tone = d.total === null ? null : toneOf(d, i === n - 1)
            const of = d.limit === null ? '' : ` of ${String(d.limit)}`
            return (
              <rect
                key={d.day}
                data-bar={tone ?? 'empty'}
                x={LEFT + i * slot + (slot - barW) / 2}
                y={PLOT_H - h}
                width={barW}
                height={h}
                fill={tone === null ? 'var(--wb-chart-empty)' : `var(--wb-tone-${tone})`}
              >
                <title>{`${shortDay(d.day)}: ${d.total === null ? 'not tracked yet' : perDay(d.total)}${of}`}</title>
              </rect>
            )
          })}
        </g>
        {limit !== '' && (
          <path data-testid="graph-limit" d={limit} {...stroke('var(--wb-text-muted)', '3 2')} />
        )}
        {avg !== '' && <path data-testid="graph-average" d={avg} {...stroke('var(--wb-text)')} />}
        {first !== undefined && (
          <Label x={LEFT} y={H - 2}>
            {shortDate(first)}
          </Label>
        )}
        {last !== undefined && (
          <Label x={w} y={H - 2} textAnchor="end">
            {shortDate(last)}
          </Label>
        )}
      </Frame>
      <p style={{ ...muted, ...row }} aria-hidden>
        <Key colour="var(--wb-tone-good)">uses</Key>
        <Key colour="var(--wb-text-muted)" dash="3 2">
          limit
        </Key>
        <Key colour="var(--wb-text)">7-day average</Key>
      </p>
    </>
  )
}

/** A legend entry: a short line in the series' colour, then its name. */
interface KeyProps {
  colour: string
  dash?: string | undefined
  children: string
}
const Key = ({ colour, dash, children }: KeyProps) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
    <svg width={12} height={6} aria-hidden>
      <line x1={0} x2={12} y1={3} y2={3} stroke={colour} strokeWidth={2} strokeDasharray={dash} />
    </svg>
    {children}
  </span>
)

const HOURS_H = 40

/** Uses and urges waited out for each hour of the owner's day, side by side. */
export function HourPattern({ name, hours, w = W }: ChartProps & { hours: SeriesData['hours'] }) {
  const slot = (w - LEFT) / 24
  const top = Math.max(1, ...hours.had, ...hours.waited)
  const plot = HOURS_H - 10
  const bar = (v: number) => Math.max(v === 0 ? 0 : 1, (v / top) * plot)
  const usePeak = peak(hours.had)
  const waitPeak = peak(hours.waited)
  const parts = [
    usePeak === null ? null : `uses most often ${hourText(usePeak)}`,
    waitPeak === null ? null : `urges waited out most often ${hourText(waitPeak)}`,
  ].filter((t) => t !== null)
  const said = parts.join('; ')
  const words =
    said === ''
      ? 'No uses or waits in this range yet.'
      : `${said.charAt(0).toUpperCase()}${said.slice(1)}.`
  return (
    <>
      <Frame h={HOURS_H} w={w} label={`${name}: uses and urges waited out by hour of the day`}>
        <g data-testid="graph-hours">
          {hours.had.map((had, h) => {
            const waited = hours.waited[h] ?? 0
            const barW = slot / 2 - 1
            return (
              <g key={h} data-hour={h}>
                <title>{`${hourText(h)}: ${counted(had, 'use')}, ${String(waited)} waited out`}</title>
                {[had, waited].map((v, k) => (
                  <rect
                    key={k}
                    x={LEFT + h * slot + 0.5 + k * barW}
                    y={plot - bar(v)}
                    width={barW}
                    height={bar(v)}
                    fill={k === 0 ? 'var(--wb-tone-info)' : 'var(--wb-tone-good)'}
                  />
                ))}
              </g>
            )
          })}
        </g>
        <line x1={LEFT} x2={w} y1={plot} y2={plot} stroke="var(--wb-chart-grid)" />
        {[0, 6, 12, 18].map((h) => (
          <Label key={h} x={LEFT + h * slot} y={HOURS_H - 1}>
            {h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${String(h)}a` : `${String(h - 12)}p`}
          </Label>
        ))}
      </Frame>
      <p style={{ ...muted, ...row }} aria-hidden>
        <Key colour="var(--wb-tone-info)">uses</Key>
        <Key colour="var(--wb-tone-good)">waited out</Key>
      </p>
      <p data-testid="graph-hours-words" style={muted}>
        {words}
      </p>
    </>
  )
}

/** What the last request for every habit's series gave; `key` says which request. */
type Compared = { key: string } & ({ list: SeriesData[] } | { message: string })

const averageText = (avg: number | null) =>
  avg === null ? 'no average yet' : `${perDay(avg)} a day`

/** Every habit's 7-day average over the range, on one scale, each named. `w` widens the drawing
 *  box for the portal's page (#469), so the chart keeps its height across a wide panel. */
export function Compare({ days, w = W }: { days: 30 | 90; w?: number }) {
  const client = useCore()
  const board = useQuery(dashboard, {})
  const names = new Map((board.data?.habits ?? []).map((r) => [r.habit.id, r.habit.name]))
  const ids = [...names.keys()].join(' ')
  const key = `${ids}|${String(days)}`
  // Fetched again on every change, as the main chart is; the last lines stay up meanwhile.
  const changedAt = useLatest(updated)?.at.getTime() ?? 0
  const [state, setState] = useState<Compared | null>(null)
  useEffect(() => {
    if (ids === '') return
    const abort = new AbortController()
    const settle = (next: Compared) => {
      if (!abort.signal.aborted) setState(next)
    }
    Promise.all(
      ids
        .split(' ')
        .map((id) => client.call(series, { habit: id, days }, { signal: abort.signal })),
    ).then(
      (list) => {
        settle({ key, list })
      },
      (err: unknown) => {
        settle({ key, message: (err as Error).message })
      },
    )
    return () => {
      abort.abort()
    }
  }, [client, ids, days, key, changedAt])
  if (board.error !== null) return <p role="alert">{board.error.message}</p>
  if (state?.key !== key) return <p style={muted}>Loading every habit…</p>
  if ('message' in state) return <p role="alert">{state.message}</p>
  const list = state.list.map((data) => ({ data, name: names.get(data.habitId) ?? data.habitId }))
  const dates = list[0]?.data.days.map((d) => d.day) ?? []
  // Both ends, as the habit's own chart has them, so the span can be read (#1278).
  const [first, last] = [dates[0], dates.at(-1)]
  const top = Math.ceil(Math.max(1, ...list.flatMap((h) => h.data.days.map((d) => d.avg7 ?? 0))))
  const slot = (w - LEFT) / Math.max(1, dates.length)
  const y = (v: number) => PLOT_H - (v / top) * PLOT_H
  const x = (i: number) => LEFT + i * slot + slot / 2
  return (
    <div data-testid="graph-compare">
      <Frame h={H} w={w} label={`Every habit's 7-day average over the last ${String(days)} days`}>
        <line x1={LEFT} x2={w} y1={PLOT_H} y2={PLOT_H} stroke="var(--wb-chart-grid)" />
        <Label x={0} y={8}>
          {top}
        </Label>
        {list.map((h, i) => (
          <path
            key={h.data.habitId}
            data-habit={h.name}
            d={linePath(avgsOf(h.data), x, y)}
            {...stroke(seriesColour(i), seriesDash(i))}
          />
        ))}
        {first !== undefined && (
          <Label x={LEFT} y={H - 2}>
            {shortDate(first)}
          </Label>
        )}
        {last !== undefined && (
          <Label x={w} y={H - 2} textAnchor="end">
            {shortDate(last)}
          </Label>
        )}
      </Frame>
      <ul aria-label="Compared habits" style={{ ...muted, listStyle: 'none', padding: 0, ...row }}>
        {list.map((h, i) => (
          <li key={h.data.habitId}>
            <Key colour={seriesColour(i)} dash={seriesDash(i)}>
              {`${h.name}: ${averageText(h.data.days.at(-1)?.avg7 ?? null)}`}
            </Key>
          </li>
        ))}
      </ul>
    </div>
  )
}
