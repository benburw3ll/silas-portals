import { cx } from '../cx.ts'
import styles from './Toggle.module.css'

export interface ToggleProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** What it switches, for screen readers and the tooltip. */
  label: string
  disabled?: boolean
  className?: string
}

/** An on/off switch: v0.1's 56x30 pill in glass, a small switch in panel. */
export function Toggle({ checked, onChange, label, disabled = false, className }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      className={cx(styles.toggle, className)}
      onClick={() => {
        onChange(!checked)
      }}
    >
      <span className={styles.knob} aria-hidden />
    </button>
  )
}
