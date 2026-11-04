import { cx } from '../cx.ts'
import styles from './Charts.module.css'
import { addDays, dayLabel, weekStart } from './days.ts'

export interface HeatmapCell {
  day: string
  /** 0 is the oldest week. */
  week: number
  /** 0 is Monday. */
  weekday: number
}

/** The days the grid shows: `weeks` whole weeks from Monday, ending with `end` (no later days). */
export function heatmapDays(end: string, weeks: number): HeatmapCell[] {
  const start = addDays(weekStart(end), -7 * (weeks - 1))
  const cells: HeatmapCell[] = []
  for (let week = 0; week < weeks; week++) {
    for (let weekday = 0; weekday < 7; weekday++) {
      const day = addDays(start, week * 7 + weekday)
      if (day <= end) cells.push({ day, week, weekday })
    }
  }
  return cells
}

export interface HeatmapProps {
  /** The last day: today, outlined. */
  end: string
  /** Days that count, such as days with a weigh-in. */
  marked: ReadonlySet<string>
  weeks?: number
  /** Read out instead of the drawing. */
  label: string
  /** A marked day's tooltip suffix, such as "logged". */
  markedText?: string
  cell?: number
  gap?: number
  className?: string
}

const ROW_LABELS: readonly [number, string][] = [
  [0, 'M'],
  [2, 'W'],
  [4, 'F'],
]

/** Weeks across, Monday to Sunday down: which days have something, as v0.1's logging panel. */
export function Heatmap({
  end,
  marked,
  weeks = 12,
  label,
  markedText = 'logged',
  cell = 11,
  gap = 2,
  className,
}: HeatmapProps) {
  const x0 = 14
  const step = cell + gap
  const width = x0 + weeks * step
  const height = 7 * step
  return (
    <svg
      className={cx(styles.chart, className)}
      width={width}
      height={height}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      role="img"
      aria-label={label}
    >
      {ROW_LABELS.map(([row, letter]) => (
        <text
          key={row}
          className={styles.axis}
          x={0}
          y={row * step + cell / 2}
          dominantBaseline="middle"
        >
          {letter}
        </text>
      ))}
      {heatmapDays(end, weeks).map((c) => {
        const on = marked.has(c.day)
        return (
          <rect
            key={c.day}
            className={cx(on ? styles.cellOn : styles.cellOff, c.day === end && styles.today)}
            x={x0 + c.week * step}
            y={c.weekday * step}
            width={cell}
            height={cell}
            rx={2}
          >
            <title>{on ? `${dayLabel(c.day)} - ${markedText}` : dayLabel(c.day)}</title>
          </rect>
        )
      })}
    </svg>
  )
}
