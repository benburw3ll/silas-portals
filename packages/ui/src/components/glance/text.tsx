// The words of a line view (#749, docs/design/desktop-console.md section 3): a figure (a number
// with its unit) sits in the number face; a sentence sits in the UI face with only the numbers
// inside it in the number face; and where a sentence must be shorter, its line clamp cuts it
// between words, never inside one. The console's rail and the glance tiles share these rules.
import type { ReactNode } from 'react'
import { Num } from '../Num.tsx'

/** A figure: short, starting with a digit, a sign or "--", at most one word after it ("182.4 lb"). */
export function isFigure(value: string): boolean {
  const v = value.trim()
  return v.length <= 12 && /^[-+−]?(?:\d|--)/.test(v) && v.split(/\s+/).length <= 2
}

const NUMBER = /\d+(?:[.,:]\d+)*%?/g

/** A sentence with each number inside it in the number face (`Num`, #751). */
export function LineText({ text }: { text: string }): ReactNode {
  const parts: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(NUMBER)) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    parts.push(<Num key={m.index}>{m[0]}</Num>)
    last = m.index + m[0].length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}
