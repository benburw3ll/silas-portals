// The Portals page's shared parts (docs/design/v1-screens.md, section 7, "Shared parts and
// rules"): the socketed orb, and a portal's row, which is the compact rows' row here and the master
// list's row on a portal's page (#616).
import { Lever, type LeverProps, OrbGlyph, SCENE_LAYERS, Toggle } from '@silas/ui'
import { type CSSProperties, type ReactNode, useId } from 'react'
import sk from './HubSkin.module.css'
import styles from './PortalParts.module.css'
import { useHubSkin } from './skin.ts'
import type { PortalState } from './wall.ts'

/**
 * A switch: the door's Lever; in the console skin, the family's flat switch (`Toggle`: a square
 * knob, the fill when on), with the same role, name and behaviour.
 */
export function SkinSwitch(props: LeverProps) {
  return useHubSkin() ? <Toggle {...props} /> : <Lever {...props} />
}

/**
 * A portal's orb in its brass socket: the ring in the state's tone; unlit while it is off. In the
 * console skin, the glyph alone: 16 px in a row, in a hairline square in a portal's head.
 */
export function PortalOrb({
  glyph,
  state,
  size,
}: {
  glyph: string
  state: Pick<PortalState, 'tone' | 'lit'>
  size: number
}) {
  const skin = useHubSkin()
  if (skin) {
    return (
      <span
        className={sk.mark}
        data-off={!state.lit || undefined}
        data-large={size >= 48 || undefined}
        aria-hidden="true"
      >
        <OrbGlyph name={glyph} size={size < 48 ? 16 : 28} />
      </span>
    )
  }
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
 * The console skin's word, only where it says more than the switch: none for Ready, On (its state
 * not read yet) or Off.
 */
export const skinWord = (word: string): string => (QUIET.has(word) ? '' : word)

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
  const skin = useHubSkin()
  const word = everyWord || !QUIET.has(state.word)
  return (
    <li className={skin ? sk.row : styles.row} data-off={!state.lit || undefined}>
      <a href={href} aria-current={current ? 'page' : undefined}>
        <PortalOrb glyph={portal.glyph} state={state} size={30} />
        <span className={styles.text}>
          <strong>{portal.name}</strong>
          {word && <span style={{ color: wordColour(state, skin) }}>{state.word}</span>}
        </span>
      </a>
      <SkinSwitch label={portal.name} checked={portal.on} disabled={disabled} onChange={onSwitch} />
    </li>
  )
}

/**
 * A state word's colour: its tone; in the console skin, a tone only for a state that waits on the
 * owner or fails (desktop-console.md, section 3, decision 2), else the muted text.
 */
export const wordColour = (state: Pick<PortalState, 'tone' | 'needsYou'>, skin: boolean) =>
  skin && !state.needsYou ? 'var(--wb-text-muted)' : `var(--wb-tone-${state.tone})`

/**
 * A framed panel (section 7, "Shared parts"): an iron face in a brass frame, its title engraved;
 * a region named by its title, so the e2e's `region` names hold. `id` is the section list's
 * anchor. In the console skin, a hairline card under a small-capitals title; one that holds
 * nothing (`empty`, its words) folds to one line: the title, the words and the `aside`.
 */
export function Panel(props: {
  title: string
  id?: string
  aside?: ReactNode
  empty?: string | undefined
  children: ReactNode
}) {
  const heading = useId()
  const skin = useHubSkin()
  if (skin && props.empty !== undefined) {
    return (
      <section id={props.id} className={sk.fold} aria-labelledby={heading} data-folded="">
        <h2 id={heading}>{props.title}</h2>
        <span>{props.empty}</span>
        {props.aside}
      </section>
    )
  }
  return (
    <section id={props.id} className={skin ? sk.panel : styles.panel} aria-labelledby={heading}>
      <header className={skin ? sk.panelHead : styles.panelHead}>
        <h2 id={heading}>{props.title}</h2>
        {props.aside}
      </header>
      {props.children}
    </section>
  )
}
