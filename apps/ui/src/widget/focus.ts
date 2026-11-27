// The scene's focus view (#392, ADR-0030 decision 2, ADR-0039, ADR-0069): the same widget page,
// loaded as widget.html#/<plugin>?view=focus in a window the shell places in the console's pane
// (`&place=pane`, #699, docs/design/desktop-console.md section 8), in the console grown round it
// (`&place=grown`, ADR-0069 decision 2), under the glance slot it was opened from before the
// console is placed (`&place=slot`, #472), or kept open beside the console (`&place=kept`, #700,
// section 9). The body shows expanded with a close control and, when growing would change the
// console's shape, the Expand control (Shrink while grown) in the frame's header; there is no
// compact line and no pin. Only a kept body has a lock, whose unlocking lets its header drag the
// window (ADR-0046); the shell saves where it is locked again, and nothing here writes a setting.
// A body never leaves the console because of its width (ADR-0069 decision 1): one wider than its
// window scrolls sideways inside it.
import { GLANCE_VIEW_ID, SIZES_WIDE } from '@silas/sdk'
import {
  WidgetCloseContext,
  WidgetFamilyOverride,
  WidgetKeepContext,
  WidgetPageContext,
  type WidgetKeep,
  type WidgetPage,
} from '@silas/ui'
import { isTauri } from '@tauri-apps/api/core'
import { createElement, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import plate from '../screen.module.css'
import { dragKept, fitWindowTo, keepOpen, lockKept, moveToPage, unplaceKept } from '../shell.ts'
import styles from './focus.module.css'

/**
 * The scene page hears the focus page here: its close, and that its body has painted (the scene
 * draws a loading line under the clear window until it has). Every window shares one WebView2
 * profile (windows.rs, the data directory) and the page's origin, so no shell command is needed.
 */
export const FOCUS_CHANNEL = 'silas-focus'

/**
 * Dispatched on the page by the shell when it moves the body (scene.rs, tell_place), with the
 * new place as its detail: from the pane to the grown console and back when the frame's Expand
 * control asks (ADR-0069), or kept open and let go (#700).
 */
export const PLACE_EVENT = 'wb:focus-place'

/**
 * Where the focus view is: in the console's pane (#699), in the console grown round it
 * (ADR-0069), kept open beside the console (#700), or under the glance slot it was opened from
 * before the console is placed (#472).
 */
export type FocusPlace = 'pane' | 'grown' | 'kept' | 'slot'

const isPlace = (v: unknown): v is FocusPlace =>
  v === 'pane' || v === 'grown' || v === 'kept' || v === 'slot'

/**
 * The console's pane at full width, in logical px: desktop-console.md section 5's 656 less the
 * panel's 1 px border on its right, as the shell places it (layout.rs, `console::BORDER`).
 */
export const PANE_WIDTH = 655

/** A portal's manifest `sizes.wide` (ADR-0069 decision 6): the pane it asks for, grown. */
export interface WideSize {
  width: number
  height: number
}

/**
 * Whether Expand would change the console's shape: the portal's `sizes.wide` is wider or taller
 * than the open console's pane, the 656 by 632 a manifest's `wide` starts from (SIZES_WIDE.least,
 * desktop-console.md section 5). The shell grows the console to whole grid columns holding the
 * rail and that width, and its body to that height, so a `wide` no larger grows nothing, and the
 * frame offers no control that does nothing. A portal with no sizes grows nothing either. The
 * pane's known full size, not the window's own: on a short or narrow work area the shell may have
 * less room to grow into, which only it knows.
 */
export function expands(wide: WideSize | undefined): boolean {
  if (wide === undefined) return false
  const pane = SIZES_WIDE.least
  return wide.width > pane.width || wide.height > pane.height
}

/**
 * The widget and the view a widget page's hash names: `#/<plugin>`, `#/<plugin>?view=focus`, with
 * `&place=pane` in the console's pane, `&place=grown` in the grown console, `&place=kept` kept
 * open and `&place=slot` under a glance slot; any other place, or none (the stage, the page and
 * the ring are gone), is the pane. `place` is null outside the focus view.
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
  const place = !focus ? null : isPlace(asked) ? asked : 'pane'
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

/**
 * Tells the scene, once the body's heading is drawn in `root`, that it has painted, and again
 * whenever the scene asks (a scene page that loaded after it). Returns a function that stops.
 */
function sayPainted(plugin: string, root: HTMLElement): () => void {
  if (typeof BroadcastChannel === 'undefined') {
    return () => {
      // No channel, so the scene never heard of this body: nothing to stop.
    }
  }
  const channel = new BroadcastChannel(FOCUS_CHANNEL)
  let painted = false
  const say = () => {
    if (painted) channel.postMessage({ shown: plugin })
  }
  channel.onmessage = (e: MessageEvent) => {
    if ((e.data as { asked?: unknown } | null)?.asked === plugin) say()
  }
  const drawn = () => {
    if (root.querySelector('section h1') === null) return false
    painted = true
    say()
    return true
  }
  const watch = new MutationObserver(() => {
    if (drawn()) watch.disconnect()
  })
  if (!drawn()) watch.observe(root, { childList: true, subtree: true })
  return () => {
    watch.disconnect()
    channel.close()
  }
}

const editing = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)

