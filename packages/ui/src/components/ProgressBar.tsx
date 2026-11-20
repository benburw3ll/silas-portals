import type { ReactNode } from 'react'
import { cx } from '../cx.ts'
import { levelTone, type Tone } from '../tokens.ts'
import styles from './ProgressBar.module.css'

export interface ProgressBarProps {
  /** 0 to 100; null shows an empty bar ("no data yet"). */
  value: number | null
  /** The bar's name, shown in the label row and read out for the meter. */
  label: string
  /** The label row's text when it needs more than words (its numbers in `Num`, #751); else `label`. */
  caption?: ReactNode
  /** The right of the label row, such as "64% left". */
  valueText?: ReactNode
  /** A line under the bar, such as "Resets Tue 9:00". */
  meta?: ReactNode
  /** Defaults to v0.1's usage colours: good, then a warning below 50, bad below 20. */
  tone?: Tone
  className?: string
}

/** A labelled bar that fills smoothly, with a gradient in glass and a solid fill in panel. */
export function ProgressBar({
  value,
  label,
  caption,
  valueText,
  meta,
  tone,
  className,
}: ProgressBarProps) {
  const pct = value === null ? 0 : Math.min(100, Math.max(0, value))
  const t = tone ?? levelTone(pct)
  return (
    <div className={cx(styles.progress, className)}>
      <div className={styles.row}>
        <span className={styles.label}>{caption ?? label}</span>
        {valueText !== undefined && <span className={styles.value}>{valueText}</span>}
      </div>
      <div
        className={styles.track}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(value === null ? {} : { 'aria-valuenow': Math.round(pct) })}
      >
        <div
          className={styles.fill}
          style={{
            width: `${String(pct)}%`,
            background: `linear-gradient(to right, var(--wb-tone-${t}), var(--wb-tone-${t}-to))`,
          }}
        />
      </div>
      {meta !== undefined && <div className={styles.meta}>{meta}</div>}
    </div>
  )
}
