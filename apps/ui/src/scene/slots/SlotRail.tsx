// The glance slots on the scene page (#391, docs/design/desktop-scene.md section 5). The scene page
// mounts <SlotRail rects slots />: the shell's slot rects and the store's slots, re-read on
// core.sceneChanged, so a choice, a reorder or a clear in the hub shows without a reload. Each slot
// is empty ("Choose in the hub"), its portal's name and "Off", or its view in the shape's renderer,
// at its rect and never another size. An urgent event's "Open live view" asks the shell for the
// portal's focus view; a slot showing a view has one more control, bottom right, that opens the
// portal's body under the slot and closes it again (#472). Nothing in a slot calls a portal. A
// `card` view (ADR-0032) is the portal's own page in a slot window above the rect: the scene page
// draws nothing there in the app, and a plain "Opens in the app" outside it.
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

/** Which portal's body the shell has open, and under which slot (null: elsewhere or none). */
export interface SlotOpen {
  portal: string | null
  slot: number | null
}

export interface SlotRailProps {
  rects: Rect[]
  slots: { count: number; views: (SlotView | null)[] }
  /** Tests give their own; the scene page gives the one it booted (null while it boots); left
   * out, the rail boots one under the window's `scene` token. */
  core?: SlotCore | null | undefined
  /** What the shell says is open (its rects' `focusOpen` and `focusSlot`). */
  open?: SlotOpen
  /**
   * Opens `portal`'s body under slot `slot`, or closes the open body (null). The page gives the
   * shell's scene_focus; by default the shell is asked straight.
   */
  onExpand?: (portal: string | null, slot: number) => void
  /** The console's tiles (#697): the family's surface and a label in capitals, no expand control. */
  variant?: 'console' | undefined
}

/** The window's own core, booted once: a client and the still's bytes under the same token. One
 * given (a core, or null while the caller boots one) is used as it is, and nothing is booted. */
export function useOwnCore(given: SlotCore | null | undefined): SlotCore | null {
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
  return given === undefined ? own : given
}

/** Whether the page runs in the app's window, where the shell opens a card's slot window. */
const inApp = () => isTauri()

const focus = (portal: string) => {
  if (!isTauri()) return
  invoke('scene_focus', { plugin: portal }).catch((err: unknown) => {
    console.error('The shell refused scene_focus', err)
  })
}

const expandUnder = (portal: string | null, slot: number) => {
  if (!isTauri()) return
  invoke('scene_focus', { plugin: portal, slot }).catch((err: unknown) => {
    console.error('The shell refused scene_focus', err)
  })
}

function Slot({
  rect,
  index,
  view,
  data,
  expanded,
  onExpand,
  tile,
}: {
  rect: Rect
  index: number
  view: SlotView | null
  data: SlotData | null
  expanded: boolean
  onExpand: (portal: string | null, slot: number) => void
  tile: boolean
}) {
  const place = { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
  const variant = tile ? 'console' : undefined
  if (view === null || data?.kind !== 'view') {
    return (
      <section
        className={styles.slot}
        style={place}
        aria-label={`Slot ${String(index + 1)}`}
        data-slot={index + 1}
        data-variant={variant}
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
  if (data.shape === 'card') {
    // A card (ADR-0032): in the app the portal's own page draws it in a slot window the shell
    // keeps above this rect, so the scene draws nothing there; outside the app, a plain stand-in.
    return (
      <div
        className={styles.place}
        style={place}
        data-slot={index + 1}
        data-card={view.view}
        data-variant={variant}
      >
        {!inApp() && (
          <Glance
            shape="card"
            state={data.state}
            payload={null}
            portalName={data.name}
            rect={rect}
            updatedAt={data.updatedAt}
          />
        )}
      </div>
    )
  }
  return (
    <div className={styles.place} style={place} data-slot={index + 1} data-variant={variant}>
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
      {/* The scene page's control over the card, inside the slot's rect: the glance keeps its
          footprint. A console tile has none: its portal's row in the rail opens the body. */}
      <button
        type="button"
        hidden={tile}
        className={styles.expand}
        aria-label={`Open ${data.name} below`}
        aria-expanded={expanded}
        onClick={() => {
          onExpand(expanded ? null : view.portal, index)
        }}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path d="M3.5 6 8 10.5 12.5 6" fill="none" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      </button>
    </div>
  )
}

/** The slots at their rects: `count` of them, as many as the shell gave rects for. */
export function SlotRail({
  rects,
  slots,
  core,
  open,
  onExpand = expandUnder,
  variant,
}: SlotRailProps) {
  const own = useOwnCore(core)
  const n = Math.min(slots.count, rects.length)
  const views = Array.from({ length: n }, (_, i) => slots.views[i] ?? null)
  const data = useSlotViews(own, views)
  return (
    <>
      {views.map((view, i) => {
        const rect = rects[i]
        if (rect === undefined) return null
        return (
          <Slot
            key={i}
            rect={rect}
            index={i}
            view={view}
            data={data[i] ?? null}
            expanded={view !== null && open?.slot === i && open.portal === view.portal}
            onExpand={onExpand}
            tile={variant === 'console'}
          />
        )
      })}
    </>
  )
}
