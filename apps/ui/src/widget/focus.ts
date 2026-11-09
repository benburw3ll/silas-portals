// The scene's focus view (#392, ADR-0030 decision 2; docs/design/desktop-scene.md sections 4
// and 8): the same widget page, loaded as widget.html#/<plugin>?view=focus in a window the shell
// places at the focus rect. The body shows expanded with a close control in the frame's header;
// there is no compact line, no pin and no drag, and nothing here writes a setting.
import { WidgetCloseContext, WidgetCompactContext, type WidgetCompact } from '@silas/ui'
import { isTauri } from '@tauri-apps/api/core'
import { createElement, useEffect, useMemo, type ReactNode } from 'react'

/**
 * The focus rect's size in logical px: the window the shell caps a focus view to. It holds the
 * widest body (the ring portal's live view, 640 px of content) with the frame's padding, and is
 * the smaller of the designer's two layouts; focus.test.tsx fails if a body grows past it.
 */
export const FOCUS_SIZE = { width: 720, height: 644 } as const
/** The designer's two layouts for the focus stage (2026-11-08), in logical px. */
export const DESIGNED_FOCUS = [
  { width: 720, height: 644 },
  { width: 800, height: 672 },
] as const
/** What the frame adds round a body's content width: its shadow room and the window's padding. */
export const FRAME_CHROME_WIDTH = 2 * 14 + 2 * 16
/**
 * The scene page hears the focus page's close here: every window shares one WebView2 profile
 * (windows.rs, the data directory) and the page's origin, so no shell command is needed for it.
 */
export const FOCUS_CHANNEL = 'silas-focus'

/** The widget and the view a widget page's hash names: `#/<plugin>` or `#/<plugin>?view=focus`. */
export function viewOf(hash: string): { plugin: string; focus: boolean } {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?', 2)
  return { plugin: path, focus: new URLSearchParams(query).get('view') === 'focus' }
}

/**
 * Asks the scene to close this focus view. Outside the app the scene opened it as a window of
 * its own, which closes itself.
 */
export function closeFocus(plugin: string): void {
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(FOCUS_CHANNEL)
    channel.postMessage({ close: plugin })
    channel.close()
  }
  if (!isTauri()) window.close()
}

const editing = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)

/** Always the body: no saved choice is read, so opening and closing changes no setting. */
const OPEN: WidgetCompact = {
  setting: 'off',
  defaultOn: false,
  expanded: true,
  reducedMotion: true,
}

/**
 * The focus view's chrome: the body expanded, a close control in every frame's header, Escape
 * bound, and the keyboard on the body's heading once it renders (it matters only when the shell
 * let a keyboard-opened view take the focus).
 */
export function FocusChrome({
  plugin,
  root,
  children,
}: {
  plugin: string
  root: HTMLElement
  children: ReactNode
}) {
  const close = useMemo(
    () => () => {
      closeFocus(plugin)
    },
    [plugin],
  )
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A body that uses Escape itself (a draft's cancel, a field) keeps it, as in the widget.
      if (e.key === 'Escape' && !e.defaultPrevented && !editing(e.target)) {
        e.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [close])
  useEffect(() => {
    const heading = () => {
      const h = root.querySelector<HTMLElement>('section h1')
      if (h === null) return false
      h.tabIndex = -1
      h.focus()
      return true
    }
    if (heading()) return
    const watch = new MutationObserver(() => {
      if (heading()) watch.disconnect()
    })
    watch.observe(root, { childList: true, subtree: true })
    return () => {
      watch.disconnect()
    }
  }, [root])
  return createElement(
    WidgetCloseContext.Provider,
    { value: close },
    createElement(WidgetCompactContext.Provider, { value: OPEN }, children),
  )
}
