import type { ReactNode } from 'react'
import { cx } from '../cx.ts'
import type { Tone } from '../tokens.ts'
import styles from './Chip.module.css'

export interface ChipProps {
  /** A coloured dot before the text; the text carries the meaning, so colour is never alone. */
  tone?: Tone
  /** A small mark before the text, in place of the dot. */
  glyph?: ReactNode
  className?: string
  children: ReactNode
}

/**
 * A small rounded chip for a count ("3 waiting"), a time ("6 days left") or a state ("Draft").
 * Counts and times in it use tabular figures.
 */
export function Chip({ tone, glyph, className, children }: ChipProps) {
  return (
    <span className={cx(styles.chip, className)}>
      {glyph !== undefined ? (
        <span className={styles.glyph} aria-hidden>
          {glyph}
        </span>
      ) : (
        tone !== undefined && (
          <span
            className={styles.dot}
            style={{ background: `var(--wb-tone-${tone})` }}
            aria-hidden
          />
        )
      )}
      <span className={styles.text}>{children}</span>
    </span>
  )
}
