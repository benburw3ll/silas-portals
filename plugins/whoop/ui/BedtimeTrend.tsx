// The bedtime's trend (the WHOOP body): each night as a faint dot and the 7-night average as a line,
// over up to 12 weeks, on a clock axis with the earlier times at the top, so going to bed earlier
// climbs. One series in one colour, as the sleep dial's. Each day is a full-height hover target that
// says its night and its average.
import { dayLabel, daysBetween, shortDate } from '@silas/ui'
import {
  addDays,
  clockAt,
  clockText,
  MIN_NIGHTS,
  newest,
  pastNoon,
  WEEK,
  weekTo,
  type Night,
} from '../bedtimes.ts'

/** The weeks drawn: as many as there are nights for, from 4 to 12. */
const MIN_WEEKS = 4
const MAX_WEEKS = 12
const LABEL_W = 36
const AXIS_H = 13
/** Room above the top grid line for its label and a dot on it. */
const TOP = 6
const HOUR = 60
/** Hours between grid lines, the first that needs at most MOST_STEPS. */
const STEPS = [1, 2, 3, 4, 6] as const
const MOST_STEPS = 5

interface Drawn {
  from: string
  to: string
  weeks: number
  /** The nights within the weeks drawn. */
  nights: readonly Night[]
  /** Each day's 7-night average, where it has the nights for one, in minutes past noon. */
  averages: readonly { day: string; minutes: number }[]
}

/** What the chart draws of `nights`, or null with too few for a line. */
export function trendOf(nights: readonly Night[]): Drawn | null {
  const to = newest(nights)
  const first = nights[0]?.date
  if (to === null || first === undefined) return null
  const held = Math.ceil((daysBetween(first, to) + 1) / WEEK)
  const weeks = Math.min(MAX_WEEKS, Math.max(MIN_WEEKS, held))
  const from = addDays(to, 1 - weeks * WEEK)
  const averages = Array.from({ length: weeks * WEEK }, (_, i) => addDays(from, i)).flatMap(
    (day) => {
      const { average, nights: n } = weekTo(nights, day)
      return average === null || n < MIN_NIGHTS ? [] : [{ day, minutes: pastNoon(average) }]
    },
  )
  if (averages.length < 2) return null
  return { from, to, weeks, nights: nights.filter((n) => n.date >= from), averages }
}

/** "2 AM" for a whole hour past noon. */
const hourText = (minutes: number): string => clockText(clockAt(minutes)).replace(':00', '')

export function BedtimeTrend({
  trend,
  width,
  height,
}: {
  trend: Drawn
  width: number
  height: number
}) {
  const { from, to, weeks, nights, averages } = trend
  const all = [...nights.map((n) => pastNoon(n.bedtime)), ...averages.map((a) => a.minutes)]
  const [least, most] = [Math.min(...all), Math.max(...all)]
  const bounds = (step: number): [number, number] => {
    const lo = Math.floor(least / step) * step
    return [lo, Math.max(lo + step, Math.ceil(most / step) * step)]
  }
  const step =
    STEPS.map((h) => h * HOUR).find((s) => {
      const [lo, hi] = bounds(s)
      return (hi - lo) / s <= MOST_STEPS
    }) ?? 6 * HOUR
  const [lo, hi] = bounds(step)
  const ph = height - AXIS_H - TOP
  const pw = width - LABEL_W - 4
  const slot = pw / (weeks * WEEK)
  const x = (day: string) => LABEL_W + slot * (daysBetween(from, day) + 0.5)
  const y = (minutes: number) => TOP + (ph * (minutes - lo)) / (hi - lo)
  const hours = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step)
  const byDay = new Map(nights.map((n) => [n.date, n]))
  const first = averages[0]
  const last = averages.at(-1)
  const dates = [from, addDays(from, Math.floor((weeks * WEEK) / 2)), to]
  const words = (minutes: number | undefined) =>
    minutes === undefined ? '--' : clockText(clockAt(minutes))
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      role="img"
      aria-label={`Bedtime over the last ${String(weeks)} weeks: the 7-night average went from ${words(first?.minutes)} to ${words(last?.minutes)}`}
      style={{ display: 'block' }}
    >
      {hours.map((minutes) => (
        <g key={minutes}>
          <line
            x1={LABEL_W}
            x2={width}
            y1={y(minutes)}
            y2={y(minutes)}
            style={{ stroke: 'var(--wb-chart-grid)' }}
          />
          <text x={0} y={y(minutes)} dominantBaseline="middle" style={axis}>
            {hourText(minutes)}
          </text>
        </g>
      ))}
      {dates.map((day, i) => (
        <text
          key={day}
          x={i === 0 ? LABEL_W : i === 1 ? x(day) : width}
          y={height - 2}
          textAnchor={i === 0 ? 'start' : i === 1 ? 'middle' : 'end'}
          style={axis}
        >
          {shortDate(day)}
        </text>
      ))}
      {nights.map((n) => (
        <circle
          key={n.date}
          cx={x(n.date)}
          cy={y(pastNoon(n.bedtime))}
          r={2}
          data-night={n.date}
          style={{ fill: 'var(--wb-text-muted)', fillOpacity: 0.7 }}
        />
      ))}
      <polyline
        points={averages.map((a) => `${x(a.day).toFixed(1)},${y(a.minutes).toFixed(1)}`).join(' ')}
        style={{
          fill: 'none',
          stroke: 'var(--wb-tone-info)',
          strokeWidth: 2,
          strokeLinejoin: 'round',
          strokeLinecap: 'round',
        }}
      />
      {last !== undefined && (
        <circle
          cx={x(last.day)}
          cy={y(last.minutes)}
          r={3.5}
          style={{ fill: 'var(--wb-tone-info)' }}
        />
      )}
      {averages.map((a) => {
        const night = byDay.get(a.day)
        const slept = night === undefined ? 'no night' : `asleep ${clockText(night.bedtime)}`
        return (
          <rect
            key={a.day}
            x={x(a.day) - slot / 2}
            y={0}
            width={slot}
            height={TOP + ph}
            style={{ fill: 'transparent' }}
          >
            <title>{`${dayLabel(a.day)}: ${slept}, 7-night average ${words(a.minutes)}`}</title>
          </rect>
        )
      })}
    </svg>
  )
}

const axis = {
  fill: 'var(--wb-text-muted)',
  fontFamily: 'var(--wb-font-number)',
  fontSize: 9,
} as const
