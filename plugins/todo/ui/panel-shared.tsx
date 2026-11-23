// What the To-do panels share (the areas editor, photo to list, the finding card and patterns):
// styles in the widget's look, the area's 8 px square, a bare button's focus ring, and the small
// formatting helpers. An area is a shape, a state is a colour: its colour is only ever this
// square or a 3 px left bar, never text, a fill or a tint.
import { useState, type CSSProperties, type FocusEvent, type ReactElement } from 'react'

export const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11, margin: 0 }
export const text: CSSProperties = { color: 'var(--wb-text-secondary)', fontSize: 12, margin: 0 }
/** A panel's heading (an h3). */
export const heading: CSSProperties = {
  color: 'var(--wb-text-secondary)',
  fontSize: 12,
  fontWeight: 600,
  margin: '0 0 6px',
}
/** A text field or select in the widget's look, as the other widgets set theirs. */
export const field: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
  fontSize: 12,
  minWidth: 0,
}
/** A select in the widget's look: its size and shape; its colours come from the one select rule. */
export const choose: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  font: 'inherit',
  fontSize: 12,
  minWidth: 0,
}
/** A plain text control (the shared Button, drawn quiet): Rename, Delete, Not useful. */
export const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '2px 4px',
  fontSize: 12,
  color: 'var(--wb-text-secondary)',
}
/** A bare button: no browser look. Pair it with useFocusRing. */
export const plain: CSSProperties = { all: 'unset', cursor: 'pointer', boxSizing: 'border-box' }
/** One line, cut with an ellipsis. */
export const cut: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
}
export const row: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  minWidth: 0,
  flexWrap: 'wrap',
}
export const list: CSSProperties = {
  margin: 0,
  padding: 0,
  listStyle: 'none',
  display: 'grid',
  gap: 6,
  minWidth: 0,
}
/** A plainly worded failure: the server's own message, never red. */
export const failure: CSSProperties = {
  ...text,
  overflowWrap: 'anywhere',
  borderLeft: '2px solid var(--wb-text-muted)',
  paddingLeft: 6,
}

/** An area's mark: an 8 px square (radius 2) in its colour, next to its name. */
export function Square({ color }: { color: string }): ReactElement {
  return (
    <span
      aria-hidden
      style={{ width: 8, height: 8, borderRadius: 2, background: color, flex: 'none' }}
    />
  )
}

/**
 * A bare button's focus ring: `plain` clears the browser's own, and an inline style can't say
 * :focus-visible, so the ring is state, on for keyboard focus only. Spread `ring` last.
 */
export function useFocusRing(): {
  ring: CSSProperties
  focus: { onFocus: (e: FocusEvent<HTMLElement>) => void; onBlur: () => void }
} {
  const [on, setOn] = useState(false)
  return {
    ring: on ? { boxShadow: 'var(--wb-focus)' } : {},
    focus: {
      onFocus: (e) => {
        let keyboard = true
        try {
          keyboard = e.currentTarget.matches(':focus-visible')
        } catch {
          // A DOM that doesn't know :focus-visible: show the ring.
        }
        setOn(keyboard)
      },
      onBlur: () => {
        setOn(false)
      },
    },
  }
}

/** "45 min", "1 h", "2 h 5 min". */
export function minutesText(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} min`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`
}

/** "1 task", "3 tasks". */
export const count = (n: number, word: string): string =>
  `${String(n)} ${word}${n === 1 ? '' : 's'}`

/** The owner's calendar day (YYYY-MM-DD) now, in their time zone; the machine's when unknown. */
export function todayIn(timeZone: string | undefined, now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now)
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
    return `${part('year')}-${part('month')}-${part('day')}`
  } catch {
    const month = String(now.getMonth() + 1).padStart(2, '0')
    return `${String(now.getFullYear())}-${month}-${String(now.getDate()).padStart(2, '0')}`
  }
}

/** The message of a failed call, as the server worded it. */
export const messageOf = (err: unknown): string =>
  err instanceof Error && err.message !== '' ? err.message : 'Something went wrong.'
