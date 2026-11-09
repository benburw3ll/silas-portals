// The gate's entry (#393, ADR-0030; docs/design/desktop-scene.md section 7): the entry control
// swells the gate to its cap (none under reduced motion), then asks the shell to place the hub's
// own window inside the ring; the control again leaves. The shell draws the entered gate from
// the same cap (layout.rs, at most 1.5 times idle), so the swell ends where the shell's rect starts
// and the orbs and slots do not move. Entered from the keyboard, the hub window takes it; on the
// way back the focus returns to the gate's control.
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from 'react'

/** How long the swell takes: the motion token's duration for a size change. */
export const SWELL_MS = 200
/** The cap's hard maximum (the setting is clamped to it in core's reader and in layout.rs). */
export const MAX_ENTRY_SCALE = 1.5

interface Box {
  width: number
}

/** How much the gate swells: the shell's entered size over idle, never above the hard maximum. */
export function swellScale(gate: Box, entered: Box): number {
  if (gate.width <= 0) return 1
  return Math.min(MAX_ENTRY_SCALE, Math.max(1, entered.width / gate.width))
}

export interface Entry {
  /** The gate's entry control, which gets the focus back after a keyboard entry. */
  controlRef: RefObject<HTMLButtonElement | null>
  /** The control's click: enters (after the swell), or leaves when a hub page is inside. */
  onClick: () => void
  /** Enter and Space on the control: the next click came from the keyboard. */
  onKeyDown: (e: KeyboardEvent) => void
  /** The gate's style while it swells. */
  swell: CSSProperties | undefined
}

/**
 * The entry control's behaviour. `enter(page, keyboard)` asks the shell (null leaves); it may
 * return a promise that settles once the shell has answered, after which the swell ends.
 */
export function useEntry(
  rects: { gate: Box; entered: Box; inGate: boolean },
  reduced: boolean,
  page: string,
  enter: (page: string | null, keyboard: boolean) => unknown,
): Entry {
  const controlRef = useRef<HTMLButtonElement>(null)
  const keys = useRef(false)
  const byKeys = useRef(false)
  const wasIn = useRef(rects.inGate)
  const [swelling, setSwelling] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(timer.current)
    },
    [],
  )

  // Back from the hub: the keyboard's focus is on the control that entered.
  useEffect(() => {
    if (wasIn.current && !rects.inGate && byKeys.current) {
      byKeys.current = false
      controlRef.current?.focus()
    }
    wasIn.current = rects.inGate
  }, [rects.inGate])

  const scale = swellScale(rects.gate, rects.entered)
  const onClick = () => {
    const keyboard = keys.current
    keys.current = false
    // One entry at a time: a second click during the swell does nothing.
    if (swelling) return
    if (rects.inGate) {
      enter(null, keyboard)
      return
    }
    byKeys.current = keyboard
    if (reduced || scale <= 1) {
      void Promise.resolve(enter(page, keyboard))
      return
    }
    setSwelling(true)
    timer.current = setTimeout(() => {
      void Promise.resolve(enter(page, keyboard)).finally(() => {
        setSwelling(false)
      })
    }, SWELL_MS)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') keys.current = true
  }
  const swell: CSSProperties | undefined =
    swelling && !rects.inGate
      ? {
          transform: `scale(${String(scale)})`,
          transition: `transform ${String(SWELL_MS)}ms ease-out`,
        }
      : undefined
  return { controlRef, onClick, onKeyDown, swell }
}
