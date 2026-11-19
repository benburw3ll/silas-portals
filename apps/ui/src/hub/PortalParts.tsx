// The Portals page's shared parts (docs/design/v1-screens.md, section 7, "Shared parts and
// rules"), in the console skin (#702): a portal's glyph, and a portal's row, which is the master
// list's row on a portal's page (#616).
import { OrbGlyph, Toggle } from '@silas/ui'
import { type ReactNode, useId } from 'react'
import sk from './HubSkin.module.css'
import styles from './PortalParts.module.css'
import type { PortalState } from './wall.ts'

/** A portal's glyph: 16 px in a row, 28 px in a hairline square in a portal's head. */
export function PortalMark({
  glyph,
  state,
  large = false,
}: {
  glyph: string
  state: Pick<PortalState, 'lit'>
  large?: boolean
}) {
  return (
    <span
      className={sk.mark}
      data-off={!state.lit || undefined}
      data-large={large || undefined}
      aria-hidden="true"
    >
      <OrbGlyph name={glyph} size={large ? 28 : 16} />
    </span>
  )
}

/** The words that say no more than the switch does. */
const QUIET = new Set(['Ready', 'Off', 'On'])

/**
 * A state's word, only where it says more than the switch: none for Ready, On (its state not read
 * yet) or Off.
 */
export const stateWord = (word: string): string => (QUIET.has(word) ? '' : word)

/**
 * A portal's row: its glyph, the name (the link to its page), its state word only when it needs
 * attention, and its switch. `current`: the portal whose page this is.
 */
export function PortalRow({
  portal,
  state,
  href,
  onSwitch,
  disabled = false,
  current = false,
}: {
  portal: { id: string; name: string; glyph: string; on: boolean }
  state: PortalState
  href: string
  onSwitch: (on: boolean) => void
  disabled?: boolean
  current?: boolean
}) {
  const word = !QUIET.has(state.word)
  return (
    <li className={sk.row} data-off={!state.lit || undefined}>
      <a href={href} aria-current={current ? 'page' : undefined}>
        <PortalMark glyph={portal.glyph} state={state} />
        <span className={styles.text}>
          <strong>{portal.name}</strong>
          {word && <span style={{ color: wordColour(state) }}>{state.word}</span>}
        </span>
      </a>
      <Toggle label={portal.name} checked={portal.on} disabled={disabled} onChange={onSwitch} />
    </li>
  )
}

/**
 * A state word's colour: a tone only for a state that waits on the owner or fails
 * (desktop-console.md, section 3, decision 2), else the muted text.
 */
export const wordColour = (state: Pick<PortalState, 'tone' | 'needsYou'>) =>
  state.needsYou ? `var(--wb-tone-${state.tone})` : 'var(--wb-text-muted)'

/**
 * A section (section 7, "Shared parts"): a hairline card under a small-capitals title, a region
 * named by its title, so the e2e's `region` names hold. `id` is the section list's anchor. One that
 * holds nothing (`empty`, its words) folds to one line: the title, the words and the `aside`.
 */
export function Panel(props: {
  title: string
  id?: string
  aside?: ReactNode
  empty?: string | undefined
  children: ReactNode
}) {
  const heading = useId()
  if (props.empty !== undefined) {
    return (
      <section id={props.id} className={sk.fold} aria-labelledby={heading} data-folded="">
        <h2 id={heading}>{props.title}</h2>
        <span>{props.empty}</span>
        {props.aside}
      </section>
    )
  }
  return (
    <section id={props.id} className={sk.panel} aria-labelledby={heading}>
      <header className={sk.panelHead}>
        <h2 id={heading}>{props.title}</h2>
        {props.aside}
      </header>
      {props.children}
    </section>
  )
}
