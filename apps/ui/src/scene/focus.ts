// The focus view's open and close (#392, #697; docs/design/desktop-console.md section 8): a
// console row asks for its portal's body and the same row closes it; the focus page's Escape and
// close control close it too. When Enter asked, the shell lets the body take the keyboard. The
// shell owns the window (scene.rs): one slot, its rect, and whether a keyboard-opened view may
// take the focus. Nothing here writes.
import { useEffect, useRef, useState } from 'react'
import { FOCUS_CHANNEL } from '../widget/focus.ts'

/**
 * Whether the open body (`open`, the shell's `focusOpen`) has painted in its window (ADR-0069):
 * its page says so on the focus channel once its heading is drawn, and again whenever the scene
 * asks. The body's window is clear over the console's surface, so until then the pane under it
 * shows a loading line; after, it shows nothing. A body opened again starts unpainted.
 */
export function useBodyPainted(open: string | null): boolean {
  const [at, setAt] = useState<{ open: string | null; painted: boolean }>({
    open,
    painted: false,
  })
  if (at.open !== open) setAt({ open, painted: false })
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined' || open === null) return
    const channel = new BroadcastChannel(FOCUS_CHANNEL)
    channel.onmessage = (e: MessageEvent) => {
      if ((e.data as { shown?: unknown } | null)?.shown !== open) return
      setAt((now) => (now.open === open ? { open, painted: true } : now))
    }
    channel.postMessage({ asked: open })
    return () => {
      channel.close()
    }
  }, [open])
  return open !== null && at.open === open && at.painted
}

/** The shell's focus command (main.tsx); a no-op or a plain window outside the app. */
export interface FocusShell {
  /** Opens a portal's focus view, or closes it (null); `keyboard` when Enter asked for it. */
  focus(plugin: string | null, keyboard?: boolean): void
}

/**
 * The focus view's open and close logic for the scene page. `open` is the portal the shell says
 * is open (its rects' `focusOpen`). Returns what a row's click calls.
 */
export function useFocusView(open: string | null, shell: FocusShell): (id: string) => void {
  const current = useRef(open)
  const lastInput = useRef<'keyboard' | 'pointer'>('pointer')

  useEffect(() => {
    current.current = open
  }, [open])

  // Which input asked: Enter on a row fires a click with no pointer before it.
  useEffect(() => {
    const key = () => {
      lastInput.current = 'keyboard'
    }
    const pointer = () => {
      lastInput.current = 'pointer'
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', pointer, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', pointer, true)
    }
  }, [])

  // The focus page's Escape and close control (widget/focus.ts).
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(FOCUS_CHANNEL)
    channel.onmessage = (e: MessageEvent) => {
      const close = (e.data as { close?: unknown } | null)?.close
      if (typeof close === 'string' && close === current.current) shell.focus(null)
    }
    return () => {
      channel.close()
    }
  }, [shell])

  return (id: string) => {
    if (current.current === id) {
      shell.focus(null)
      return
    }
    if (lastInput.current === 'keyboard') shell.focus(id, true)
    else shell.focus(id)
  }
}
