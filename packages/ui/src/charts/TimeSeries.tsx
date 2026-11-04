import { cx } from '../cx.ts'
import styles from './Charts.module.css'
import { addDays, daysBetween, shortDate } from './days.ts'

export interface ChartPoint {
  /** "YYYY-MM-DD", in the owner's time zone. */
  day: string
  value: number
}

/**
 * v0.1's NiceRange: at least 2 units tall, padded by 12% each side, out to whole numbers. So a
 * flat series sits mid-chart instead of on an edge.
 */
export function niceRange(lo: number, hi: number): [number, number] {
  let [a, b] = [lo, hi]
  if (b - a < 2) {
    const mid = (a + b) / 2
    a = mid - 1
    b = mid + 1
  }
  const pad = (b - a) * 0.12
  return [Math.floor(a - pad), Math.ceil(b + pad)]
}

export interface TimeSeriesProps {
  /** The daily values in the range, oldest first. Drawn in the first series colour. */
  points: readonly ChartPoint[]
  /** A trend over the same days, such as a 7-day average. Drawn thicker, in the second. */
  average?: readonly ChartPoint[]
  /** The first and last day the x axis shows. */
  from: string
  to: string
  /** Read out instead of the drawing, such as "Weight over 90 days, falling". */
  label: string
  /** Shown when there are no points. */
  emptyText: string
  /** Shown beside a lone point. */
  singleText?: string
  /** Each point gets a dot (with its value as a tooltip) up to this many points. */
  dotsUpTo?: number
  /** A point's value for its tooltip. */
  format?: (value: number) => string
  width?: number
  height?: number
  className?: string
}

/** .NET's Math.Round, which v0.1 uses for its date ticks: halves go to the even number. */
const roundEven = (x: number): number => {
  const r = Math.round(x)
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r
}

/** Room for the value labels on the left and the dates below, as v0.1 has it. */
const LABEL_W = 34
const AXIS_H = 14
const TICKS = 4

/** A daily series with a trend line on a value grid, as v0.1's weight panel draws it. */
export function TimeSeries({
  points,
  average = [],
  from,
  to,
  label,
  emptyText,
  singleText,
  dotsUpTo = 45,
  format = (v) => v.toFixed(1),
  width = 500,
  height = 132,
  className,
}: TimeSeriesProps) {
  const pw = width - LABEL_W - 4
  const ph = height - AXIS_H
  const span = Math.max(1, daysBetween(from, to))
  const svg = (children: React.ReactNode) => (
    <svg
      className={cx(styles.chart, className)}
      width={width}
      height={height}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      role="img"
      aria-label={label}
    >
      {children}
    </svg>
  )
  if (points.length === 0) {
    return svg(
      <text className={styles.placeholder} x={width / 2} y={height / 2}>
        {emptyText}
      </text>,
    )
  }

  const values = [...points, ...average].map((p) => p.value)
  const [lo, hi] = niceRange(Math.min(...values), Math.max(...values))
  const x = (day: string) => LABEL_W + pw * (daysBetween(from, day) / span)
  const y = (value: number) => ph * (1 - (value - lo) / (hi - lo))
  const line = (ps: readonly ChartPoint[]) =>
    ps.map((p) => `${x(p.day).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')

  const grid = Array.from({ length: TICKS + 1 }, (_, i) => {
    const gy = Math.round((ph * i) / TICKS) + 0.5
    const value = hi - ((hi - lo) * i) / TICKS
    const day = addDays(from, roundEven((span * i) / TICKS))
    const gx = Math.round(x(day)) + 0.5
    return (
      <g key={i}>
        <line className={styles.grid} x1={LABEL_W} x2={width} y1={gy} y2={gy} />
        <text className={styles.axis} x={0} y={Math.max(6, gy)} dominantBaseline="middle">
          {value.toFixed(0)}
        </text>
        <line className={styles.grid} x1={gx} x2={gx} y1={0} y2={ph} />
        <text
          className={styles.axis}
          x={Math.min(width - 14, Math.max(LABEL_W + 12, gx))}
          y={ph + 10}
          textAnchor="middle"
        >
          {shortDate(day)}
        </text>
      </g>
    )
  })

  const first = points[0]
  if (points.length === 1 && first !== undefined) {
    return svg(
      <>
        {grid}
        <circle className={styles.dot1} cx={x(first.day)} cy={y(first.value)} r={3.5}>
          <title>{`${shortDate(first.day)}: ${format(first.value)}`}</title>
        </circle>
        {singleText !== undefined && (
          <text className={styles.note} x={LABEL_W + 6} y={12}>
            {singleText}
          </text>
        )}
      </>,
    )
  }

  const daily = line(points)
  const lastX = x(points.at(-1)?.day ?? to)
  const area = `${daily} ${lastX.toFixed(1)},${String(ph)} ${x(first?.day ?? from).toFixed(1)},${String(ph)}`
  return svg(
    <>
      {grid}
      <polygon className={styles.area1} points={area} />
      <polyline className={styles.line1} points={daily} />
      {average.length > 1 && <polyline className={styles.line2} points={line(average)} />}
      {points.length <= dotsUpTo &&
        points.map((p) => (
          <circle key={p.day} className={styles.dot1} cx={x(p.day)} cy={y(p.value)} r={2}>
            <title>{`${shortDate(p.day)}: ${format(p.value)}`}</title>
          </circle>
        ))}
    </>,
  )
}
