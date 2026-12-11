// Quit That's Graphs view for one habit, opened from its card (quit-that.series): the trend to the
// goal in one line and the range in words, then 30 or 90 days of uses a day (the amount, when the
// limit counts it) as bars, with the plan's limit as steps and the 7-day average as a line; a
// habit with a unit draws its dose total a day in that unit instead, whatever its limit counts,
// and sums the range by product (#1366). Then the hours of the owner's day uses and waits come at,
// and "Compare habits" (off by default, never saved): every habit's 7-day average, on one scale
// when they share a unit, else each on its own, each named. Inline SVG at 100% width, so the
// 340 px frame sets the width; colours are the design system's tokens, and a colour says a state,
// never a product. The pieces are shared with the portal's page (board.tsx).
import { useCore, useLatest, useQuery } from '@silas/sdk/react'
import { Button, RangePicker, shortDate, Toggle, useWidgetPage } from '@silas/ui'
import { useEffect, useState, type CSSProperties, type ReactNode, type SVGProps } from 'react'
import type { z } from 'zod'
import { dashboard, series, updated, type Series } from '../contract.ts'
import { perDay, shortDay, toThousandth } from '../shared.ts'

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
/** Every number in the number face. */
const numberFace: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}

/** The chart's drawing box; the SVG scales it to the frame's width. */
const W = 300
/** The box in the console's pane, which is about this wide, so its text isn't scaled up. */
const PANE_W = 520
const H = 100
const LEFT = 18
const BOTTOM = 12
const PLOT_H = H - BOTTOM

/** Line colours for compared habits: the four chart series, dashed from the fifth on. */
const seriesColour = (i: number) => `var(--wb-chart-series-${String((i % 4) + 1)})`
const seriesDash = (i: number) => (i < 4 ? undefined : '4 3')

