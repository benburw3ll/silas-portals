import { cx } from '../cx.ts'
import styles from './Lever.module.css'

export interface LeverProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** What it switches: the switch's accessible name. */
  label: string
  disabled?: boolean
  className?: string
}

/**
 * The tower door's switch (docs/design/v1-screens.md, section 7, "Lever"): a brass knob in a dark
 * slot, lit violet and thrown right when on, with its word ("On" or "Off") beside it so colour is
 * never the only signal. A `switch` named by `label`; `Toggle` stays the cards' switch.
 */
export function Lever({ checked, onChange, label, disabled = false, className }: LeverProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cx(styles.lever, className)}
      onClick={() => {
        onChange(!checked)
      }}
    >
      <span className={styles.track} aria-hidden>
        <span className={styles.knob} />
      </span>
      <span className={styles.word} aria-hidden>
        {checked ? 'On' : 'Off'}
      </span>
    </button>
  )
}
