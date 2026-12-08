// The glance slots on the scene page (#391, docs/design/desktop-scene.md section 5). The scene page
// mounts <SlotRail rects slots />: the shell's slot rects and the store's slots, re-read on
// core.sceneChanged, so a choice, a reorder or a clear in the hub shows without a reload. Each slot
// is empty ("Choose in the hub"), its portal's name and "Off", or its view in the shape's renderer,
// at its rect, whatever width that is (ADR-0069: a tile is one or two grid columns, or a whole
// shelf). An urgent event's "Open live view" asks the shell for the portal's focus view; a slot
// showing a view has one more control, bottom right, that opens the portal's body under the slot
// and closes it again (#472). In the console the whole tile is one button that opens its portal
// in the console, as its rail row does (#1072). Nothing in a slot calls a portal. A `card` view
// (ADR-0032) is the portal's own page in a slot window above the rect: the scene page draws
// nothing there in the app, and a plain "Opens in the app" outside it. When the console moves
// (ADR-0069 decision 5) every tile moves to its new rect on the spring as the console does; a
// tile that leaves fades out where it was, and one that arrives falls into place. When what a
// tile shows changes, its border lights once, and a tile in trouble keeps a soft glow until its
// portal is opened (cue.ts).
import type { CoreClient } from '@silas/sdk/client'
import { Glance } from '@silas/ui'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { clientFor, readBoot } from '../../boot.ts'
import { fadeOut, useBlock, type BlockMotion, type Motion } from '../spring.ts'
import { unlight, useCue } from './cue.ts'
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
  /** What the shell says is open (its rects' `focusOpen` and `focusSlot`): a tile whose portal
   * is open has no glow (cue.ts). */
  open?: SlotOpen
  /**
   * Opens `portal`'s body under slot `slot`, or closes the open body (null). The page gives the
   * shell's scene_focus; by default the shell is asked straight.
   */
  onExpand?: (portal: string | null, slot: number) => void
  /** The console's tiles (#697): the family's surface and a label in capitals, no expand control. */
  variant?: 'console' | undefined
  /** How the tiles move to new rects (ADR-0069); null or left out, they jump. */
  motion?: Motion | null | undefined
  /** A console tile's click or Enter: its portal's body in the console, as its row (#1072). */
  onOpen?: ((portal: string) => void) | undefined
  /** The portals kept open beside the console (#700): their tile opens nothing. */
  kept?: readonly string[] | undefined
  /** Reduced motion: a tile's cue holds its colour and fades, with nothing travelling, and a
   * tile in trouble's glow holds still (cue.ts). */
  reduced?: boolean | undefined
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

/** A leaving tile's fade, as a share of the move's time. */
const FADE_SHARE = 0.5

