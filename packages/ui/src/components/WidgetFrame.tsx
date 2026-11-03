import type { ReactNode } from 'react'
import { cx } from '../cx.ts'
import type { Family } from '../tokens.ts'
import { LockPin } from './LockPin.tsx'
import styles from './WidgetFrame.module.css'

export interface WidgetFrameProps {
  family: Family
  title: string
  /** A status line under the title, such as "Plan resets in 3 h". */
  subtitle?: ReactNode
  /** The right of the header: a StaleBadge, buttons. */
  actions?: ReactNode
  /** Shows the pin; leave it out for windows that can't move. */
  lock?: { locked: boolean; onToggle: () => void }
  /** Content width in pixels; the frame adds its padding and shadow room. */
  width?: number
  className?: string
  children: ReactNode
}

/**
 * A widget's window: the family's surface, a header with title and status, and the pin. Every
 * component inside picks up the family's tokens from here.
 */
export function WidgetFrame({
  family,
  title,
  subtitle,
  actions,
  lock,
  width,
  className,
  children,
}: WidgetFrameProps) {
  return (
    <div data-wb-family={family} className={cx(styles.frame, className)}>
      <section className={styles.window} aria-label={title}>
        {/* The width is the content's, as in v0.1, so padding never squeezes the layout. */}
        <div style={width === undefined ? undefined : { width }}>
          <header className={styles.header} data-wb-drag-handle="">
            <div className={styles.titles}>
              <h1 className={styles.title}>{title}</h1>
              {subtitle !== undefined && <p className={styles.subtitle}>{subtitle}</p>}
            </div>
            {actions !== undefined && <div className={styles.actions}>{actions}</div>}
          </header>
          {children}
        </div>
      </section>
      {lock !== undefined && (
        <LockPin className={styles.pin} locked={lock.locked} onToggle={lock.onToggle} />
      )}
    </div>
  )
}
