import type { ReactNode } from 'react'
import { cx } from '../cx.ts'
import type { Tone } from '../tokens.ts'
import styles from './Dial.module.css'

export interface DialProps {
  label: string
  /** How full the ring is, 0 to 1; null shows an empty ring. */
  fraction: number | null
  /** The text in the middle, such as "82%" or "14.2". */
  display: ReactNode
  /** A line under the label, such as "of 21". */
  sub?: ReactNode
  tone?: Tone
  className?: string
}

const SIZE = 62
const STROKE = 5
const R = (SIZE - STROKE) / 2 - 0.5
const CIRCUMFERENCE = 2 * Math.PI * R

/** A ring gauge, as in v0.1's WHOOP widget: the arc starts at the top and runs clockwise. */
export function Dial({ label, fraction, display, sub, tone = 'info', className }: DialProps) {
  const f = fraction === null ? 0 : Math.min(1, Math.max(0, fraction))
  const color = `var(--wb-tone-${tone}-to)`
  return (
    <div
      className={cx(styles.dial, className)}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(fraction === null ? {} : { 'aria-valuenow': Math.round(f * 100) })}
    >
      <div className={styles.ring}>
        <svg width={SIZE} height={SIZE} viewBox={`0 0 ${String(SIZE)} ${String(SIZE)}`} aria-hidden>
          <circle className={styles.track} cx={SIZE / 2} cy={SIZE / 2} r={R} strokeWidth={STROKE} />
          {f > 0 && (
            <circle
              className={styles.arc}
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={R}
              strokeWidth={STROKE}
              style={{
                stroke: color,
                strokeDasharray: `${String(f * CIRCUMFERENCE)} ${String(CIRCUMFERENCE)}`,
              }}
            />
          )}
        </svg>
        <span className={styles.display} style={{ color: f > 0 ? color : undefined }}>
          {display}
        </span>
      </div>
      <div className={styles.label}>{label}</div>
      {sub !== undefined && <div className={styles.sub}>{sub}</div>}
    </div>
  )
}
