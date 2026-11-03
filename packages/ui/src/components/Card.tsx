import type { ReactNode } from 'react'
import { cx } from '../cx.ts'
import { ACCENTS, TONES, type Accent, type Tone } from '../tokens.ts'
import styles from './Card.module.css'

export interface CardProps {
  title?: string
  /** A coloured dot before the title: a tone, an accent, or a CSS colour such as a brand's. */
  accent?: Tone | Accent | (string & {})
  /** The right of the title row. */
  aside?: ReactNode
  className?: string
  children: ReactNode
}

const accentColor = (a: string) =>
  Object.hasOwn(ACCENTS, a)
    ? ACCENTS[a as Accent]
    : (TONES as readonly string[]).includes(a)
      ? `var(--wb-tone-${a})`
      : a

/** A card inside a widget: a translucent section in glass, a dashboard tile in panel. */
export function Card({ title, accent, aside, className, children }: CardProps) {
  return (
    <section className={cx(styles.card, className)} aria-label={title}>
      {(title !== undefined || aside !== undefined) && (
        <div className={styles.head}>
          {accent !== undefined && (
            <span className={styles.dot} style={{ background: accentColor(accent) }} aria-hidden />
          )}
          {title !== undefined && <h2 className={styles.title}>{title}</h2>}
          {aside !== undefined && <div className={styles.aside}>{aside}</div>}
        </div>
      )}
      {children}
    </section>
  )
}
