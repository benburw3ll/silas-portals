// The scene window's page (scene.html, ADR-0030, ADR-0039). The shell computes where everything
// goes (apps/desktop/src-tauri/src/scene.rs) and hands the rects over through scene_rects and the
// wb:scene event; Scene.tsx draws the console there. Its reads are the scene token's:
// /v1/plugins, /v1/layout/scene and the glance routes (data.ts). Outside the app (dev in a
// browser, the e2e) there is no shell: the console places itself and the shell's commands do
// nothing.
import '@silas/ui/styles.css'
import { useCore } from '@silas/sdk/react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Booted } from '../Booted.tsx'
import { hubPageHash } from '../hub/route.ts'
import { SCENE_CHANGED } from './data.ts'
import { RectsAnswer } from './rects.ts'
import { Scene, type Rects, type SceneShell } from './Scene.tsx'

/** Dispatched on window by the shell with new rects when it places the scene again. */
const RECTS_EVENT = 'wb:scene'
/** A scene_rects that fails is asked again after this, doubling each time up to the most. */
const RECTS_RETRY_MS = 500
const RECTS_RETRY_MAX_MS = 10_000

/** A shell command; outside the app there is no shell, and it does nothing. */
function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauri()) return Promise.resolve(null)
  return invoke<T>(cmd, args).catch((err: unknown) => {
    console.error(`The shell refused ${cmd}`, err)
    return null
  })
}

/** Outside the app, the focus view's page in a window of its own (dev and the e2e, #392). */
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
          : window.open(`widget.html#/${encodeURIComponent(plugin)}?view=focus`, 'focus-view')
      return
    }
    void ask('scene_focus', { plugin, keyboard })
  },
  enter: (hubPage, keyboard = false) => {
    // Outside the app, the hub screen's page in a window of its own (dev and the e2e, #393).
    if (!isTauri()) {
      hubWindow?.close()
      hubWindow =
        hubPage === null ? null : window.open(`hub.html${hubPageHash(hubPage)}?scene=1`, 'hub-gate')
      return
    }
    return ask('scene_enter', { page: hubPage, keyboard })
  },
  // The console (#695): the shell opens or closes its body, and gives the prompt the keyboard only while
  // the owner's click has given the scene the foreground. With no shell, both do nothing.
  console: (open) => ask('scene_console', { open }),
  bar: () => ask('scene_bar'),
}

/**
 * The shell's rects, read again when it sends new ones or the scene's settings change; null while
 * the first answer is on its way. Outside the app, 'none' (the page places itself) until a
 * `wb:scene` event brings rects, as a test in a browser may send. A change older than the last
 * one drawn (its `motion.seq`) is ignored; the same change again keeps the move it started.
 */
function useRects(): Rects | null | 'none' {
  const client = useCore()
  const [rects, setRects] = useState<Rects | null>(null)
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    let logged = false
    let last: Rects['motion'] = undefined
    const take = (v: unknown): boolean => {
      const parsed = RectsAnswer.safeParse(v)
      if (!parsed.success) return false
      clearTimeout(retry)
      const { motion } = parsed.data
      if (motion !== undefined && last !== undefined) {
        if (motion.seq < last.seq) return true
        if (motion.seq === last.seq) parsed.data.motion = last
      }
      if (motion !== undefined) last = parsed.data.motion
      setRects(parsed.data)
      return true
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
    // The shell sends rects only when it places the scene again, so an answer that fails or can't
    // be read is asked for again, waiting longer each time, until rects come (here or by
    // wb:scene); until then the scene draws nothing. Logged once.
    const again = (wait = RECTS_RETRY_MS) => {
      clearTimeout(retry)
      const failed = (why: unknown) => {
        if (stopped) return
        if (!logged) {
          logged = true
          console.error('The shell gave the scene no rects; asking again', why)
        }
        retry = setTimeout(() => {
          again(Math.min(wait * 2, RECTS_RETRY_MAX_MS))
        }, wait)
      }
      void invoke<unknown>('scene_rects').then((v) => {
        if (!take(v)) failed('an unreadable answer')
      }, failed)
    }
    // New scene settings in the hub: the shell reads them again and places the scene.
    const stop = client.events.subscribe(SCENE_CHANGED, () => {
      again()
    })
    again()
    void ask('scene_ready')
    return () => {
      stopped = true
      clearTimeout(retry)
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
