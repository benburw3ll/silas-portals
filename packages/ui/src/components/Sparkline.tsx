import { cx } from '../cx.ts'
import type { Tone } from '../tokens.ts'
import styles from './Sparkline.module.css'

export interface SparklineProps {
  values: readonly number[]
  /** Read out instead of the drawing, such as "Weight, last 30 days, falling". */
  label: string
  tone?: Tone
  /** Shade the area under the line. */
  area?: boolean
  width?: number
  height?: number
  className?: string
}

const PAD = 2

/** The line's points in the box, the lowest value at the bottom. */
export function sparkPoints(
  values: readonly number[],
  width: number,
  height: number,
): [number, number][] {
  if (values.length === 0) return []
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const span = hi - lo || 1
  const step = values.length > 1 ? (width - 2 * PAD) / (values.length - 1) : 0
  return values.map((v, i) => [
    PAD + i * step,
    hi === lo ? height / 2 : PAD + (1 - (v - lo) / span) * (height - 2 * PAD),
  ])
}

/** A small trend line with no axes, for a stat's recent history. */
export function Sparkline({
  values,
  label,
  tone = 'info',
  area = true,
  width = 120,
  height = 32,
  className,
}: SparklineProps) {
  const pts = sparkPoints(values, width, height)
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const color = `var(--wb-tone-${tone}-to)`
  const last = pts.at(-1)
  return (
    <svg
      className={cx(styles.spark, className)}
      width={width}
      height={height}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      role="img"
      aria-label={label}
    >
      {pts.length < 2 ? (
        <line className={styles.empty} x1={PAD} x2={width - PAD} y1={height / 2} y2={height / 2} />
      ) : (
        <>
          {area && (
            <polygon
              className={styles.area}
              style={{ fill: color }}
              points={`${line} ${String(width - PAD)},${String(height)} ${String(PAD)},${String(height)}`}
            />
          )}
          <polyline className={styles.line} style={{ stroke: color }} points={line} />
        </>
      )}
      {last !== undefined && pts.length >= 2 && (
        <circle className={styles.dot} style={{ fill: color }} cx={last[0]} cy={last[1]} r={2} />
      )}
    </svg>
  )
}
