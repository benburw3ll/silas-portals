// What the Deals body's cards share: the styles and the small pieces. Colour means state: a saving
// reads green, waiting, unsure or unknown amber, failed red; the rest stays plain. The body's root
// sets 13 px text; muted lines are 12 px.
import { Toggle, type Tone } from '@silas/ui'
import type { CSSProperties } from 'react'
import type { Offer } from '../contract.ts'

// The body's words wrap at spaces, and a word longer than the line (a pasted link, a coupon code)
// breaks anywhere, so no line sets the body's narrowest width, which the console's pane hears
// (#1270). Buttons and chips keep their words whole.
export const anywhere: CSSProperties = { minWidth: 0, overflowWrap: 'anywhere' }
/** The body's own root: its text size, which every line without one of its own takes. */
export const root: CSSProperties = { fontSize: 13 }
export const muted: CSSProperties = { ...anywhere, color: 'var(--wb-text-muted)', fontSize: 12 }
export const plain: CSSProperties = {
  ...anywhere,
  margin: '4px 0',
  color: 'var(--wb-text-secondary)',
}
export const list: CSSProperties = { listStyle: 'none', margin: 0, padding: 0 }
export const between: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 8,
  minWidth: 0,
}
export const chips: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 4, margin: '4px 0' }
/** A row of buttons, wrapping when the pane is narrow. */
export const actions: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 6,
  marginTop: 6,
}
/** The prefixed box a line clamp needs: still the one Chromium clamps lines in. */
const clampBox = { display: '-webkit-box', WebkitBoxOrient: 'vertical' } as const
/** A name that can be long (a product title, a store, a link): at most `lines` lines, then cut;
 * the whole text is its `title`, shown on hover. */
export const cutAfter = (lines: number): CSSProperties => ({
  ...anywhere,
  ...clampBox,
  WebkitLineClamp: lines,
  overflow: 'hidden',
})
/** A field fills its row and adds nothing to the body's narrowest width. */
export const field: CSSProperties = {
  boxSizing: 'border-box',
  width: '100%',
  minWidth: 0,
  padding: '5px 8px',
  background: 'var(--wb-control-bg)',
  color: 'var(--wb-text)',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 'var(--wb-control-radius)',
  font: 'inherit',
  fontSize: 13,
}
export const divider: CSSProperties = {
  padding: '8px 0',
  borderTop: '1px solid var(--wb-card-border)',
}
export const tone = (t: Tone): CSSProperties => ({ color: `var(--wb-tone-${t}-to)` })
export const link: CSSProperties = { color: 'var(--wb-fill)', fontSize: 12, fontWeight: 600 }
/** A link that is the one primary action: the primary button's frosted glass. */
export const primaryLink: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '5px 13px',
  border: '1px solid var(--wb-control-primary-edge)',
  borderRadius: 8,
  background: 'var(--wb-control-primary-glass)',
  color: 'var(--wb-control-primary-ink)',
  fontSize: 12,
  fontWeight: 500,
  textDecoration: 'none',
}
/** A link that acts like a plain button: the default button's glass and hairline, no tint. */
export const quietLink: CSSProperties = {
  ...primaryLink,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-control-bg)',
  color: 'var(--wb-text)',
}
/** A small label over a part of a card. */
export const label: CSSProperties = { ...muted, margin: '8px 0 2px' }

/** Whether an offer beats what the owner pays. */
export const saves = (o: Offer | null): o is Offer & { savings: { minor: number } } =>
  o !== null && o.savings !== null && o.savings.minor > 0

/** A Toggle with its words beside it. */
export function Switch(props: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
      <Toggle
        label={props.label}
        checked={props.checked}
        disabled={props.disabled ?? false}
        onChange={props.onChange}
      />
      <span style={{ color: 'var(--wb-text-secondary)' }}>{props.label}</span>
    </span>
  )
}

/** A failure in plain words, in red. */
export function Failed({ message }: { message: string }) {
  return (
    <p role="alert" style={{ ...plain, ...tone('bad') }}>
      {message}
    </p>
  )
}
