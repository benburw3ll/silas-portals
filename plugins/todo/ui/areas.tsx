// The areas editor: chips in each area's colour, add, rename, recolour (a swatch picker over
// AREA_COLORS) and delete. Builder 4 (panels) owns this file; the lead wrote the props.
import type { ReactElement } from 'react'
import type { Area } from '../contract.ts'

export function AreasPanel(_props: { areas: Area[] }): ReactElement {
  return <p>Areas</p>
}
