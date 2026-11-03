import type { ReactNode } from 'react'
import { cx } from '../cx.ts'
import type { Tone } from '../tokens.ts'
import styles from './Stat.module.css'

export interface StatProps {
  /** Leave it out when the surrounding card's title already names the number. */
  label?: string
  /** The number, already formatted; "--" when there is none. */
  value: ReactNode
  unit?: string
  /** A line under the value, such as "7-day avg". */
  sub?: ReactNode
  /** Colours the value; plain text when unset. */
  tone?: Tone
  className?: string
}

/** One labelled number: big and mono in panel, bold in glass. */
export function Stat({ label, value, unit, sub, tone, className }: StatProps) {
  return (
    <div className={cx(styles.stat, className)}>
      {label !== undefined && <div className={styles.label}>{label}</div>}
      <div className={styles.line}>
        <span
          className={styles.value}
          style={tone === undefined ? undefined : { color: `var(--wb-tone-${tone}-to)` }}
        >
          {value}
        </span>
        {unit !== undefined && <span className={styles.unit}>{unit}</span>}
      </div>
      {sub !== undefined && <div className={styles.sub}>{sub}</div>}
    </div>
  )
}
