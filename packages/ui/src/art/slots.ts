// The scene's art slots (#394), the one place art is declared: each named slot has a default
// component (this issue's art) and a still for when nothing may move. O8's themes (#91) and the
// portals' art (#94) replace them through ArtSlotsContext. Only the scene page and its slot frames
// read them; widget bodies, stills, graphs, fields, confirmations and state words get no art.
import { createContext, createElement, useContext, type ComponentType, type ReactNode } from 'react'
import { useArtMotion } from './motion.ts'
import {
  Bench,
  FocusFrame,
  GateBackground,
  GateRing,
  GateWall,
  OrbSphere,
  SlotFrame,
  type StillProps,
} from './parts.tsx'

export interface ArtSlotProps {
  'gate.background': object
  'gate.ring': object
  'gate.wall': { glow?: boolean }
  'gate.bench': { busy?: boolean }
  'orb.sphere': { children?: ReactNode }
  'slot.frame': object
  'focus.frame': object
}
export type ArtSlotName = keyof ArtSlotProps

export interface ArtSlot<P> {
  Default: ComponentType<P>
  Still: ComponentType<P>
}
export type ArtSlots = { [N in ArtSlotName]: ArtSlot<ArtSlotProps[N]> }
/** Each slot's component as a page draws it now: its default, or its still. */
export type ArtParts = { [N in ArtSlotName]: ComponentType<ArtSlotProps[N]> }

/** The part drawn with `still` set: the same art with nothing moving. */
const stilled = <P extends object>(Part: ComponentType<P & StillProps>): ComponentType<P> => {
  const Still = (props: P) => createElement(Part, { ...props, still: true })
  Still.displayName = `Still(${Part.name})`
  return Still
}
const slot = <P extends object>(Part: ComponentType<P & StillProps>): ArtSlot<P> => ({
  Default: Part,
  Still: stilled(Part),
})

export const ART_SLOTS: ArtSlots = {
  'gate.background': slot(GateBackground),
  'gate.ring': slot(GateRing),
  'gate.wall': slot(GateWall),
  'gate.bench': slot(Bench),
  'orb.sphere': slot(OrbSphere),
  'slot.frame': slot(SlotFrame),
  'focus.frame': slot(FocusFrame),
}

export const ART_SLOT_NAMES = Object.keys(ART_SLOTS) as ArtSlotName[]

/** A theme's or a portal's replacements; empty until O8 lands. */
export const ArtSlotsContext = createContext<Partial<ArtSlots>>({})

/** The one hook a page reads its art through: each slot's component, the still when nothing may
 * move (reduced motion, hidden, covered or on battery), by slot name. */
export function useArtSlots(): ArtParts {
  const given = useContext(ArtSlotsContext)
  const moving = useArtMotion()
  return Object.fromEntries(
    ART_SLOT_NAMES.map((name) => {
      const chosen = given[name] ?? ART_SLOTS[name]
      return [name, moving ? chosen.Default : chosen.Still]
    }),
  ) as ArtParts
}
