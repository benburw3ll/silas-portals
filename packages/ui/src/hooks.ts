// Hooks every portal's widget may use, exported from the index: `useFocusRing` (a bare button's
// keyboard ring). Portals import these instead of writing their own, as they import the SDK's
// text helpers (scripts/lib/check-shared-helpers.ts).
import { useState, type CSSProperties, type FocusEvent } from 'react'

/**
 * A bare button's focus ring (#846): a style with `all: 'unset'` clears the browser's own, and an
 * inline style can't say :focus-visible, so the ring is state, on for keyboard focus only. Spread
 * `focus` on the element and `ring` last in its style.
 */
export function useFocusRing(): {
  ring: CSSProperties
  focus: { onFocus: (e: FocusEvent<HTMLElement>) => void; onBlur: () => void }
} {
  const [on, setOn] = useState(false)
  return {
    ring: on ? { boxShadow: 'var(--wb-focus)' } : {},
    focus: {
      onFocus: (e) => {
        let keyboard = true
        try {
          keyboard = e.currentTarget.matches(':focus-visible')
        } catch {
          // A DOM that doesn't know :focus-visible: show the ring.
        }
        setOn(keyboard)
      },
      onBlur: () => {
        setOn(false)
      },
    },
  }
}
