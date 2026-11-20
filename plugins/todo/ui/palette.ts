// The areas' colours, by the keys in contract.ts. Picked to read on the console's dark surfaces
// (and a light one), to stay apart from each other, and to stay well away from the console's
// state colours: red (overdue), amber (waiting), gold (the primary action), violet (selection).
// An area is a shape, a state is a colour: draw an area as a 3 px left bar or an 8 px square next
// to its name, never as text, a button fill, the timer or a tint over 8%. Lead-owned.
import type { Area, AreaColor } from '../contract.ts'

export const AREA_HEX: Record<AreaColor, string> = {
  rose: '#dc6681',
  clay: '#aa714a',
  olive: '#868437',
  sage: '#599853',
  jade: '#419883',
  teal: '#3595a4',
  blue: '#347ec4',
  indigo: '#586abd',
  orchid: '#af64bb',
  berry: '#b14576',
  slate: '#768997',
  sand: '#9b8a6d',
}

/** Tasks in no area ("Anywhere"): the muted text colour, so they read as neutral. */
export const ANYWHERE_COLOR = 'var(--wb-text-muted)'
export const ANYWHERE_NAME = 'Anywhere'

/** The colour to draw an area id in, from the board's areas; Anywhere's for null or unknown. */
export function areaColor(areas: readonly Area[], areaId: string | null): string {
  const area = areaId === null ? undefined : areas.find((a) => a.id === areaId)
  return area === undefined ? ANYWHERE_COLOR : AREA_HEX[area.color]
}

/** The area's name, or "Anywhere". */
export function areaName(areas: readonly Area[], areaId: string | null): string {
  const area = areaId === null ? undefined : areas.find((a) => a.id === areaId)
  return area?.name ?? ANYWHERE_NAME
}
