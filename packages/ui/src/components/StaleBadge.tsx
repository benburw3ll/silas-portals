import { cx } from '../cx.ts'
import styles from './StaleBadge.module.css'

export interface StaleBadgeProps {
  /** When the data was last fresh; null if there has never been any. */
  updatedAt: Date | null
  /** Older than this counts as stale. */
  staleAfterMs: number
  /** Core can't be reached: says so whatever the age. */
  offline?: boolean
  /** For tests; the current time otherwise. */
  now?: Date
  className?: string
}

/** "just now", "5 min", "3 h", "2 d". */
export function formatAge(ms: number): string {
  const min = Math.floor(ms / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${String(min)} min`
  const h = Math.floor(min / 60)
  if (h < 48) return `${String(h)} h`
  return `${String(Math.floor(h / 24))} d`
}

/**
 * Shown when a widget's data can't be trusted to be current: offline, stale, or never loaded.
 * Renders nothing while the data is fresh.
 */
export function StaleBadge({
  updatedAt,
  staleAfterMs,
  offline = false,
  now,
  className,
}: StaleBadgeProps) {
  const age = updatedAt === null ? null : (now ?? new Date()).getTime() - updatedAt.getTime()
  let text: string
  let tone: 'bad' | 'warn' | 'neutral'
  if (offline) {
    text = age === null ? 'Offline' : `Offline · ${formatAge(age)} old`
    tone = 'bad'
  } else if (age === null) {
    text = 'No data yet'
    tone = 'neutral'
  } else if (age > staleAfterMs) {
    text = `Stale · ${formatAge(age)} old`
    tone = 'warn'
  } else {
    return null
  }
  return (
    <span
      role="status"
      className={cx(styles.badge, className)}
      style={{ color: `var(--wb-tone-${tone}-to)`, borderColor: `var(--wb-tone-${tone})` }}
      title={updatedAt === null ? text : `Last updated ${updatedAt.toLocaleString()}`}
    >
      {text}
    </span>
  )
}
