// The desktop shell's side of a window (apps/desktop). A widget window is sized to its widget:
// the page measures itself and asks the shell to fit the window to it, so a widget never
// scrolls. Outside the app (dev in a browser, tests) there is no shell, and these do nothing.
import { invoke, isTauri } from '@tauri-apps/api/core'

/** Dispatched on window by the shell when it shows hidden widgets again, so they refetch. */
export const SHOWN_EVENT = 'wb:shown'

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
