import { cx } from '../cx.ts'
import styles from './Swatches.module.css'

export interface SwatchesProps {
  /** The saved colour, `#rrggbb`; matched to the options without regard to case. */
  value: string
  /** The colours to pick from, each its name (the button's name) and its `#rrggbb`. */
  options: readonly (readonly [name: string, hex: string])[]
  /** What the colour is for ("Lock colour"): the row's name for a screen reader. */
  label: string
  disabled?: boolean
  onPick: (hex: string) => void
  /** A class of the caller's, as a CSS module gives it (perhaps undefined). */
  className?: string | undefined
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * A row of colour swatches, round buttons the size of a small control: the saved one pressed and
 * ringed in the selection's violet. A saved colour that is not among the options shows as one more
 * swatch at the end, so the row always says what is saved. A pick saves at once.
 */
export function Swatches({
  value,
  options,
  label,
  disabled = false,
  onPick,
  className,
}: SwatchesProps) {
  const other = value !== '' && !options.some(([, hex]) => same(hex, value))
  const all = other ? [...options, ['Saved colour', value] as const] : options
  return (
    <div role="group" aria-label={label} className={cx(styles.swatches, className)}>
      {all.map(([name, hex]) => (
        <button
          key={name}
          type="button"
          className={styles.swatch}
          aria-label={name}
          title={name}
          aria-pressed={same(hex, value)}
          disabled={disabled}
          style={{ background: hex }}
          onClick={() => {
            if (!same(hex, value)) onPick(hex)
          }}
        />
      ))}
    </div>
  )
}
