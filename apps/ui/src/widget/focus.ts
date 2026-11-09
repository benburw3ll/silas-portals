// The scene's focus view (#392, ADR-0030 decision 2; docs/design/desktop-scene.md sections 4
// and 8): the same widget page, loaded as widget.html#/<plugin>?view=focus in a window the shell
// places inside the gate's ring (`&place=ring`, #436) or, for a body too wide for it, at the focus
// rect beside the gate. The body shows expanded with a close control in the frame's header;
// there is no compact line, no pin and no drag, and nothing here writes a setting.
import { WidgetCloseContext, WidgetCompactContext, type WidgetCompact } from '@silas/ui'
import { isTauri } from '@tauri-apps/api/core'
import { createElement, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fitWindowTo } from '../shell.ts'
import styles from './focus.module.css'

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

/**
 * The ring's inside at the cap in logical px, for the drawn 620 px gate at its 1.11 cap: 0.72 of
 * the entered diameter (layout.rs, inside_at_cap). The shell sends the real one as the window.
 */
export const RING_INSIDE = 495
/** The body's layout box in the ring, as a share of the inside's side (layout.rs, RING_BOX). */
export const RING_BOX = 0.7
/**
 * The narrowest body in the ring: 340 px of content and the window's border, as the ring lays
 * the frame out (focus.module.css). The shell opens a body in the stage when the ring's box is
 * narrower (layout.rs, RING_BODY), and moves one there that measures wider.
 */
export const RING_BODY_WIDTH = 342
/** What the ring's layout adds round a body's content width: the window's border. */
export const RING_CHROME_WIDTH = 2
/** Dispatched on the page by the shell when it moves the body to the outside stage (scene.rs). */
export const STAGE_EVENT = 'wb:focus-stage'

/**
 * The widget and the view a widget page's hash names: `#/<plugin>`, `#/<plugin>?view=focus`, and
 * `&place=ring` when the shell opened the view inside the ring.
 */
export function viewOf(hash: string): { plugin: string; focus: boolean; ring: boolean } {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?', 2)
  const q = new URLSearchParams(query)
  const focus = q.get('view') === 'focus'
  return { plugin: path, focus, ring: focus && q.get('place') === 'ring' }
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
 * let a keyboard-opened view take the focus). In the ring the body sits in a box inscribed in the
 * ring's circle, one column with the header at the top and the rest scrolling, and the shell hears
 * the body's own size, so a wider one goes to the stage; the stage is the page as before. The
 * same elements in both, so the body keeps its state when it moves.
 */
export function FocusChrome({
  plugin,
  root,
  ring: inRing = false,
  children,
}: {
  plugin: string
  root: HTMLElement
  ring?: boolean
  children: ReactNode
}) {
  const [ring, setRing] = useState(inRing)
  const measure = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const stage = () => {
      setRing(false)
    }
    window.addEventListener(STAGE_EVENT, stage)
    return () => {
      window.removeEventListener(STAGE_EVENT, stage)
    }
  }, [])
  // The ring's window is the shell's size; the stage's is the page's, as in a widget.
  useEffect(() => {
    const el = ring ? measure.current : root
    return el === null ? undefined : fitWindowTo(el)
  }, [ring, root])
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
  const place = ring ? 'ring' : 'stage'
  return createElement(
    WidgetCloseContext.Provider,
    { value: close },
    createElement(
      'div',
      { className: styles.place, 'data-place': place },
      createElement(
        'div',
        { className: styles.box },
        createElement(
          'div',
          { className: styles.measure, ref: measure },
          createElement(WidgetCompactContext.Provider, { value: OPEN }, children),
        ),
      ),
    ),
  )
}
