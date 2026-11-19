// The desktop shell's side of a window (apps/desktop). A widget window is sized to its widget:
// the page measures itself and asks the shell to fit the window to it, so a widget never
// scrolls. The shell also says whether the widget can be dragged (edit mode, its lock), and runs
// the drag. Outside the app (dev in a browser, tests) there is no shell, and these do nothing.
import { invoke, isTauri } from '@tauri-apps/api/core'

/** Dispatched on window by the shell when it shows hidden widgets again, so they refetch. */
export const SHOWN_EVENT = 'wb:shown'
/** Dispatched on window by the shell when edit mode or this widget's lock changes. */
export const LAYOUT_EVENT = 'wb:layout'

export interface WindowLayout {
  /** Edit mode (the tray's "Arrange widgets"). */
  editing: boolean
  locked: boolean
}

const isLayout = (v: unknown): v is WindowLayout =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as WindowLayout).editing === 'boolean' &&
  typeof (v as WindowLayout).locked === 'boolean'

/** Calls `onChange` with edit mode and this widget's lock, now and on every change. */
export function watchLayout(onChange: (layout: WindowLayout) => void): () => void {
  if (!isTauri()) {
    return () => {
      // Outside the app nothing was started, so there's nothing to stop.
    }
  }
  let heard = false
  const listener = (e: Event) => {
    const detail: unknown = (e as CustomEvent<unknown>).detail
    if (!isLayout(detail)) return
    heard = true
    onChange(detail)
  }
  window.addEventListener(LAYOUT_EVENT, listener)
  invoke<unknown>('widget_layout').then(
    (layout) => {
      // A change the shell sent meanwhile is newer than this answer.
      if (!heard && isLayout(layout)) onChange(layout)
    },
    (err: unknown) => {
      console.error('The shell could not say whether this widget can move', err)
    },
  )
  return () => {
    window.removeEventListener(LAYOUT_EVENT, listener)
  }
}

/** Locks or unlocks this widget; the shell saves it and sends the new state (LAYOUT_EVENT). */
export function setLocked(locked: boolean): void {
  invoke('widget_lock', { locked }).catch((err: unknown) => {
    console.error('The shell could not change this widget’s lock', err)
  })
}

/** Starts dragging this widget's window; call it on mouse down. The shell refuses if locked. */
export function startDrag(): void {
  invoke('widget_drag').catch((err: unknown) => {
    console.error('The shell could not start dragging this widget', err)
  })
}

/**
 * Asks the shell to move this focus view onto the hub screen as the portal's page (`on`), or back
 * into the ring (#468); the shell answers with the new place (widget/focus.ts, PLACE_EVENT).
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
