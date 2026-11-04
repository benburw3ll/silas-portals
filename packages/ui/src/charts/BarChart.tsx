import { cx } from '../cx.ts'
import styles from './Charts.module.css'
import { niceRange } from './TimeSeries.tsx'

export interface Bar {
  /** Under the bar, every few bars (such as the week's first day, "11/3"). */
  label: string
  /** Null leaves a gap: nothing was recorded. */
  value: number | null
  /** Its tooltip, such as "Week of 11/3: 172.4 (5 days)". */
  title?: string
}

export interface BarChartProps {
  /** Oldest first; the last bar is drawn solid, the others lighter, as v0.1 does. */
  bars: readonly Bar[]
  /** Read out instead of the drawing. */
  label: string
  /** Shown when no bar has a value. */
  emptyText: string
  /** The latest value, top right, such as "172.4". */
  valueText?: string
  /** Label every n-th bar. */
  labelEvery?: number
  width?: number
  height?: number
  className?: string
}

const LABEL_W = 28
const AXIS_H = 13
const TICKS = 2

/** Bars from a padded baseline, as v0.1's weekly averages: the shape of change, not zero. */
export function BarChart({
  bars,
  label,
  emptyText,
  valueText,
  labelEvery = 3,
  width = 248,
  height = 104,
  className,
}: BarChartProps) {
  const values = bars.flatMap((b) => (b.value === null ? [] : [b.value]))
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
  if (values.length === 0) {
    return svg(
      <text className={styles.placeholder} x={width / 2} y={height / 2}>
        {emptyText}
      </text>,
    )
  }
  const [lo, hi] = niceRange(Math.min(...values), Math.max(...values))
  const pw = width - LABEL_W
  const ph = height - AXIS_H
  const slot = pw / Math.max(1, bars.length)
  return svg(
    <>
      {Array.from({ length: TICKS + 1 }, (_, i) => {
        const gy = Math.round((ph * i) / TICKS) + 0.5
        return (
          <g key={i}>
            <line className={styles.grid} x1={LABEL_W} x2={width} y1={gy} y2={gy} />
            <text className={styles.axis} x={0} y={Math.max(6, gy)} dominantBaseline="middle">
              {(hi - ((hi - lo) * i) / TICKS).toFixed(0)}
            </text>
          </g>
        )
      })}
      {bars.map((b, i) => {
        const bx = LABEL_W + slot * i + 2
        const h = b.value === null ? 0 : Math.max(2, (ph * (b.value - lo)) / (hi - lo))
        return (
          <g key={i}>
            {b.value !== null && (
              <rect
                className={i === bars.length - 1 ? styles.bar : styles.barPast}
                x={bx}
                y={ph - h}
                width={Math.max(2, slot - 4)}
                height={h}
              >
                {b.title !== undefined && <title>{b.title}</title>}
              </rect>
            )}
            {i % labelEvery === 0 && (
              <text className={styles.axis} x={bx - 2} y={ph + 10}>
                {b.label}
              </text>
            )}
          </g>
        )
      })}
      {valueText !== undefined && (
        <text className={styles.barValue} x={width} y={8} textAnchor="end">
          {valueText}
        </text>
      )}
    </>,
  )
}
