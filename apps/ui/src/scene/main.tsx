// The scene window's page (scene.html, ADR-0030). The shell computes where everything goes
// (apps/desktop/src-tauri/src/layout.rs) and hands the rects over through scene_rects and the
// wb:scene event; Scene.tsx draws the gate, the belt and the collection there (#390). Its reads
// are the scene token's: /v1/plugins, /v1/layout/scene and the glance routes (data.ts). Outside
// the app (dev in a browser, the e2e) there is no shell: the page places itself (fallbackRects)
// and the shell's commands do nothing.
import '@silas/ui/styles.css'
import { useCore } from '@silas/sdk/react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { z } from 'zod'
import { Booted } from '../Booted.tsx'
import { SCENE_CHANGED } from './data.ts'
import { Scene, type Rects, type SceneShell } from './Scene.tsx'

/** Dispatched on window by the shell with new rects when it places the scene again. */
const RECTS_EVENT = 'wb:scene'

const Box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
const RectsAnswer = z.object({
  gate: Box,
  entered: Box,
  orbs: z.array(Box),
  labels: z.array(Box).optional(),
  slots: z.array(Box),
  focusOpen: z.string().nullable(),
  focusInRing: z.boolean().optional(),
  focusPlace: z.string().nullable().optional(),
  focusSlot: z.number().int().nullable().optional(),
  focusFromSlot: z.boolean().optional(),
  hubOpen: z.boolean(),
  collection: Box.optional(),
  collectionOpen: z.boolean().optional(),
})

/** A shell command; outside the app there is no shell, and it does nothing. */
function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauri()) return Promise.resolve(null)
  return invoke<T>(cmd, args).catch((err: unknown) => {
    console.error(`The shell refused ${cmd}`, err)
    return null
  })
}

/**
 * Outside the app, the focus view's page in a window of its own (dev and the e2e, #392), laid
 * out for the ring as the shell opens it (#436).
 */
let page: Window | null = null
/** Outside the app, the hub screen's page in a window of its own (#393). */
let hubWindow: Window | null = null

const shell: SceneShell = {
  focus: (plugin, keyboard = false) => {
    if (!isTauri()) {
      page?.close()
      page =
        plugin === null
          ? null
          : window.open(
              `widget.html#/${encodeURIComponent(plugin)}?view=focus&place=ring`,
              'focus-view',
            )
      return
    }
    void ask('scene_focus', { plugin, keyboard })
  },
  overFocus: () => ask<boolean>('scene_pointer').then((over) => over === true),
  enter: (hubPage, keyboard = false) => {
    // Outside the app, the hub screen's page in a window of its own (dev and the e2e, #393).
    if (!isTauri()) {
      hubWindow?.close()
      hubWindow =
        hubPage === null
          ? null
          : window.open(`hub.html#/${encodeURIComponent(hubPage)}?scene=1`, 'hub-gate')
      return
    }
    return ask('scene_enter', { page: hubPage, keyboard })
  },
  // Under a slot (#472): outside the app, the body's page in the focus view's own window.
  slotFocus: (plugin, slot) => {
    if (!isTauri()) {
      page?.close()
      page =
        plugin === null
          ? null
          : window.open(
              `widget.html#/${encodeURIComponent(plugin)}?view=focus&place=slot`,
              'focus-view',
            )
      return
    }
    return ask('scene_focus', { plugin, slot })
  },
  // The shell closes a body or the hub first, adds the panel to the region and says so (#466).
  collection: (open) => ask('scene_collection', { open }),
}

/**
 * The shell's rects, read again when it sends new ones or the scene's settings change; null while
 * the first answer is on its way. Outside the app, 'none' (the page places itself) until a
 * `wb:scene` event brings rects, as a test in a browser may send.
 */
function useRects(): Rects | null | 'none' {
  const client = useCore()
  const [rects, setRects] = useState<Rects | null>(null)
  useEffect(() => {
    const take = (v: unknown) => {
      const parsed = RectsAnswer.safeParse(v)
      if (parsed.success) setRects(parsed.data)
    }
    const onRects = (e: Event) => {
      take((e as CustomEvent<unknown>).detail)
    }
    window.addEventListener(RECTS_EVENT, onRects)
    if (!isTauri()) {
      return () => {
        window.removeEventListener(RECTS_EVENT, onRects)
      }
    }
    const again = () => {
      void ask<unknown>('scene_rects').then(take)
    }
    // A new belt or gate in the hub: the shell reads the settings again and places the scene.
    const stop = client.events.subscribe(SCENE_CHANGED, again)
    again()
    void ask('scene_ready')
    return () => {
      window.removeEventListener(RECTS_EVENT, onRects)
      stop()
    }
  }, [client])
  return rects ?? (isTauri() ? null : 'none')
}

function ScenePage() {
  const rects = useRects()
  if (rects === null) return null
  return <Scene rects={rects === 'none' ? null : rects} shell={shell} />
}

const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
createRoot(root).render(
  <StrictMode>
    <Booted plugin={null}>
      <ScenePage />
    </Booted>
  </StrictMode>,
)
