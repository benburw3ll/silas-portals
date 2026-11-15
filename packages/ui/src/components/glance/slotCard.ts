// A card slot's page (ADR-0032): what the widget page gives a portal's card when it runs in a slot
// window. `expand` opens the portal's body under its slot (the shell's slot_expand, which acts on
// the calling window's own slot and portal only); outside the app it does nothing.
import { createContext, useContext } from 'react'

export interface SlotCard {
  /** Opens the portal's body under this slot, as the slot's own chevron does (#472). */
  expand: () => void
}

export const SlotCardContext = createContext<SlotCard>({
  expand: () => {
    // Outside a slot window there is no slot to open under.
  },
})

/** The card's slot: `expand` for a "+N more" or any way into the full body. */
export function useSlotCard(): SlotCard {
  return useContext(SlotCardContext)
}
