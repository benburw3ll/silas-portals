// The scene's focus view (#392, ADR-0030 decision 2; docs/design/desktop-scene.md sections 4
// and 8): the same widget page, loaded as widget.html#/<plugin>?view=focus in a window the shell
// places inside the gate's ring (`&place=ring`, #436), for a body too wide for it at the focus
// rect beside the gate, on the hub screen as the portal's page (`&place=page`, #468), under
// the glance slot it was opened from (`&place=slot`, #472), or in the console's pane
// (`&place=pane`, #699, docs/design/desktop-console.md section 8), or kept open beside the console
// (`&place=kept`, #700, section 9). The body shows expanded with
// a close control and the pop-out (or back) control in the frame's header; there is no compact
// line, no pin and no drag, and nothing here writes a setting.
import { GLANCE_VIEW_ID } from '@silas/sdk'
import {
  WidgetCloseContext,
  WidgetCompactContext,
  WidgetFamilyOverride,
  WidgetKeepContext,
  WidgetPageContext,
  type WidgetCompact,
  type WidgetKeep,
  type WidgetPage,
} from '@silas/ui'
import { isTauri } from '@tauri-apps/api/core'
import { createElement, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import plate from '../screen.module.css'
import { fitWindowTo, keepOpen, moveToPage } from '../shell.ts'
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

/** The ring's inside in logical px at a 620 px gate's 1.11 cap (layout.rs, inside_at_cap). */
export const RING_INSIDE = 495
/** The body's layout box in the ring, as a share of the inside's side (layout.rs, RING_BOX). */
export const RING_BOX = 0.7
/** The widest regular body, 340 px and the border: a ring's box narrower opens bodies in the
 * stage (layout.rs, RING_BODY), and a body measured wider moves there. */
export const RING_BODY_WIDTH = 342
/** What the ring's layout adds round a body's content width: the window's border. */
export const RING_CHROME_WIDTH = 2
/**
 * Dispatched on the page by the shell when it moves the body (scene.rs, tell_place), with the
 * new place as its detail: to the outside stage when it is too wide for the ring, and between
 * the ring and the hub screen when the frame's controls ask (#468).
 */
export const PLACE_EVENT = 'wb:focus-place'

/**
 * Where the focus view is: inside the ring (#436), in the outside stage, on the hub screen as the
 * portal's page (#468), under the glance slot it was opened from (#472), or in the console's
 * pane (#699); or kept open beside the console (#700), a window of its own.
 */
export type FocusPlace = 'ring' | 'stage' | 'page' | 'slot' | 'pane' | 'kept'

const isPlace = (v: unknown): v is FocusPlace =>
  v === 'ring' || v === 'stage' || v === 'page' || v === 'slot' || v === 'pane' || v === 'kept'

/** The console's pane at full width, in logical px (desktop-console.md section 5). */
export const PANE_WIDTH = 656

/** The widest column a body that lays nothing out for the page gets there, in logical px. */
export const PAGE_COLUMN = 720

/**
 * The widget and the view a widget page's hash names: `#/<plugin>`, `#/<plugin>?view=focus`, with
 * `&place=ring` when the shell opened the view inside the ring, `&place=page` on the hub screen,
 * `&place=slot` under a glance slot and `&place=pane` in the console's pane; `place` is null
 * outside the focus view.
 */
export function viewOf(hash: string): {
  plugin: string
  focus: boolean
  place: FocusPlace | null
  /** `?view=slot&card=<view>` (ADR-0032): the portal's card in a slot window; else null. */
  card: string | null
} {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?', 2)
  const q = new URLSearchParams(query)
  const focus = q.get('view') === 'focus'
  const asked = q.get('place')
  const place = !focus ? null : asked !== 'stage' && isPlace(asked) ? asked : 'stage'
  const named = q.get('view') === 'slot' ? (q.get('card') ?? '') : null
  // A view id as the SDK allows one (GLANCE_VIEW_ID); anything else names no card.
  const card = named === null ? null : GLANCE_VIEW_ID.test(named) ? named : ''
  return { plugin: path, focus, place, card }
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
 * let a keyboard-opened view take the focus). In the ring and on the page (focus.module.css) the
 * shell hears the body's own size and keeps the window its own; the same elements in every place
 * keep the body's state when it moves. Under a slot (#472) the window is an opaque plate the
 * body's own size, which the shell caps, and a body taller than the cap scrolls inside it. In the
 * console's pane (#699) the window is the pane's rect on the console's surface: no plate, the
 * body as wide as the pane and in the `console` family, scrolling inside it. The frame's pop-out
 * control asks the shell to move the body onto the hub screen as the portal's page, and its way
 * back ("Back to the ring", or "Back to the console" when it came from the pane) back
 * (WidgetPageContext, #468); outside the app the page moves itself.
 */
export function FocusChrome({
  plugin,
  root,
  place: opened = 'stage',
  children,
}: {
  plugin: string
  root: HTMLElement
  place?: FocusPlace
  children: ReactNode
}) {
  // Where the body is, and where it was before the page: the page's way back names it (#699),
  // since the shell says only the new place. Opened on the page, the way back is the ring's.
  const [{ place, before }, setAt] = useState<{ place: FocusPlace; before: FocusPlace }>({
    place: opened,
    before: opened === 'page' ? 'ring' : opened,
  })
  const setPlace = useCallback((next: FocusPlace) => {
    setAt((at) => ({ place: next, before: at.place === 'page' ? at.before : at.place }))
  }, [])
  const [measure, setMeasure] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    const moved = (e: Event) => {
      const detail: unknown = (e as CustomEvent<unknown>).detail
      if (isPlace(detail)) setPlace(detail)
    }
    window.addEventListener(PLACE_EVENT, moved)
    return () => {
      window.removeEventListener(PLACE_EVENT, moved)
    }
  }, [setPlace])
  // The ring's, the pane's and the page's window is the shell's size; the stage's is the page's,
  // as in a widget; under a slot the body's own size (its measure, not the scrolling plate). In
  // the ring and the pane the shell hears the measure's width and moves a wider body to the stage.
  useEffect(() => {
    const el = place === 'stage' ? root : measure
    return el === null ? undefined : fitWindowTo(el)
  }, [place, root, measure])
  const pageMoves = useMemo<WidgetPage>(() => {
    const move = (on: boolean) => () => {
      if (!moveToPage(on)) setPlace(on ? 'page' : before)
    }
    return place === 'page'
      ? {
          page: true,
          popIn: move(false),
          ...(before === 'pane' ? { back: 'Back to the console' } : {}),
        }
      : { page: false, popOut: move(true) }
  }, [place, before, setPlace])
  // A kept body has no close: the "Let go" control is its way out (#700).
  const kept = place === 'kept'
  const close = useMemo(
    () =>
      kept
        ? null
        : () => {
            closeFocus(plugin)
          },
    [plugin, kept],
  )
  // Keep open (#700): in the pane, to keep this body open beside the console; kept, to let it go.
  const keep = useMemo<WidgetKeep | null>(
    () =>
      place === 'pane' || kept
        ? {
            kept,
            onToggle: () => {
              keepOpen(!kept)
            },
          }
        : null,
    [place, kept],
  )
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A body that uses Escape itself (a draft's cancel, a field) keeps it, as in the widget.
      if (close === null) return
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
  const page = place === 'page'
  // Under a slot the window is the plate too (#472): opaque, the body scrolling under its header.
  const plated = page || place === 'slot'
  // A kept body has no page to move to: the shell refuses it (windows.rs, widget_page).
  const moves = kept ? { page: false } : pageMoves
  return createElement(
    WidgetCloseContext.Provider,
    { value: close },
    createElement(
      WidgetPageContext.Provider,
      { value: moves },
      createElement(
        WidgetKeepContext.Provider,
        { value: keep },
        createElement(
          'div',
          {
            className: plated ? `${styles.place} ${plate.plate}` : styles.place,
            'data-place': place,
          },
          createElement(
            'div',
            { className: plated ? `${styles.box} ${plate.scroll}` : styles.box },
            createElement(
              'div',
              { className: styles.measure, ref: setMeasure },
              // In the pane and kept open every frame takes the console's family (#693, #700);
              // elsewhere its own. The provider stays in every place, so a move keeps its state.
              createElement(
                WidgetFamilyOverride,
                { value: place === 'pane' || kept ? 'console' : null },
                createElement(WidgetCompactContext.Provider, { value: OPEN }, children),
              ),
            ),
          ),
        ),
      ),
    ),
  )
}
