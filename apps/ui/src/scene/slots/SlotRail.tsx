// The glance slots on the scene page (#391, docs/design/desktop-scene.md section 5). The scene page
// mounts <SlotRail rects slots />: the shell's slot rects and the store's slots, re-read on
// core.sceneChanged, so a choice, a reorder or a clear in the hub shows without a reload. Each slot
// is empty ("Choose in the hub"), its portal's name and "Off", or its view in the shape's renderer,
// at its rect and never another size. The one control is an urgent event's "Open live view",
// which asks the shell for the portal's focus view; nothing in a slot calls a portal.
import type { CoreClient } from '@silas/sdk/client'
import { Glance } from '@silas/ui'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import { clientFor, readBoot } from '../../boot.ts'
import styles from './Slots.module.css'
import { useSlotViews, type SlotCore, type SlotData, type SlotView } from './useSlotViews.ts'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface SlotRailProps {
  rects: Rect[]
  slots: { count: number; views: (SlotView | null)[] }
  /** Tests give their own; the page boots one under the window's `scene` token. */
  core?: SlotCore
}

/** The window's own core, booted once: a client and the still's bytes under the same token. */
function useOwnCore(given: SlotCore | undefined): SlotCore | null {
  const [own, setOwn] = useState<SlotCore | null>(null)
  useEffect(() => {
    if (given !== undefined) return
    let client: CoreClient | null = null
    let stopped = false
    readBoot().then(
      (boot) => {
        if (stopped) return
        client = clientFor(boot, null)
        const still = async (path: string) => {
          const res = await fetch(`${boot.coreUrl}${path}`, {
            headers: { authorization: `Bearer ${boot.token}` },
          })
          return res.ok ? await res.blob() : null
        }
        setOwn({ client, still })
      },
      (err: unknown) => {
        // The scene page says why it can't boot; the slots just stay empty.
        console.error('The glance slots could not reach core', err)
      },
    )
    return () => {
      stopped = true
      client?.close()
    }
  }, [given])
  return given ?? own
}

const focus = (portal: string) => {
  if (!isTauri()) return
  invoke('scene_focus', { plugin: portal }).catch((err: unknown) => {
    console.error('The shell refused scene_focus', err)
  })
}

function Slot({
  rect,
  index,
  view,
  data,
}: {
  rect: Rect
  index: number
  view: SlotView | null
  data: SlotData | null
}) {
  const place = { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
  if (view === null || data?.kind !== 'view') {
    return (
      <section
        className={styles.slot}
        style={place}
        aria-label={`Slot ${String(index + 1)}`}
        data-slot={index + 1}
      >
        {data === null ? (
          <>
            <span className={styles.number}>{index + 1}</span>
            <span>Choose in the hub</span>
          </>
        ) : (
          <>
            <span className={styles.name}>{data.name}</span>
            <span>{data.kind === 'off' ? 'Off' : 'Loading…'}</span>
          </>
        )}
      </section>
    )
  }
  return (
    <div className={styles.place} style={place} data-slot={index + 1}>
      <Glance
        shape={data.shape}
        state={data.state}
        payload={data.payload}
        src={data.src}
        portalName={data.name}
        rect={rect}
        updatedAt={data.updatedAt}
        onOpenLive={() => {
          focus(view.portal)
        }}
      />
    </div>
  )
}

/** The slots at their rects: `count` of them, as many as the shell gave rects for. */
export function SlotRail({ rects, slots, core }: SlotRailProps) {
  const own = useOwnCore(core)
  const n = Math.min(slots.count, rects.length)
  const views = Array.from({ length: n }, (_, i) => slots.views[i] ?? null)
  const data = useSlotViews(own, views)
  return (
    <>
      {views.map((view, i) => {
        const rect = rects[i]
        if (rect === undefined) return null
        return <Slot key={i} rect={rect} index={i} view={view} data={data[i] ?? null} />
      })}
    </>
  )
}
