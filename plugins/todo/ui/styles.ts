// The body's shared styles. An area is a shape, a state is a colour: an area's colour is only ever
// a 3 px bar or an 8 px square (ui/palette.ts), and amber is the one state colour here (time's up).
// Never red: the trail and the portal never go bad.
import type { CSSProperties } from 'react'

export const number: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}
export const muted: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--wb-text-muted)' }
export const secondary: CSSProperties = {
  margin: 0,
  fontSize: 12,
  color: 'var(--wb-text-secondary)',
}
export const cap: CSSProperties = {
  margin: 0,
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.09em',
  textTransform: 'uppercase',
  color: 'var(--wb-text-muted)',
}
export const warnText: CSSProperties = { color: 'var(--wb-tone-warn)' }
export const ellipsis: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}
/** Red Light's text field. */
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
/** A plain text control (the shared Button, drawn quiet): the tertiary moves. */
export const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '2px 6px',
  fontSize: 12,
  color: 'var(--wb-text-secondary)',
}
/**
 * The Backlog move: a quiet control on the console's own control fill and hairline, so it stands
 * apart from the day moves beside it. A neutral fill, never a state colour: putting a task off is
 * no alarm.
 */
export const backlogMove: CSSProperties = {
  ...quiet,
  background: 'var(--wb-control-bg)',
  borderColor: 'var(--wb-control-border)',
}
/** A 28 px icon button (it carries an aria-label). */
export const iconButton: CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  flex: 'none',
  fontSize: 13,
}
/** A chip-shaped toggle (Button with aria-pressed), drawn as the console's chip. */
export const chip = (pressed: boolean): CSSProperties => ({
  gap: 5,
  padding: '1px 8px',
  borderRadius: 4,
  border: '1px solid var(--wb-control-border)',
  background: pressed ? 'var(--wb-track)' : 'var(--wb-control-bg)',
  color: pressed ? 'var(--wb-text)' : 'var(--wb-text-secondary)',
  fontSize: 11,
  fontWeight: 600,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
  maxWidth: '100%',
})
/** An area's 8 px square, beside its name. */
export const square = (color: string): CSSProperties => ({
  display: 'inline-block',
  flex: 'none',
  width: 8,
  height: 8,
  borderRadius: 1,
  background: color,
})
/** An area's 3 px left bar. */
export const bar = (color: string): CSSProperties => ({
  alignSelf: 'stretch',
  width: 3,
  borderRadius: 2,
  background: color,
})
/** A plain list, no bullets. */
export const plainList: CSSProperties = { margin: 0, padding: 0, listStyle: 'none' }
/** A section's heading: the label capitals, with room for a count or a control at the right. */
export const heading: CSSProperties = {
  ...cap,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
}
/** A week column's heading: a label over a line (a day's weekday and date, the Backlog's count). */
export const weekHead: CSSProperties = {
  margin: '0 0 4px',
  display: 'grid',
  gap: 1,
  padding: '0 2px',
}
export const weekHeadLine: CSSProperties = {
  fontSize: 15,
  fontWeight: 600,
  color: 'var(--wb-text-secondary)',
}
/** A row of buttons that wraps rather than widen the body. */
export const buttons: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
}
/** A failed action's words, in the waiting colour: never red. */
export const alertLine: CSSProperties = { ...muted, color: 'var(--wb-tone-warn)' }
/** The body's one-column stack. */
export const stack = (gap: number): CSSProperties => ({
  display: 'grid',
  gap,
  minWidth: 0,
  alignContent: 'start',
})
