import styles from './Charts.module.css'

export interface LegendProps {
  /** Each series in drawing order: the first gets the first series colour. */
  items: readonly string[]
}

/** Names each series beside its colour, so identity never rests on colour alone. */
export function Legend({ items }: LegendProps) {
  return (
    <span className={styles.legend}>
      {items.map((item, i) => (
        <span key={item}>
          <span
            className={styles.swatch}
            style={{ background: `var(--wb-chart-series-${String(i + 1)})` }}
            aria-hidden="true"
          />
          {item}
        </span>
      ))}
    </span>
  )
}

export interface RangePickerProps<R extends string> {
  options: readonly R[]
  value: R
  onChange: (value: R) => void
  /** What the buttons choose, for screen readers: "Range". */
  label: string
}

/** v0.1's small range buttons (30d, 90d, 1y, All): one pressed at a time. */
export function RangePicker<R extends string>({
  options,
  value,
  onChange,
  label,
}: RangePickerProps<R>) {
  return (
    <span className={styles.range} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={o === value}
          onClick={() => {
            onChange(o)
          }}
        >
          {o}
        </button>
      ))}
    </span>
  )
}
