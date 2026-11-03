import { cx } from '../cx.ts'
import styles from './LockPin.module.css'

export interface LockPinProps {
  locked: boolean
  onToggle: () => void
  className?: string | undefined
}

const LOCKED_HINT = 'Pinned - click to unlock and move'
const UNLOCKED_HINT = 'Unlocked - drag to move, click to pin here'

/** v0.1's pin: faint and dark while the widget is pinned, gold while it can move. */
export function LockPin({ locked, onToggle, className }: LockPinProps) {
  const hint = locked ? LOCKED_HINT : UNLOCKED_HINT
  return (
    <button
      type="button"
      className={cx(styles.pin, locked ? styles.locked : styles.unlocked, className)}
      aria-pressed={locked}
      aria-label={hint}
      title={hint}
      onClick={onToggle}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
        <rect x="2" y="5.5" width="8" height="5.5" rx="1.2" fill="currentColor" />
        <path
          d={locked ? 'M3.8 5.6V4a2.2 2.2 0 0 1 4.4 0v1.6' : 'M3.8 5.6V4a2.2 2.2 0 0 1 4.3-.6'}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    </button>
  )
}
