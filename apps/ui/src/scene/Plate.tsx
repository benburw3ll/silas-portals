// An orb's name plate (#595, docs/design/desktop-scene.md section 15): one component for both gate
// styles, so the door's shelf and the classic gate's side plates look the same: blackened iron in
// a brass edge, the name centred and semibold, the state line under it in its tone, the plate
// sized to its words. Where it goes is the shell's (the label rects); the plate only draws.
import type { GlanceTone } from '@silas/sdk'
import type { CSSProperties } from 'react'
import styles from './Plate.module.css'

/** On the door's plate a name past 12 characters steps down to 14 px, and one past 16 wraps to
 * two lines at that size; none is cut before it would overflow two lines. */
export const MID_NAME = 12
export const LONG_NAME = 16

/** How a name sits on the door's plate: one line at 16 px, one at 14, or two at 14. */
export const nameFit = (name: string): 'short' | 'mid' | 'wrap' =>
  name.length > LONG_NAME ? 'wrap' : name.length > MID_NAME ? 'mid' : 'short'

export function NamePlate({
  name,
  word,
  tone,
  size,
}: {
  name: string
  /** The state line; empty while the portal is ready, which shows its name alone. */
  word: string
  tone: GlanceTone
  /** `classic`: the side plates' 12 and 11 px; `door`: the shelf's 16 and 13 px. */
  size: 'classic' | 'door'
}) {
  const colour: CSSProperties = { color: `var(--wb-tone-${tone})` }
  return (
    <div className={styles.plate} data-size={size} data-plate>
      <span className={styles.name} data-long={nameFit(name)}>
        {name}
      </span>
      {/* Always there, hidden while empty, so a check can write any state line into it. */}
      <small className={styles.word} style={colour}>
        {word}
      </small>
    </div>
  )
}