/**
 * The focus view's chrome: the body whole, a close control in every frame's header, Escape
 * bound, and the keyboard on the body's heading once it renders (it matters only when the shell
 * let a keyboard-opened view take the focus). The same elements in every place keep the body's
 * state when it moves. In the console's pane (#699) and the grown console (ADR-0069) the window is
 * the pane's rect on the console's surface: no plate, the body as wide as the pane and in the
 * `console` family, scrolling inside it, sideways too when its content is wider; grown, it lays
 * out wide (`useWidgetPage().page`). The frame's Expand control asks the shell to grow the console
 * round the body, and pressed again (Shrink) to shrink it back; outside the app the page moves
 * itself. It is offered in the pane only when the portal's `wide` would grow the console
 * (`expands`); a body already grown always keeps Shrink. Under a slot (#472) the window is an
 * opaque plate the body's own size, which the shell caps. Kept open (#700), the body fills its
 * window's width.
 */
export function FocusChrome({
  plugin,
  root,
  place: opened = 'pane',
  wide,
  children,
}: {
  plugin: string
  root: HTMLElement
  place?: FocusPlace
  /** The portal's manifest `sizes.wide` (WIDE in widgets.gen.ts); none offers no Expand. */
  wide?: WideSize | undefined
  children: ReactNode
}) {
  const [place, setAt] = useState<FocusPlace>(opened)
  // A kept body's lock (ADR-0046): the page's own state, locked at the start, as the shell starts
  // every window locked. A body that stops being kept forgets it.
  const [locked, setLocked] = useState(true)
  const setPlace = useCallback((next: FocusPlace) => {
    setAt(next)
    if (next !== 'kept') setLocked(true)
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
  // The shell hears the body's size in logical (CSS) px: in the pane and grown the content's own
  // width when it is wider than the window (it logs it: the window stays), and its height; under
  // a slot the body's own size, which it caps; kept, the height its columns hold.
  useEffect(() => (measure === null ? undefined : fitWindowTo(measure)), [measure])
  const inConsole = place === 'pane' || place === 'grown'
  // The scene shows a loading line under the clear window until the body has painted.
  useEffect(() => (inConsole ? sayPainted(plugin, root) : undefined), [inConsole, plugin, root])
  // Expand grows the console round the body, and Shrink sinks it back (ADR-0069); the same
  // window, never reloaded. Outside the app there is no shell: the page moves itself. Expand only
  // where growing changes the console's shape; grown, the way back always stays.
  const grows = expands(wide)
  const moves = useMemo<WidgetPage>(() => {
    const move = (grow: boolean) => () => {
      if (!moveToPage(grow)) setPlace(grow ? 'grown' : 'pane')
    }
    if (place === 'grown') return { page: true, popIn: move(false), back: 'Shrink' }
    if (place === 'pane' && grows) return { page: false, popOut: move(true) }
    // A body whose `wide` is the pane's own, a kept body and one under a slot: nothing to grow.
    return { page: false }
  }, [place, setPlace, grows])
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
  // Keep open (#700): in the pane, to keep this body open beside the console; kept, to let it go,
  // and its lock (ADR-0046): unlocked, the header drags the window and "Put back" shows.
  const keep = useMemo<WidgetKeep | null>(
    () =>
      place === 'pane' || kept
        ? {
            kept,
            onToggle: () => {
              keepOpen(!kept)
            },
            lock: kept
              ? {
                  locked,
                  onToggle: () => {
                    lockKept(!locked)
                    setLocked(!locked)
                  },
                  onDrag: dragKept,
                  // The shell locks the body as it forgets its place (ADR-0046): so does the page.
                  onPutBack: () => {
                    unplaceKept()
                    setLocked(true)
                  },
                }
              : undefined,
          }
        : null,
    [place, kept, locked],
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
  // Under a slot the window is an opaque plate (#472), the body scrolling under its header.
  const plated = place === 'slot'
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
              // In the console and kept open every frame takes the console's family (#693, #700,
              // ADR-0069); under a slot its own. The provider stays in every place, so a move
              // keeps its state.
              createElement(
                WidgetFamilyOverride,
                { value: place === 'slot' ? null : 'console' },
                children,
              ),
            ),
          ),
        ),
      ),
    ),
  )
}
