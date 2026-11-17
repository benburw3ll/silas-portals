// The Portals page's shared parts (docs/design/v1-screens.md, section 7, "Shared parts and
// rules"): the socketed orb, and a portal's row, which is the compact rows' row here and the master
// list's row on a portal's page (#616).
import { Lever, OrbGlyph, SCENE_LAYERS } from '@silas/ui'
import { type CSSProperties, type ReactNode, useId } from 'react'
import styles from './PortalParts.module.css'
import type { PortalState } from './wall.ts'

/** A portal's orb in its brass socket: the ring in the state's tone; unlit while it is off. */
export function PortalOrb({
  glyph,
  state,
  size,
}: {
  glyph: string
  state: Pick<PortalState, 'tone' | 'lit'>
  size: number
}) {
  return (
    <span
      className={styles.socket}
      data-off={!state.lit || undefined}
      data-small={size < 48 || undefined}
      style={{ '--size': `${String(size)}px` } as CSSProperties}
      aria-hidden="true"
    >
      <span
        className={styles.orb}
        style={state.lit ? { borderColor: `var(--wb-tone-${state.tone})` } : undefined}
      >
        <img src={SCENE_LAYERS.orb.src} alt="" draggable={false} />
        <OrbGlyph name={glyph} size={Math.round(size * 0.5)} />
      </span>
    </span>
  )
}

/** The words every attention state shows; Ready and Off only where `everyWord` says. */
const QUIET = new Set(['Ready', 'Off', 'On'])

/**
 * A portal's row: a 30 px orb, the name (the link to its page), its state word, and its lever.
 * `everyWord`: the word always (the compact rows); otherwise only when it needs attention (the
 * master list). `current`: the portal whose page this is.
 */
export function PortalRow({
  portal,
  state,
  href,
  onSwitch,
  disabled = false,
  everyWord = false,
  current = false,
}: {
  portal: { id: string; name: string; glyph: string; on: boolean }
  state: PortalState
  href: string
  onSwitch: (on: boolean) => void
  disabled?: boolean
  everyWord?: boolean
  current?: boolean
}) {
  const word = everyWord || !QUIET.has(state.word)
  return (
    <li className={styles.row} data-off={!state.lit || undefined}>
      <a href={href} aria-current={current ? 'page' : undefined}>
        <PortalOrb glyph={portal.glyph} state={state} size={30} />
        <span className={styles.text}>
          <strong>{portal.name}</strong>
          {word && <span style={{ color: `var(--wb-tone-${state.tone})` }}>{state.word}</span>}
        </span>
      </a>
      <Lever label={portal.name} checked={portal.on} disabled={disabled} onChange={onSwitch} />
    </li>
  )
}

/**
 * A framed panel (section 7, "Shared parts"): an iron face in a brass frame, its title engraved;
 * a region named by its title, so the e2e's `region` names hold. `id` is the section list's
 * anchor.
 */
export function Panel(props: {
  title: string
  id?: string
  aside?: ReactNode
  children: ReactNode
}) {
  const heading = useId()
  return (
    <section id={props.id} className={styles.panel} aria-labelledby={heading}>
      <header className={styles.panelHead}>
        <h2 id={heading}>{props.title}</h2>
        {props.aside}
      </header>
      {props.children}
    </section>
  )
}