function Slot({
  rect,
  index,
  view,
  data,
  expanded,
  onExpand,
  tile,
  motion,
  arrive,
  now,
  onOpen,
  reduced,
  opened,
}: {
  rect: Rect
  index: number
  view: SlotView | null
  data: SlotData | null
  expanded: boolean
  onExpand: (portal: string | null, slot: number) => void
  tile: boolean
  motion: BlockMotion | null
  arrive: RefObject<boolean>
  /** The rail's motion now: a tile that leaves fades for a share of it (none for a jump). */
  now: RefObject<Motion | null>
  onOpen: ((portal: string) => void) | null
  reduced: boolean
  /** The tile's portal is open: its glow clears (cue.ts). */
  opened: boolean
}) {
  // One element for every state, so a tile that loads or changes keeps its place and its move.
  const place = useBlock<HTMLDivElement>(rect, motion, { arrive })
  useLayoutEffect(() => {
    const node = place.current
    // The rail's motion once the change that took this tile away is drawn, not as it was here.
    const fade = () => (now.current?.ms ?? 0) * FADE_SHARE
    return () => {
      if (node === null) return
      // A cue on its way stops with the tile: its copy fades out unlit.
      unlight(node)
      fadeOut(node, fade)
    }
  }, [place, now])
  useCue(
    place,
    data,
    `${String(rect.x)} ${String(rect.y)} ${String(rect.width)} ${String(rect.height)}`,
    reduced,
    opened,
  )
  const variant = tile ? 'console' : undefined
  const shown = view !== null && data?.kind === 'view' ? { view, data } : null
  return (
    <div
      ref={place}
      className={styles.place}
      data-slot={index + 1}
      data-variant={variant}
      data-card={shown?.data.shape === 'card' ? shown.view.view : undefined}
    >
      {shown === null ? (
        <section className={styles.slot} aria-label={`Slot ${String(index + 1)}`}>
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
      ) : shown.data.shape === 'card' ? (
        // A card (ADR-0032): in the app the portal's own page draws it in a slot window the shell
        // keeps above this rect, so the scene draws nothing there; outside the app, a stand-in.
        !inApp() && (
          <Glance
            shape="card"
            state={shown.data.state}
            payload={null}
            portalName={shown.data.name}
            rect={rect}
            updatedAt={shown.data.updatedAt}
          />
        )
      ) : (
        <>
          <Glance
            shape={shown.data.shape}
            state={shown.data.state}
            payload={shown.data.payload}
            src={shown.data.src}
            portalName={shown.data.name}
            rect={rect}
            updatedAt={shown.data.updatedAt}
            emptyLine={shown.data.empty}
            onOpenLive={() => {
              focus(shown.view.portal)
            }}
          />
          {/* The scene page's control over the card, inside the slot's rect: the glance keeps its
              footprint. A console tile has none: the whole tile opens its portal instead. */}
          <button
            type="button"
            hidden={tile}
            className={styles.expand}
            aria-label={`Open ${shown.data.name} below`}
            aria-expanded={expanded}
            onClick={() => {
              onExpand(expanded ? null : shown.view.portal, index)
            }}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M3.5 6 8 10.5 12.5 6" fill="none" stroke="currentColor" strokeWidth="1.8" />
            </svg>
          </button>
          {/* In the console the whole tile is one button (#1072): its hover and its focus are
              drawn inside the tile's rectangle. */}
          {tile && onOpen !== null && (
            <button
              type="button"
              className={styles.open}
              aria-label={`Open ${shown.data.name}`}
              title={`Open ${shown.data.name}`}
              onClick={() => {
                onOpen(shown.view.portal)
              }}
            />
          )}
        </>
      )}
    </div>
  )
}

/** A tile's key: its view, so a tile that moves to another slot keeps its element and moves. */
function keysOf(views: (SlotView | null)[]): string[] {
  const seen = new Map<string, number>()
  return views.map((v) => {
    const id = v === null ? 'empty' : `${v.portal}/${v.view}`
    const n = seen.get(id) ?? 0
    seen.set(id, n + 1)
    return `${id}#${String(n)}`
  })
}

/** The slots at their rects: `count` of them, as many as the shell gave rects for. */
export function SlotRail({
  rects,
  slots,
  core,
  open,
  onExpand = expandUnder,
  variant,
  motion = null,
  onOpen,
  kept = [],
  reduced = false,
}: SlotRailProps) {
  const own = useOwnCore(core)
  const n = Math.min(slots.count, rects.length)
  const views = Array.from({ length: n }, (_, i) => slots.views[i] ?? null)
  const data = useSlotViews(own, views)
  const keys = keysOf(views)
  // A tile that mounts once the rail has drawn is new to it, and falls into place; strict mode's
  // second try of the effects starts from the beginning.
  const drawnOnce = useRef(false)
  useEffect(() => {
    drawnOnce.current = true
    return () => {
      drawnOnce.current = false
    }
  }, [])
  // Read once this change is drawn, by a tile that left in it.
  const now = useRef(motion)
  useLayoutEffect(() => {
    now.current = motion
  })
  const moves = motion !== null && motion.ms > 0
  return (
    <>
      {views.map((view, i) => {
        const rect = rects[i]
        if (rect === undefined) return null
        const portal = view?.portal ?? null
        return (
          <Slot
            key={keys[i]}
            rect={rect}
            index={i}
            view={view}
            data={data[i] ?? null}
            expanded={view !== null && open?.slot === i && open.portal === view.portal}
            onExpand={onExpand}
            tile={variant === 'console'}
            motion={moves ? { ms: motion.ms } : null}
            arrive={drawnOnce}
            now={now}
            onOpen={
              onOpen === undefined || portal === null || kept.includes(portal) ? null : onOpen
            }
            reduced={reduced}
            opened={portal !== null && open?.portal === portal}
          />
        )
      })}
    </>
  )
}