const counted = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`

/** "10,200", "2.1": a tenth at most, thousands grouped (#1366). */
export const grouped = (n: number) => (Math.round(n * 10) / 10).toLocaleString('en-US')

/**
 * A dose in a habit's unit, "10,200", "0.375": to a thousandth as the body, the check-in and the
 * daily line read it (toThousandth), thousands grouped; a tenth would show 0.04 mg as "0 mg".
 */
export const groupedDose = (n: number) =>
  Number(toThousandth(n)).toLocaleString('en-US', { maximumFractionDigits: 3 })

/**
 * A dose's daily average: a tenth, as every average reads ("349.3"), and a thousandth only under
 * 1 (doseAverage's rule), thousands grouped.
 */
export const groupedAverage = (n: number) => (Math.abs(n) < 1 ? groupedDose(n) : grouped(n))

/** A figure with a unit is a dose; without one, a count. */
const figure = (n: number, unit: string | null) => (unit === null ? grouped(n) : groupedDose(n))

/** " mg" after a figure, or nothing with no unit. */
const unitAfter = (unit: string | null) => (unit === null ? '' : ` ${unit}`)

/** "0.3", or two decimals under 0.05 a day. */
const rate = (n: number) => {
  const v = Math.abs(n)
  if (v >= 0.05) return grouped(v)
  return v < 0.005 ? 'less than 0.01' : v.toFixed(2)
}

/**
 * The line under the chart: the trend toward the goal, in plain words. A habit with a `unit` reads
 * the server's trend over its dose (`amountTrend`, #1366) in that unit, whatever its limit counts
 * ("Falling about 6 mg a day; …"); one with none reads `trend`. With no goal (a habit tracked
 * only, #1357, or a dose trend under a limit on uses) the average is falling, rising or flat.
 */
export function trendLine(s: SeriesData, unit: string | null = null): string {
  const dose = unit === null ? null : s.amountTrend
  const trend = dose ?? s.trend
  const today = s.days.at(-1)?.day
  const u = unitAfter(dose === null ? null : unit)
  const track = trend.goal === null
  if (trend.perDay === null) {
    return track
      ? 'No trend yet: it needs 7 days of averages.'
      : 'Not yet falling: a trend needs 7 days of averages.'
  }
  if (!trend.falling) {
    if (!track) return 'Not yet falling.'
    return trend.perDay > 0 ? `Rising about ${rate(trend.perDay)}${u} a day.` : 'Flat.'
  }
  const falling = `Falling about ${rate(trend.perDay)}${u} a day`
  if (trend.goal === null) return `${falling}.`
  const goal = `the goal of ${figure(trend.goal, dose === null ? null : unit)}${u}`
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
/** The unit a habit's graphs draw its days in: its own, whatever its limit counts (#1366). */
export const unitOfHabit = (habit: HabitName): string | null => habit.amountUnit ?? null

/** What a habit's bars count: its dose total with a unit, the amount in amount mode, else uses. */
export const dayWhat = (habit: HabitName) =>
  habit.amountUnit != null
    ? `${habit.amountUnit} a day`
    : habit.limitBy === 'amount'
      ? 'amount a day'
      : 'uses a day'

/** One habit's trend and range in words, its days, its products and its hours, in that order. */
export function HabitGraphs({
  habit,
  data,
  w = W,
}: {
  habit: HabitName
  data: SeriesData
  w?: number
}) {
  return (
    <>
      <p data-testid="graph-trend" style={{ ...muted, color: 'var(--wb-text)' }}>
        {trendLine(data, unitOfHabit(habit))}
      </p>
      <p style={muted}>{summary(data, unitOfHabit(habit))}</p>
      <DayChart habit={habit} data={data} w={w} />
      <ByProduct data={data} unit={unitOfHabit(habit)} />
      <HourPattern name={habit.name} hours={data.hours} w={w} />
    </>
  )
}

export function Graphs({ habit, onClose }: { habit: HabitName; onClose: () => void }) {
  const [range, setRange] = useState<Range>('30 days')
  const [compare, setCompare] = useState(false)
  // Only the console's pane can grow: a widget's own window is the narrow ring.
  const w = useWidgetPage().popOut === undefined ? W : PANE_W
  const days = rangeDays(range)
  const q = useQuery(
    series,
    { habit: habit.id, days },
    { refreshOn: [updated], refreshOnDayTurn: true },
  )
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
        <HabitGraphs habit={habit} data={s} w={w} />
      )}
      <label style={{ ...row, ...muted }}>
        <Toggle checked={compare} onChange={setCompare} label="Compare habits" />
        Compare habits
      </label>
      {compare && <Compare days={days} w={w} />}
    </section>
  )
}

/**
 * The range in plain words: uses, urges waited out and days over the limit; with a unit, the dose
 * total first and its daily mean ("10,200 mg from 109 uses (340 mg a day)"). A habit tracked only
 * has no limit to be over.
 */
export function summary(s: SeriesData, unit: string | null = null): string {
  const shown = s.days.filter((d) => d.had !== null)
  if (shown.length === 0) return 'Nothing logged in this range yet.'
  const had = shown.reduce((n, d) => n + (d.had ?? 0), 0)
  const waited = shown.reduce((n, d) => n + (d.waited ?? 0), 0)
  const over = shown.filter((d) => d.limit !== null && (d.total ?? 0) > d.limit).length
  const tracked = counted(shown.length, 'day')
  const urges = `${counted(waited, 'urge')} waited out`
  const overLimit = s.trend.goal === null ? '' : `, over the limit on ${counted(over, 'day')}`
  if (unit === null) return `${tracked} tracked: ${counted(had, 'use')}, ${urges}${overLimit}.`
  const amount = shown.reduce((n, d) => n + (d.amount ?? 0), 0)
  const mean = `${groupedAverage(amount / shown.length)} ${unit} a day`
  return `${tracked} tracked: ${groupedDose(amount)} ${unit} from ${counted(had, 'use')} (${mean}), ${urges}${overLimit}.`
}

/** A day's bar tone, as the row's 14 bars have it: its total against the limit. */
const toneOf = (d: SeriesDay, today: boolean) =>
  today ? 'info' : d.limit === null ? 'neutral' : (d.total ?? 0) > d.limit ? 'bad' : 'good'

const strip: CSSProperties = {
  display: 'block',
  width: '100%',
  margin: '8px 0',
  padding: 0,
  border: 'none',
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
}
const STRIP_H = 48
/** The fewest days it draws: a new habit's few bars keep their width. */
const STRIP_DAYS = 14

/**
 * The card's chart and its way into the graphs, in one: up to the last 30 days as bars across the
 * card, the whole chart a button, with the rows' own "›". The days before the habit are left out,
 * and nothing is drawn until there are two days to compare.
 */
export function GraphStrip({ habit, onOpen }: { habit: HabitName; onOpen: () => void }) {
  // Its last bar is today's: read again at the owner's midnight too.
  const q = useQuery(
    series,
    { habit: habit.id, days: 30 },
    { refreshOn: [updated], refreshOnDayTurn: true },
  )
  const all = q.data?.days ?? []
  const tracked = all.filter((d) => d.had !== null)
  // A day at or under a limit says something at 0; a habit tracked only says nothing until a use.
  if (tracked.length < 2 || !tracked.some((d) => (d.had ?? 0) > 0 || d.limit !== null)) return null
  const days = all.slice(-Math.max(STRIP_DAYS, tracked.length))
  const unit = unitOfHabit(habit)
  const valueOf = (d: SeriesDay) => (unit === null ? d.total : d.amount) ?? 0
  const top = Math.max(1, ...days.map(valueOf))
  return (
    <button type="button" aria-label={`Graphs for ${habit.name}`} style={strip} onClick={onOpen}>
      <span
        data-testid="graph-strip"
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 2,
          height: STRIP_H,
        }}
      >
        {days.map((d, i) => {
          const tone = d.had === null ? null : toneOf(d, i === days.length - 1)
          return (
            <span
              key={d.day}
              data-bar={tone ?? 'empty'}
              style={{
                flex: 1,
                maxWidth: 12,
                height: Math.max(3, Math.round((valueOf(d) / top) * STRIP_H)),
                borderRadius: 2,
                background: tone === null ? 'var(--wb-track)' : `var(--wb-tone-${tone})`,
              }}
            />
          )
        })}
      </span>
      <span style={{ ...row, ...muted, justifyContent: 'space-between' }}>
        <span>Last {days.length} days</span>
        <span aria-hidden style={{ fontSize: 13 }}>
          ›
        </span>
      </span>
    </button>
  )
}

/** A habit's chart props: `w` is the drawing box's width (300 in the ring, wider on the page). */
interface ChartProps {
  name: string
  w?: number
}

/**
 * A habit's days as bars, the limit as steps and the 7-day average as a line. With a unit the bars
 * and the line are the dose total and its average in that unit, and the limit is drawn only when
 * it counts the amount too.
 */
export function DayChart({
  habit,
  data,
  w = W,
}: {
  habit: HabitName
  data: SeriesData
  w?: number
}) {
  const { days } = data
  const n = days.length
  const unit = unitOfHabit(habit)
  const valueOf = (d: SeriesDay) =>
    unit === null ? d.total : d.had === null ? null : (d.amount ?? 0)
  const avgOf = (d: SeriesDay) => (unit === null ? d.avg7 : d.avg7Amount)
  const limitOf = (d: SeriesDay) => (unit === null || habit.limitBy === 'amount' ? d.limit : null)
  const top = Math.ceil(
    Math.max(1, ...days.map((d) => Math.max(valueOf(d) ?? 0, limitOf(d) ?? 0, avgOf(d) ?? 0))),
  )
  const slot = (w - LEFT) / Math.max(1, n)
  const barW = Math.max(1, slot * 0.7)
  const y = (v: number) => PLOT_H - (v / top) * PLOT_H
  const mid = (i: number) => LEFT + i * slot + slot / 2
  // The limit as steps: flat across each day, up or down at the day's edge, broken where none.
  let limit = ''
  let prev: number | null = null
  days.forEach((d, i) => {
    const at = limitOf(d)
    if (at === null) {
      prev = null
      return
    }
    const x0 = LEFT + i * slot
    limit += `${prev === null ? 'M' : 'L'}${x0.toFixed(1)},${y(at).toFixed(1)}H${(x0 + slot).toFixed(1)}`
    prev = at
  })
  const avg = linePath(days.map(avgOf), mid, y)
  const first = days[0]?.day
  const last = days.at(-1)?.day
  /** A bar's words: "Mon, Mar 2: 340 of 400 mg", "340 mg"; with no unit "3 of 4" as before. */
  const barText = (d: SeriesDay, v: number) => {
    const at = limitOf(d)
    if (unit === null) return `${perDay(v)}${at === null ? '' : ` of ${String(at)}`}`
    return `${groupedDose(v)}${at === null ? '' : ` of ${groupedDose(at)}`} ${unit}`
  }
  return (
    <>
      <Frame
        h={H}
        w={w}
        label={`${habit.name}: ${dayWhat(habit)} over the last ${String(n)} days, with the limit and the 7-day average`}
      >
        <line x1={LEFT} x2={w} y1={PLOT_H} y2={PLOT_H} stroke="var(--wb-chart-grid)" />
        <Label x={0} y={8}>
          {unit === null ? top : `${grouped(top)} ${unit}`}
        </Label>
        <g data-testid="graph-bars">
          {days.map((d, i) => {
            const v = valueOf(d)
            const h = v === null ? 1 : Math.max(1, (v / top) * PLOT_H)
            const tone = v === null ? null : toneOf(d, i === n - 1)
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
                <title>{`${shortDay(d.day)}: ${v === null ? 'not tracked yet' : barText(d, v)}`}</title>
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
      <p data-testid="graph-key" style={{ ...muted, ...row }} aria-hidden>
        <Key colour="var(--wb-tone-good)">{unit === null ? 'uses' : `${unit} a day`}</Key>
        {/* The limit's key only when a limit is drawn. */}
        {limit !== '' && (
          <Key colour="var(--wb-text-muted)" dash="3 2">
            limit
          </Key>
        )}
        <Key colour="var(--wb-text)">7-day average</Key>
      </p>
    </>
  )
}

/** A thin bar for a share, in the text's colour: a product is no state, so it has no tone. */
const SHARE_W = 40

/**
 * The range by product (#1366), largest first as the series gives them, and the uses logged with
 * none last as "Without a product": each with its total, its uses and its share of the range.
 * Shares are of the dose total with a unit, else of the uses. None for a habit without products.
 */
export function ByProduct({ data, unit }: { data: SeriesData; unit: string | null }) {
  if (data.products.length === 0) return null
  const shown = data.days.filter((d) => d.had !== null)
  const uses = shown.reduce((n, d) => n + (d.had ?? 0), 0)
  const amount = shown.reduce((n, d) => n + (d.amount ?? 0), 0)
  const rest = {
    uses: uses - data.products.reduce((n, p) => n + p.uses, 0),
    amount: Math.max(0, amount - data.products.reduce((n, p) => n + p.amount, 0)),
  }
  const rows = [
    ...data.products.map((p) => ({ key: String(p.productId), ...p })),
    ...(rest.uses > 0 ? [{ key: 'none', name: 'Without a product', ...rest }] : []),
  ]
  const shareOf = (r: { uses: number; amount: number }) =>
    unit !== null && amount > 0 ? r.amount / amount : uses > 0 ? r.uses / uses : 0
  const columns =
    unit === null ? 'minmax(0, 1fr) auto auto auto' : 'minmax(0, 1fr) auto auto auto auto'
  return (
    <div data-testid="graph-products">
      <p style={{ ...muted, color: 'var(--wb-text)', fontWeight: 600 }}>By product</p>
      <ul
        aria-label="By product"
        style={{ ...muted, listStyle: 'none', padding: 0, display: 'grid', gap: 2 }}
      >
        {rows.map((r) => {
          const share = Math.round(shareOf(r) * 100)
          const total = unit === null ? null : `${groupedDose(r.amount)} ${unit}`
          const words = [total, counted(r.uses, 'use'), `${String(share)}%`].filter(
            (t) => t !== null,
          )
          return (
            <li
              key={r.key}
              aria-label={`${r.name}: ${words.join(', ')}`}
              style={{
                display: 'grid',
                gridTemplateColumns: columns,
                gap: 6,
                alignItems: 'center',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {r.name}
              </span>
              {total !== null && <span style={{ ...numberFace, textAlign: 'right' }}>{total}</span>}
              <span style={{ ...numberFace, textAlign: 'right' }}>{counted(r.uses, 'use')}</span>
              <span
                style={{ width: SHARE_W, height: 3, background: 'var(--wb-track)' }}
                aria-hidden
              >
                <span
                  style={{
                    display: 'block',
                    width: Math.round((share / 100) * SHARE_W),
                    height: 3,
                    background: 'var(--wb-text)',
                  }}
                />
              </span>
              <span style={{ ...numberFace, textAlign: 'right', minWidth: 28 }}>{share}%</span>
            </li>
          )
        })}
      </ul>
    </div>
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
                    // Series colours, not tones: the day chart's green is a day under the limit.
                    fill={k === 0 ? 'var(--wb-chart-series-1)' : 'var(--wb-chart-series-2)'}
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
        <Key colour="var(--wb-chart-series-1)">uses</Key>
        <Key colour="var(--wb-chart-series-2)">waited out</Key>
      </p>
      <p data-testid="graph-hours-words" style={muted}>
        {words}
      </p>
    </>
  )
}

/** What the last request for every habit's series gave; `key` says which request. */
type Compared = { key: string } & ({ list: SeriesData[] } | { message: string })

const averageText = (avg: number | null, unit: string | null) =>
  avg === null
    ? 'no average yet'
    : `${unit === null ? grouped(avg) : groupedAverage(avg)}${unitAfter(unit)} a day`

/**
 * Every habit's 7-day average over the range, each named with its figure and unit: a habit with a
 * unit draws its dose average (#1366). Habits sharing a unit share one scale; when they don't,
 * each line has its own, its highest average at the top, and the note says so. `w` widens the
 * drawing box for the portal's page (#469), so the chart keeps its height across a wide panel.
 */
export function Compare({ days, w = W }: { days: 30 | 90; w?: number }) {
  const client = useCore()
  const board = useQuery(dashboard, {})
  const habits = new Map((board.data?.habits ?? []).map((r) => [r.habit.id, r.habit]))
  const ids = [...habits.keys()].join(' ')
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
  const list = state.list.map((data) => {
    const habit = habits.get(data.habitId)
    const unit = habit?.amountUnit ?? null
    const avgs = data.days.map((d) => (unit === null ? d.avg7 : d.avg7Amount))
    return { data, name: habit?.name ?? data.habitId, unit, avgs }
  })
  const dates = list[0]?.data.days.map((d) => d.day) ?? []
  // Both ends, as the habit's own chart has them, so the span can be read (#1278).
  const [first, last] = [dates[0], dates.at(-1)]
  const shared = new Set(list.map((h) => h.unit)).size <= 1
  const highest = (avgs: readonly (number | null)[]) => Math.max(0, ...avgs.map((a) => a ?? 0))
  const top = Math.ceil(Math.max(1, ...list.map((h) => highest(h.avgs))))
  const slot = (w - LEFT) / Math.max(1, dates.length)
  const x = (i: number) => LEFT + i * slot + slot / 2
  // Each line's top: the one scale, or its own highest average.
  const topOf = (avgs: readonly (number | null)[]) =>
    shared ? top : highest(avgs) > 0 ? highest(avgs) : 1
  const unit = list[0]?.unit ?? null
  return (
    <div data-testid="graph-compare">
      <p style={muted}>
        {shared
          ? 'Each habit’s 7-day average on one scale.'
          : 'Each habit’s 7-day average, each on its own scale.'}
      </p>
      <Frame h={H} w={w} label={`Every habit's 7-day average over the last ${String(days)} days`}>
        <line x1={LEFT} x2={w} y1={PLOT_H} y2={PLOT_H} stroke="var(--wb-chart-grid)" />
        {/* One scale has one top; on their own scales, each key carries its figure instead. */}
        {shared && (
          <Label x={0} y={8}>
            {unit === null ? top : `${grouped(top)} ${unit}`}
          </Label>
        )}
        {list.map((h, i) => {
          const lineTop = topOf(h.avgs)
          const y = (v: number) => PLOT_H - (v / lineTop) * PLOT_H
          return (
            <path
              key={h.data.habitId}
              data-habit={h.name}
              data-top={lineTop}
              d={linePath(h.avgs, x, y)}
              {...stroke(seriesColour(i), seriesDash(i))}
            />
          )
        })}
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
              {`${h.name}: ${averageText(h.avgs.at(-1) ?? null, h.unit)}`}
            </Key>
          </li>
        ))}
      </ul>
    </div>
  )
}
