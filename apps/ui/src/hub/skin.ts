// The hub's console skin (#702; docs/design/desktop-console.md, section 4): on while the desktop's
// gate style is `console`, so the hub opened from the console reads as the same instrument. With
// `door` or `classic`, and until core has answered, it is off and every page draws as before.
import { createContext, useContext } from 'react'
import { Layout, useCoreGet } from './api.ts'

/** True inside the hub while the console skin is on; false everywhere else (the prototypes). */
export const HubSkin = createContext(false)

/** Whether the gate style core holds is `console` (GET /v1/layout, the scene's gate). */
export function useConsoleGate(): boolean {
  const layout = useCoreGet('/v1/layout', Layout)
  return layout.data?.scene?.gate.style === 'console'
}

export const useHubSkin = (): boolean => useContext(HubSkin)

/** The classes present, space-separated: the door's string is unchanged when the skin's are off. */
export const cx = (...names: (string | false | undefined)[]): string =>
  names.filter((n) => typeof n === 'string' && n !== '').join(' ')
