// The desktop shell's side of a window (apps/desktop). A body's window is sized to its body: the
// page measures itself and asks the shell to fit the window to it (`widget_fit`), so a body never
// scrolls sideways. Only a kept body's window is ever unlocked and dragged (ADR-0046; ADR-0039
// took that from every other window), and its saved place is the shell's to send to core. Outside
// the app (dev in a browser, tests) there is no shell, and these do nothing.
import { invoke, isTauri } from '@tauri-apps/api/core'

/** Dispatched on window by the shell when it shows hidden windows again, so they refetch. */
export const SHOWN_EVENT = 'wb:shown'

/**
 * Asks the shell to move this focus view onto the hub screen as the portal's page (`on`), or back
 * where it came from (#468); the shell answers with the new place (widget/focus.ts, PLACE_EVENT).
 * Whether a shell took the request: outside the app there is none, and the page moves itself.
 */
export function moveToPage(on: boolean): boolean {
  if (!isTauri()) return false
  invoke('widget_page', { on }).catch((err: unknown) => {
    console.error('The shell could not move this view', err)
  })
  return true
}

/**
 * The body's "Keep open" control (#700): asks the shell to keep this window's own portal open
 * beside the console, or to let it go. The shell refuses outside the console, from a plain widget
 * and at four (core holds the cap); the refusal is logged. Outside the app there is no shell.
 */
export function keepOpen(kept: boolean): void {
  if (!isTauri()) return
  invoke('widget_keep', { kept }).catch((err: unknown) => {
    console.error('The shell could not keep this body open', err)
  })
}

/**
 * A kept body's lock (ADR-0046): unlocked (`false`), the shell lets its window be dragged; locked
 * again (`true`), it saves where the window is in core, where it stays across restarts. The shell
 * refuses it from any window but a kept body's; the refusal is logged.
 */
export function lockKept(locked: boolean): void {
  if (!isTauri()) return
  invoke('widget_lock', { locked }).catch((err: unknown) => {
    console.error('The shell could not lock or unlock this body', err)
  })
}

/** A press on an unlocked kept body's header: the shell drags its window with the pointer. */
export function dragKept(): void {
  if (!isTauri()) return
  invoke('widget_drag').catch((err: unknown) => {
    console.error('The shell could not move this body', err)
  })
}

/** "Put back": the shell returns a kept body to its own place and forgets the saved one. */
export function unplaceKept(): void {
  if (!isTauri()) return
  invoke('widget_unplace').catch((err: unknown) => {
    console.error('The shell could not put this body back', err)
  })
}

/** Keeps the widget window the size of `el`, in CSS pixels. Returns a function that stops. */
export function fitWindowTo(el: HTMLElement): () => void {
  if (!isTauri()) {
    return () => {
      // Outside the app nothing was started, so there's nothing to stop.
    }
  }
  let last = ''
  const fit = () => {
    const rect = el.getBoundingClientRect()
    const size = { width: Math.ceil(rect.width), height: Math.ceil(rect.height) }
    const key = `${String(size.width)}x${String(size.height)}`
    // Nothing rendered yet, or nothing changed.
    if (size.width === 0 || size.height === 0 || key === last) return
    last = key
    invoke('widget_fit', size).catch((err: unknown) => {
      console.error('The shell could not fit this window', err)
    })
  }
  const observer = new ResizeObserver(fit)
  observer.observe(el)
  return () => {
    observer.disconnect()
  }
}

/**
 * A card slot's "open below" (ADR-0032): the shell opens this portal's body under the calling slot
 * window's own slot, which it reads from the window's label, never from the page. Outside the app
 * there is no slot, and nothing happens.
 */
export function expandSlot(): void {
  if (!isTauri()) return
  invoke('slot_expand').catch((err: unknown) => {
    console.error('The shell could not open this portal below its slot', err)
  })
}
