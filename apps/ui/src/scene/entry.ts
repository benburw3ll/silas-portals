// The gate's entry (#393; ADR-0031; docs/design/desktop-scene.md section 7): the entry control
// asks the shell to open the hub's own window on the hub screen, a rectangle beside the gate; the
// control again leaves. The ring does not swell for the hub (only a body in the ring swells it,
// #436). Entered from the keyboard, the hub window takes it; on the way back the focus returns to
// the gate's control.
import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'

export interface Entry {
  /** The gate's entry control, which gets the focus back after a keyboard entry. */
  controlRef: RefObject<HTMLButtonElement | null>
  /** The control's click: opens the hub screen, or leaves it while it is open. */
  onClick: () => void
  /** Enter and Space on the control: the next click came from the keyboard. */
  onKeyDown: (e: KeyboardEvent) => void
}

/** The entry control's behaviour. `enter(page, keyboard)` asks the shell (null leaves). */
export function useEntry(
  hubOpen: boolean,
  page: string,
  enter: (page: string | null, keyboard: boolean) => unknown,
): Entry {
  const controlRef = useRef<HTMLButtonElement>(null)
  const keys = useRef(false)
  const byKeys = useRef(false)
  const wasOpen = useRef(hubOpen)
  // An entry on its way: a second click before the shell answers opens no second hub (and no
  // second admin token). The shell's answer, or its refusal, ends it.
  const entering = useRef(false)

  // Back from the hub: the keyboard's focus is on the control that entered.
  useEffect(() => {
    if (wasOpen.current && !hubOpen && byKeys.current) {
      byKeys.current = false
      controlRef.current?.focus()
    }
    wasOpen.current = hubOpen
  }, [hubOpen])

  const onClick = () => {
    const keyboard = keys.current
    keys.current = false
    if (hubOpen) {
      enter(null, keyboard)
      return
    }
    if (entering.current) return
    entering.current = true
    byKeys.current = keyboard
    void Promise.resolve(enter(page, keyboard)).finally(() => {
      entering.current = false
    })
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') keys.current = true
  }
  return { controlRef, onClick, onKeyDown }
}
