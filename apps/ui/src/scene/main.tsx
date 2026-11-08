// The scene window's page (scene.html, ADR-0030). The shell computes where everything goes
// (apps/desktop/src-tauri/src/layout.rs) and hands the rects over through scene_rects and the
// wb:scene event; this page draws plain glass placeholders there: the ring, an orb per portal in
// the belt with a two-letter mark, and the glance slots. #390 replaces the drawing. A click on an
// orb asks the shell for that portal's focus view, a click on the ring enters the gate, and
// Escape closes the focus view or leaves. Its one data read is GET /v1/layout/scene, under the
// window's `scene` token.
import '@silas/ui/styles.css'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { z } from 'zod'
import { clientFor, readBoot } from '../boot.ts'
import styles from './Scene.module.css'

/** Dispatched on window by the shell with new rects when it places the scene again. */
const RECTS_EVENT = 'wb:scene'
const SCENE_CHANGED = 'core.sceneChanged'

const Box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
type Box = z.infer<typeof Box>
const Rects = z.object({
  gate: Box,
  entered: Box,
  orbs: z.array(Box),
  slots: z.array(Box),
  focusOpen: z.string().nullable(),
  inGate: z.boolean(),
})
type Rects = z.infer<typeof Rects>
const SceneAnswer = z.object({
  scene: z.object({ belt: z.object({ order: z.array(z.string()) }) }),
})

const place = (b: Box) => ({ left: b.x, top: b.y, width: b.width, height: b.height })
const mark = (id: string) =>
  id
    .replace(/[^a-z]/gi, '')
    .slice(0, 2)
    .toUpperCase()

/** A shell command; outside the app (dev in a browser) there is no shell, and it does nothing. */
function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauri()) return Promise.resolve(null)
  return invoke<T>(cmd, args).catch((err: unknown) => {
    console.error(`The shell refused ${cmd}`, err)
    return null
  })
}

function Scene() {
  const [rects, setRects] = useState<Rects | null>(null)
  const [belt, setBelt] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const take = (v: unknown) => {
      const parsed = Rects.safeParse(v)
      if (parsed.success) setRects(parsed.data)
    }
    const rectsAgain = () => {
      void ask<unknown>('scene_rects').then(take)
    }
    const onRects = (e: Event) => {
      take((e as CustomEvent<unknown>).detail)
    }
    window.addEventListener(RECTS_EVENT, onRects)
    let stop = () => {
      // Nothing subscribed yet.
    }
    let close = () => {
      // No client yet.
    }
    readBoot().then(
      (boot) => {
        const client = clientFor(boot, null)
        close = () => {
          client.close()
        }
        const read = () => {
          client.request('GET', '/v1/layout/scene', SceneAnswer).then(
            (a) => {
              setBelt(a.scene.belt.order)
            },
            (err: unknown) => {
              setError(err instanceof Error ? err.message : String(err))
            },
          )
        }
        read()
        // The scene's settings changed in the hub: new belt, new rects (the shell re-reads them).
        stop = client.events.subscribe(SCENE_CHANGED, () => {
          read()
          rectsAgain()
        })
      },
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err))
      },
    )
    rectsAgain()
    void ask('scene_ready')
    return () => {
      window.removeEventListener(RECTS_EVENT, onRects)
      stop()
      close()
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || rects === null) return
      if (rects.focusOpen !== null) void ask('scene_focus', { plugin: null })
      else if (rects.inGate) void ask('scene_enter', { page: null, fallback: false })
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [rects])

  if (error !== null) {
    return (
      <p role="alert" className={`${styles.part} ${styles.slot}`} style={{ left: 24, top: 24 }}>
        {error}
      </p>
    )
  }
  if (rects === null) return null
  const ring = rects.inGate ? rects.entered : rects.gate
  return (
    <>
      <button
        type="button"
        aria-label="Enter the gate"
        className={`${styles.part} ${styles.ring}`}
        style={place(ring)}
        onClick={() => {
          void ask('scene_enter', { page: 'widgets', fallback: false })
        }}
      />
      {rects.orbs.map((b, i) => {
        const id = belt[i]
        if (id === undefined) return null
        return (
          <button
            key={id}
            type="button"
            aria-label={id}
            aria-pressed={rects.focusOpen === id}
            className={`${styles.part} ${styles.orb}`}
            style={place(b)}
            onClick={() => {
              void ask('scene_focus', { plugin: rects.focusOpen === id ? null : id })
            }}
          >
            {mark(id)}
          </button>
        )
      })}
      {rects.slots.map((b, i) => (
        <div key={i} className={`${styles.part} ${styles.slot}`} style={place(b)}>
          No data yet
        </div>
      ))}
    </>
  )
}

const root = document.getElementById('root')
if (root === null) throw new Error('no #root element')
createRoot(root).render(
  <StrictMode>
    <Scene />
  </StrictMode>,
)
