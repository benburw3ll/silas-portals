import type { ReactNode } from 'react'
import { cx } from '../cx.ts'
import styles from './Num.module.css'

export interface NumProps {
  /** The number, already formatted, such as "80%", "4" or "11/19". */
  children: ReactNode
  className?: string
}

/**
 * A number inside a body's own text (#751; docs/design/desktop-console.md section 3, decision 3):
 * inline, in the family's number face with tabular figures, so a caption's or a chip's number
 * matches the headline values. Wrap the number, not the sentence around it.
 */
export function Num({ children, className }: NumProps) {
  return <span className={cx(styles.num, className)}>{children}</span>
}
