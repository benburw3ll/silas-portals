// The desktop shell's side of a window (apps/desktop). The page measures its body and tells the
// shell (`widget_fit`): under a slot the window takes the body's size; in the console the window is
// the pane, and a body wider than it scrolls sideways inside it (ADR-0069). Only a kept body's
// window is ever unlocked and dragged (ADR-0046; ADR-0039 took that from every other window), and
// its saved place is the shell's to send to core. Outside the app (dev in a browser, tests) there
// is no shell, and these do nothing.
import { invoke, isTauri } from '@tauri-apps/api/core'

/**
 * Whether a shell answers this window. A plain browser has none; neither has a page core served to
 * another device (#99), where the Mac app's web view may hold Tauri's IPC but refuses every
 * command of the hub's shell: after the first refusal of that kind, the page acts as if no shell
 * were there, never as an error.
 */
let refused = false

export const inShell = (): boolean => isTauri() && !refused

/** Notes a command no shell here knows or allows (Tauri's "not found" or "not allowed"). */
export function noteRefusal(err: unknown): void {
  const text = err instanceof Error ? err.message : String(err)
  if (/not (found|allowed)/i.test(text)) refused = true
}

/** Dispatched on window by the shell when it shows hidden windows again, so they refetch. */
export const SHOWN_EVENT = 'wb:shown'

/**
 * Dispatched on window by the shell just before the hotkey hides its windows: a raw hide doesn't
 * tell WebView2, so `visibilitychange` may never fire. Ring's live view ends on it.
 */
export const HIDDEN_EVENT = 'wb:hidden'

/**
 * The body's Expand control (ADR-0069 decision 2): asks the shell to grow the console round this
 * focus view (`on`), or to shrink it back. The window stays the same, never reloaded, so the body
 * keeps its state; the shell answers with the new place (widget/focus.ts, PLACE_EVENT). Outside
 * the app there is no shell, nor where the shell refuses the command (#99): `moveSelf` moves the
 * page itself, at once or after the refusal.
 */
export function moveToPage(on: boolean, moveSelf: () => void): void {
  if (!inShell()) {
    moveSelf()
    return
  }
  invoke('widget_page', { on }).catch((err: unknown) => {
    noteRefusal(err)
    console.error('The shell could not grow or shrink the console', err)
    if (!inShell()) moveSelf()
  })
}

/**
 * The body's "Keep open" control (#700): asks the shell to keep this window's own portal open
 * beside the console, or to let it go. The shell refuses outside the console, from a plain widget
 * and at four (core holds the cap); the refusal is logged. Outside the app there is no shell.
 */
export function keepOpen(kept: boolean): void {
  if (!inShell()) return
  invoke('widget_keep', { kept }).catch((err: unknown) => {
    noteRefusal(err)
    console.error('The shell could not keep this body open', err)
  })
}

/**
 * A kept body's lock (ADR-0046): unlocked (`false`), the shell lets its window be dragged; locked
 * again (`true`), it saves where the window is in core, where it stays across restarts. The shell
 * refuses it from any window but a kept body's; the refusal is logged.
 */
export function lockKept(locked: boolean): void {
  if (!inShell()) return
  invoke('widget_lock', { locked }).catch((err: unknown) => {
    noteRefusal(err)
    console.error('The shell could not lock or unlock this body', err)
  })
}

/** A press on an unlocked kept body's header: the shell drags its window with the pointer. */
export function dragKept(): void {
  if (!inShell()) return
  invoke('widget_drag').catch((err: unknown) => {
    noteRefusal(err)
    console.error('The shell could not move this body', err)
  })
}

/** "Put back": the shell returns a kept body to its own place and forgets the saved one. */
export function unplaceKept(): void {
  if (!inShell()) return
  invoke('widget_unplace').catch((err: unknown) => {
    noteRefusal(err)
    console.error('The shell could not put this body back', err)
  })
}

/**
 * Tells the shell the size of `el` in CSS pixels, the logical pixels the shell places windows in
 * (never the device's: the shell scales them), rounded up, whenever it changes, with the width of
 * the viewport it was measured in, as it is (a pane at 150% is 655.33 px wide). The shell sizes
 * the window to it or, in the console, logs a body wider than both that viewport and its pane;
 * there the measure is the content's own narrowest width, even while it scrolls sideways.
 * Returns a function that stops.
 */
export function fitWindowTo(el: HTMLElement): () => void {
  if (!inShell()) {
    return () => {
      // Outside the app nothing was started, so there's nothing to stop.
    }
  }
  let last = ''
  const fit = () => {
    const rect = el.getBoundingClientRect()
    const size = { width: Math.ceil(rect.width), height: Math.ceil(rect.height) }
    const viewport = document.documentElement.getBoundingClientRect().width
    const key = `${String(size.width)}x${String(size.height)} in ${String(viewport)}`
    // Nothing rendered yet, or nothing changed.
    if (size.width === 0 || size.height === 0 || key === last) return
    last = key
    invoke('widget_fit', { ...size, viewport }).catch((err: unknown) => {
      noteRefusal(err)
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
  if (!inShell()) return
  invoke('slot_expand').catch((err: unknown) => {
    noteRefusal(err)
    console.error('The shell could not open this portal below its slot', err)
  })
}
