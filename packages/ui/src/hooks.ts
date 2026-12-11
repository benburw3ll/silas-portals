// Hooks every portal's widget may use, exported from the index: `useFocusRing` (a bare button's
// keyboard ring), `useNow` (a clock that ticks) and `useBox` (a body's own width, wide or not).
// Portals import these instead of writing their own, as they import the SDK's text helpers
// (scripts/lib/check-shared-helpers.ts).
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
} from 'react'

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

/**
 * The time now, again every `everyMs` (30 seconds unless asked), so "ago", "in" and on-for times
 * move on their own.
 */
export function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date())
    }, everyMs)
    return () => {
      clearInterval(timer)
    }
  }, [everyMs])
  return now
}

/**
 * The width of the box `watch` is given, from its own layout, and whether it is at least `from`
 * wide (Lights' studio; Physique keeps its own copy for now). Once wide it stays wide down to 24 px under `from`, so a
 * scroll bar coming and going can't flip the body back and forth. 0 and narrow until measured: a
 * test DOM without a ResizeObserver stays narrow.
 */
export function useBox(
  from: number,
): [{ width: number; wide: boolean }, (el: HTMLElement | null) => void] {
  const [box, setBox] = useState({ width: 0, wide: false })
  const observer = useRef<ResizeObserver | null>(null)
  // One function for the box's life, so the observer isn't made again on every render.
  const watch = useCallback(
    (el: HTMLElement | null) => {
      observer.current?.disconnect()
      observer.current = null
      if (el === null || typeof ResizeObserver === 'undefined') return
      const fit = (w: number) => {
        if (w <= 0) return
        const width = Math.floor(w)
        setBox((b) => {
          const wide = width >= (b.wide ? from - 24 : from)
          return b.width === width && b.wide === wide ? b : { width, wide }
        })
      }
      // Measured once before the first paint, then on every change.
      fit(el.getBoundingClientRect().width)
      const o = new ResizeObserver(([entry]) => {
        fit(entry?.contentRect.width ?? 0)
      })
      o.observe(el)
      observer.current = o
    },
    [from],
  )
  return [box, watch]
}
