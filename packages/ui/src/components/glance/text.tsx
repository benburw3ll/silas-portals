// The words of a line view (#749, docs/design/desktop-console.md section 3): a figure (a number
// with its unit) sits in the number face; a sentence sits in the UI face with only the numbers
// inside it in the number face; and where a sentence must be shorter, it is cut between words,
// never inside one. The console's rail and the glance tiles share these rules.
import type { ReactNode } from 'react'
import styles from './Glance.module.css'

/** A figure: short, starting with a digit, a sign or "--", at most one word after it ("182.4 lb"). */
export function isFigure(value: string): boolean {
  const v = value.trim()
  return v.length <= 12 && /^[-+−]?(?:\d|--)/.test(v) && v.split(/\s+/).length <= 2
}

const NUMBER = /\d+(?:[.,:]\d+)*%?/g

/** A sentence with each number inside it in the number face. */
export function LineText({ text }: { text: string }): ReactNode {
  const parts: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(NUMBER)) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    parts.push(
      <span key={m.index} className={styles.num}>
        {m[0]}
      </span>,
    )
    last = m.index + m[0].length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}

/**
 * `text` within `max` characters, ending in an ellipsis: whole words only, so a word is never
 * cut inside, and a first word longer than `max` stays whole. The text as given when it fits.
 */
export function shortenWords(text: string, max: number): string {
  if (text.length <= max) return text
  const words = text.split(' ')
  let kept = 1
  let length = words[0]?.length ?? 0
  while (kept < words.length) {
    const next = words[kept]?.length ?? 0
    // The space, the word and the ellipsis after it.
    if (length + 1 + next + 1 > max) break
    length += 1 + next
    kept++
  }
  if (kept === words.length) return text
  return (
    words
      .slice(0, kept)
      .join(' ')
      .replace(/[,;:.]+$/, '') + '…'
  )
}
