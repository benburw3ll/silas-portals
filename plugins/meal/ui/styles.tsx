// The body's shared look: the family's tokens (#358: no colour values in the body's files), the
// text and card styles, the weekday names and the quiet text button. Inline styles only: core's
// content security policy refuses a <style> element, so hover and focus are kept in state.
import { useState, type CSSProperties, type ReactNode } from 'react'
import type { Day } from '../contract.ts'

export const GOOD = 'var(--wb-tone-good)'
export const WARN = 'var(--wb-tone-warn)'
export const BAD = 'var(--wb-tone-bad)'
export const INFO = 'var(--wb-tone-info)'
export const PRIMARY = 'var(--wb-control-primary)'
export const PRIMARY_GLASS = 'var(--wb-control-primary-glass)'
export const PRIMARY_INK = 'var(--wb-control-primary-ink)'
export const TRACK = 'var(--wb-track)'
export const MUTED = 'var(--wb-text-muted)'
export const FAINT = 'var(--wb-text-faint)'
export const TEXT = 'var(--wb-text)'
export const HOVER = 'var(--wb-control-hover-bg)'

export const muted: CSSProperties = { color: MUTED }
export const label: CSSProperties = { ...muted, fontSize: 11, letterSpacing: 0.3 }
export const card: CSSProperties = {
  background: 'var(--wb-card-bg)',
  border: '1px solid var(--wb-card-border)',
  borderRadius: 14,
  padding: '10px 12px',
  marginTop: 8,
  fontSize: 13,
  boxSizing: 'border-box',
}
export const plain: CSSProperties = { all: 'unset', cursor: 'pointer', boxSizing: 'border-box' }
/** A one-line text box that takes its row's room. */
export const field: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '7px 10px',
  borderRadius: 10,
  border: '1px solid var(--wb-control-border)',
  background: TRACK,
  color: 'var(--wb-text)',
  font: 'inherit',
  fontSize: 12,
}
/** A chip or a small button: a rounded pill on the control's background, unless given others. */
export const pill = (bg = 'var(--wb-control-bg)', color = 'var(--wb-text)'): CSSProperties => ({
  ...plain,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '4px 10px',
  borderRadius: 999,
  fontSize: 12,
  border: '1px solid var(--wb-control-border)',
  background: bg,
  color,
})
/** A chosen pill, or the body's main action: the primary's frosted blue glass. */
export const primaryPill = (): CSSProperties => ({
  ...pill(PRIMARY_GLASS, PRIMARY_INK),
  border: '1px solid var(--wb-control-primary-edge)',
})
// A one-line text cut with an ellipsis, taking its row's room. Its length never counts in the
// body's narrowest width (`contain`): in the console's pane that width decides whether the body
// moves out to the stage, and a long history line once sent the whole body there when This week
// opened (the owner's finding, 2026-11-20).
export const ellipsis: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  contain: 'inline-size',
}

export const WEEKDAY: Record<Day, string> = {
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday',
  Sun: 'Sunday',
}

export const days = (n: number) => `${String(n)} ${n === 1 ? 'day' : 'days'}`

/**
 * A quiet text button: muted until the pointer or the focus is on it, then `hot` (the text's
 * colour unless given). `armed`, a remove waiting for its second tap, shows it in the bad tone:
 * a destructive control never looks alarming before then.
 */
export function Quiet(props: {
  children: ReactNode
  onClick: () => void
  label?: string | undefined
  hot?: string | undefined
  armed?: boolean | undefined
  disabled?: boolean | undefined
  onBlur?: (() => void) | undefined
  size?: number | undefined
}) {
  const [over, setOver] = useState(false)
  const color =
    props.armed === true ? BAD : over && props.disabled !== true ? (props.hot ?? TEXT) : MUTED
  return (
    <button
      type="button"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      onMouseEnter={() => {
        setOver(true)
      }}
      onMouseLeave={() => {
        setOver(false)
      }}
      onFocus={() => {
        setOver(true)
      }}
      onBlur={() => {
        setOver(false)
        props.onBlur?.()
      }}
      style={{
        ...plain,
        flex: 'none',
        fontSize: props.size ?? 11,
        lineHeight: '16px',
        padding: '1px 4px',
        borderRadius: 6,
        color,
        background: over && props.disabled !== true ? HOVER : 'transparent',
        cursor: props.disabled === true ? 'default' : 'pointer',
      }}
    >
      {props.children}
    </button>
  )
}
