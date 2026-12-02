import type { ButtonHTMLAttributes } from 'react'
import { cx } from '../cx.ts'
import styles from './Button.module.css'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** "primary" for the one main action: frosted blue glass in every family. */
  variant?: 'default' | 'primary'
}

export function Button({ variant = 'default', className, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(styles.button, variant === 'primary' && styles.primary, className)}
      {...rest}
    />
  )
}
