// The card's and the form's styles, in the console look (docs/design/desktop-console.md section
// 4): words in the UI face, numbers in the number face, colour only for a state. Nothing in this
// portal is a state, so nothing here is red or amber: a failed save is said in plain words.
import type { CSSProperties } from 'react'

export const number: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}
export const muted: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--wb-text-muted)' }
export const secondary: CSSProperties = {
  margin: 0,
  fontSize: 13,
  color: 'var(--wb-text-secondary)',
}
/** A label in 10.5 px capitals. */
export const cap: CSSProperties = {
  margin: 0,
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.09em',
  textTransform: 'uppercase',
  color: 'var(--wb-text-muted)',
}
export const ellipsis: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}
/** A text field. */
export const field: CSSProperties = {
  padding: '6px 10px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
  fontSize: 13,
  minWidth: 0,
}
/** A select: its size and shape; its colours come from the one select rule (#981). */
export const select: CSSProperties = {
  padding: '6px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  font: 'inherit',
  fontSize: 13,
  minWidth: 0,
  maxWidth: '100%',
}
/** A plain text control (the shared Button, drawn quiet): the card's rarer moves. */
export const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '2px 6px',
  fontSize: 12,
  color: 'var(--wb-text-secondary)',
}
/** A plain list, no bullets. */
export const plainList: CSSProperties = { margin: 0, padding: 0, listStyle: 'none' }
/** A row of controls that wraps rather than widen the body. */
export const row: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
}
/** A failed call's words: the server's own message, plainly, never red or amber. */
export const failure: CSSProperties = {
  margin: 0,
  fontSize: 12,
  color: 'var(--wb-text-secondary)',
  overflowWrap: 'anywhere',
  borderLeft: '2px solid var(--wb-text-muted)',
  paddingLeft: 6,
}
/** A one-column stack. */
export const stack = (gap: number): CSSProperties => ({
  display: 'grid',
  gap,
  minWidth: 0,
  alignContent: 'start',
})
/** A fieldset with no browser look, for a group of controls under one label. */
export const bareSet: CSSProperties = { margin: 0, padding: 0, border: 0, minWidth: 0 }

/** The message of a failed call, as the server worded it. */
export const messageOf = (err: unknown): string =>
  err instanceof Error && err.message !== '' ? err.message : 'Something went wrong.'
