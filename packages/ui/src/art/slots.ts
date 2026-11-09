// The scene's art slots (#394), the one place art is declared: each named slot has a default
// component (the image layers cut from the owner's renders, #435) and a still for when nothing may
// move; each image part draws its vector part as a still if its image cannot load. O8's themes
// (#91) and the portals' art (#94) replace them through ArtSlotsContext. Only the scene page and
// its slot frames read them; widget bodies, stills, graphs, fields, confirmations and state words
// get no art.
import { createContext, createElement, useContext, type ComponentType, type ReactNode } from 'react'
import { useArtMotion } from './motion.ts'
import {
  FigureImage,
  FocusFrameImage,
  GateFieldImage,
  GateRingImage,
  GateWallImage,
  OrbSphereImage,
  SlotFrameImage,
  type StillProps,
  type WallAnchor,
} from './parts.tsx'

export interface ArtSlotProps {
  'gate.background': object
  'gate.ring': object
  /** `anchor`: the gate's box from the work area's left and bottom edges, in logical px. */
  'gate.wall': { glow?: boolean; anchor?: WallAnchor | undefined }
  /** `inside`: a body or the hub is inside the ring, so the idle figure is not drawn. */
  'gate.bench': { busy?: boolean; inside?: boolean }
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
  'gate.background': slot(GateFieldImage),
  'gate.ring': slot(GateRingImage),
  'gate.wall': slot(GateWallImage),
  'gate.bench': slot(FigureImage),
  'orb.sphere': slot(OrbSphereImage),
  'slot.frame': slot(SlotFrameImage),
  'focus.frame': slot(FocusFrameImage),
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
