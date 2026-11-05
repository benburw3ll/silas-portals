import { cx } from '../cx.ts'
import type { Tone } from '../tokens.ts'
import styles from './Charts.module.css'

export interface ComboDay {
  /** Under the slot, such as "Mon". */
  label: string
  /** The bar's value on the left axis; null draws no bar. */
  bar: number | null
  /** The bar's colour, such as a recovery zone. */
  tone?: Tone
  /** The line's value on the right axis; null leaves a gap in the line. */
  line: number | null
  /** Its tooltip, such as "Mon 3/9: recovery 67%, strain 12.2". */
  title?: string
}

export interface ComboChartProps {
  /** Oldest first; the last is today, its label drawn brighter. */
  days: readonly ComboDay[]
  /** Read out instead of the drawing. */
  label: string
  /** Shown when no day has a bar or a line value. */
  emptyText: string
  /** The left axis runs from 0 to this, with grid lines at `barTicks`. */
  barMax: number
  barTicks: readonly number[]
  /** The right axis runs from 0 to this, labelled at `lineTicks`. */
  lineMax: number
  lineTicks: readonly number[]
  /** Slots drawn, so a short history keeps the newest day on the right. Default days.length. */
  slots?: number
  width?: number
  height?: number
  className?: string
}

const LEFT_W = 24
const RIGHT_W = 20
const AXIS_H = 22

/**
 * Bars on a left axis with a line on its own right axis, as v0.1's WHOOP widget draws its last 7
 * days: recovery bars coloured by zone, with the value inside, and the strain line over them.
 */
export function ComboChart({
  days,
  label,
  emptyText,
  barMax,
  barTicks,
  lineMax,
  lineTicks,
  slots = days.length,
  width = 282,
  height = 118,
  className,
}: ComboChartProps) {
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
  if (days.every((d) => d.bar === null && d.line === null)) {
    return svg(
      <text className={styles.placeholder} x={width / 2} y={height / 2}>
        {emptyText}
      </text>,
    )
  }
  const pw = width - LEFT_W - RIGHT_W
  const ph = height - AXIS_H
  const n = Math.max(slots, days.length, 1)
  const slot = pw / n
  const offset = n - days.length
  const barW = Math.max(4, slot - 12)
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v))
  const tickY = (y: number) => Math.max(0, Math.min(ph - 10, y - 6)) + 5
  const points = days.flatMap((d, i) => {
    if (d.line === null) return []
    const cx = LEFT_W + slot * (i + offset) + slot / 2
    return [{ x: cx, y: ph * (1 - clamp(d.line, lineMax) / lineMax), title: d.title }]
  })
  return svg(
    <>
      {barTicks.map((t) => {
        const gy = Math.round(ph * (1 - t / barMax)) + 0.5
        return (
          <g key={`b${String(t)}`}>
            <line className={styles.grid} x1={LEFT_W} x2={LEFT_W + pw} y1={gy} y2={gy} />
            <text className={styles.axis} x={0} y={tickY(gy)} dominantBaseline="middle">
              {t}
            </text>
          </g>
        )
      })}
      {lineTicks.map((t) => (
        <text
          key={`l${String(t)}`}
          className={styles.lineAxis}
          x={LEFT_W + pw + 4}
          y={tickY(ph * (1 - t / lineMax))}
          dominantBaseline="middle"
        >
          {t}
        </text>
      ))}
      {days.map((d, i) => {
        const cx = LEFT_W + slot * (i + offset) + slot / 2
        const h = d.bar === null ? 0 : Math.max(2, (ph * clamp(d.bar, barMax)) / barMax)
        return (
          <g key={i}>
            {d.bar !== null && (
              <rect
                className={styles.comboBar}
                x={cx - barW / 2}
                y={ph - h}
                width={barW}
                height={h}
                rx={2}
                style={{ fill: `var(--wb-tone-${d.tone ?? 'info'})` }}
              >
                {d.title !== undefined && <title>{d.title}</title>}
              </rect>
            )}
            {d.bar !== null && h >= 14 && (
              <text className={styles.barLabel} x={cx} y={ph - h + 9} textAnchor="middle">
                {d.bar.toFixed(0)}
              </text>
            )}
            <text
              className={i === days.length - 1 ? styles.axisNow : styles.axis}
              x={cx}
              y={ph + 13}
              textAnchor="middle"
            >
              {d.label}
            </text>
          </g>
        )
      })}
      {points.length > 1 && (
        <polyline
          className={styles.comboLine}
          points={points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
        />
      )}
      {points.map((p, i) => (
        <circle key={i} className={styles.comboDot} cx={p.x} cy={p.y} r={3}>
          {p.title !== undefined && <title>{p.title}</title>}
        </circle>
      ))}
    </>,
  )
}
