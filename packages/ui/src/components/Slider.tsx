import type { CSSProperties } from 'react'
import { cx } from '../cx.ts'
import styles from './Slider.module.css'

export interface SliderProps {
  value: number
  onChange: (value: number) => void
  /** Called once the drag ends, for changes too costly to send on every step. */
  onCommit?: (value: number) => void
  label: string
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  className?: string
}

/**
 * A range slider on the native input, so keyboard and screen reader support come free. Glass
 * draws v0.1's thick Hue track with the white fill; panel a thin blue one.
 */
export function Slider({
  value,
  onChange,
  onCommit,
  label,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  className,
}: SliderProps) {
  const fraction = max > min ? (Math.min(max, Math.max(min, value)) - min) / (max - min) : 0
  const commit =
    onCommit === undefined
      ? undefined
      : () => {
          onCommit(value)
        }
  return (
    <input
      type="range"
      aria-label={label}
      className={cx(styles.slider, className)}
      style={{ '--wb-slider-fraction': fraction } as CSSProperties}
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onChange={(e) => {
        onChange(Number(e.currentTarget.value))
      }}
      onPointerUp={commit}
      onKeyUp={commit}
    />
  )
}
