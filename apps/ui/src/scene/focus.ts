// The orbs' focus view (#392; docs/design/desktop-scene.md section 8): a click or Enter on an orb
// opens its portal's body in the focus rect and the same orb closes it; under the home's
// `focus.open = hover` the mouse resting on an orb opens it and leaving both the orb and the
// focus window closes it. The page remembers which orb opened the view and, when the keyboard did,
// gives the keyboard back to that orb on close. The shell owns the window (scene.rs): one slot,
// its rect, and whether a keyboard-opened view may take the focus. Nothing here writes.
import { useCore } from '@silas/sdk/react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { z } from 'zod'
import { FOCUS_CHANNEL } from '../widget/focus.ts'

/** The mouse rests this long on an orb before its view opens (hover mode). */
export const HOVER_OPEN_MS = 600
/** The mouse is away from the orb and the focus window this long before the view closes. */
export const LEAVE_CLOSE_MS = 600
/** How often the page asks the shell whether the mouse is over the focus window. */
export const POINTER_POLL_MS = 200

/** The shell's focus commands (main.tsx); no-ops or a plain window outside the app. */
export interface FocusShell {
  /** Opens a portal's focus view, or closes it (null); `keyboard` when Enter asked for it. */
  focus(plugin: string | null, keyboard?: boolean): void
  /** Whether the mouse is over the open focus window; false without a shell. */
  overFocus?(): Promise<boolean>
}

const SCENE_PATH = '/v1/layout/scene'
const FocusSetting = z.object({
  scene: z.object({ focus: z.object({ open: z.enum(['hover', 'click']) }) }),
})

/** The orb buttons carry their portal's id. */
const ORB = 'button[data-portal]'
const orbOf = (target: EventTarget | null): string | null =>
  target instanceof Element ? (target.closest<HTMLElement>(ORB)?.dataset.portal ?? null) : null

function orbButton(id: string): HTMLElement | null {
  for (const b of document.querySelectorAll<HTMLElement>(ORB)) {
    if (b.dataset.portal === id) return b
  }
  return null
}

/**
 * The focus view's open and close logic for the scene page. `open` is the portal the shell says
 * is open (its rects' `focusOpen`). Returns what an orb's click calls.
 */
export function useFocusView(
  open: string | null,
  shell: FocusShell,
  /** The open body was not opened from an orb (one under its slot, #472): hover never closes it. */
  kept = false,
): (id: string) => void {
  const client = useCore()
  // Its own key under the scene's, so core.sceneChanged refreshes it with the belt (data.ts).
  const setting = useQuery({
    queryKey: ['scene', SCENE_PATH, 'focus'],
    queryFn: () => client.request('GET', SCENE_PATH, FocusSetting),
  })
  const hover = setting.data?.scene.focus.open === 'hover'

  const current = useRef(open)
  const opener = useRef<{ id: string; keyboard: boolean } | null>(null)
  const lastInput = useRef<'keyboard' | 'pointer'>('pointer')
  /** The orb the mouse is on (hover mode). */
  const over = useRef<string | null>(null)

  // Closed: the keyboard goes back to the orb that opened it, when the keyboard did.
  useEffect(() => {
    const was = current.current
    current.current = open
    if (was !== null && open === null) {
      if (opener.current?.id === was && opener.current.keyboard) orbButton(was)?.focus()
      opener.current = null
    }
  }, [open])

  // Which input asked: Enter on an orb fires a click with no pointer before it.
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

  // Hover mode: which orb the mouse is on, and the open after the rest.
  useEffect(() => {
    if (!hover) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const enter = (e: MouseEvent) => {
      const id = orbOf(e.target)
      if (id === null || id === over.current) return
      over.current = id
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (current.current === id) return
        opener.current = { id, keyboard: false }
        shell.focus(id)
      }, HOVER_OPEN_MS)
    }
    const leave = (e: MouseEvent) => {
      const id = orbOf(e.target)
      if (id === null || orbOf(e.relatedTarget) === id) return
      over.current = null
      clearTimeout(timer)
    }
    document.addEventListener('mouseover', enter)
    document.addEventListener('mouseout', leave)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mouseover', enter)
      document.removeEventListener('mouseout', leave)
    }
  }, [hover, shell])

  // Hover mode, a view open (not one the keyboard opened): closed once the mouse has been off the
  // orb and the focus window for the delay.
  useEffect(() => {
    if (!hover || open === null || kept || opener.current?.keyboard === true) return
    let away = 0
    let asking = false
    const tick = setInterval(() => {
      if (asking) return
      asking = true
      void (shell.overFocus?.() ?? Promise.resolve(false)).then((onWindow) => {
        asking = false
        if (over.current === open || onWindow) away = 0
        else away += POINTER_POLL_MS
        if (away >= LEAVE_CLOSE_MS && current.current === open) {
          clearInterval(tick)
          shell.focus(null)
        }
      })
    }, POINTER_POLL_MS)
    return () => {
      clearInterval(tick)
    }
  }, [hover, open, kept, shell])

  return (id: string) => {
    if (current.current === id) {
      shell.focus(null)
      return
    }
    const keyboard = lastInput.current === 'keyboard'
    opener.current = { id, keyboard }
    if (keyboard) shell.focus(id, true)
    else shell.focus(id)
  }
}
