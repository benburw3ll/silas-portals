// The desktop scene (#390, ADR-0030; docs/design/desktop-scene.md sections 4, 6 and 8): the gate
// at the shell's ring rect, the belt of orbs at its orb rects, the glance slots (#391) and the
// collection behind the gate, dressed in the art slots of @silas/ui (#394). The page writes
// nothing: the belt is arranged in the hub's Widgets page.
import { useCore } from '@silas/sdk/react'
import { useArtSlots, type ArtSlotProps } from '@silas/ui'
import { useIsFetching } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties } from 'react'
import { useArrivals } from './arrival.ts'
import { Collection } from './Collection.tsx'
import { GLANCE_CHANGED, type Portal, SCENE_CHANGED, STATE_WORDS, useSceneData } from './data.ts'
import { type FocusShell, useFocusView } from './focus.ts'
import { useEntry } from './entry.ts'
import { GlyphIcon } from './glyphs.tsx'
import { SlotRail, type Rect } from './slots/SlotRail.tsx'
import styles from './Scene.module.css'

export type { Rect }

/** What the shell says (scene_rects and the wb:scene event), in logical px of the window. */
export interface Rects {
  gate: Rect
  entered: Rect
  orbs: Rect[]
  slots: Rect[]
  focusOpen: string | null
  /** The open body is inside the ring (#436), not in the stage beside the gate. */
  focusInRing?: boolean | undefined
  inGate: boolean
}

/** The shell's scene commands; no-ops outside the app. */
export interface SceneShell extends FocusShell {
  /** Enters on a hub page or leaves (null); `keyboard`: the hub window takes the keyboard. */
  enter(page: string | null, keyboard?: boolean): unknown
}

const REDUCED = '(prefers-reduced-motion: reduce)'
export const HOVER_MS = 150
/** The hub page the gate's entry and "Arrange in the hub" open. */
const HUB_PAGE = 'widgets'
const ORB_SIZE = 72
const ORB_GAP = 12

export const place = (r: Rect): CSSProperties => ({
  left: r.x,
  top: r.y,
  width: r.width,
  height: r.height,
})

/**
 * Where things go with no shell (dev in a browser, the e2e): the gate at the bottom left of the
 * window, the orbs on an arc from its top round to its right, three slots top right.
 */
export function fallbackRects(width: number, height: number, orbs: number): Rects {
  const size = Math.max(240, Math.min(620, height - 2 * ORB_SIZE - 48, width / 2))
  const gate = { x: 24 + ORB_SIZE, y: height - 24 - size, width: size, height: size }
  const r = size / 2 + ORB_GAP + ORB_SIZE / 2
  const [cx, cy] = [gate.x + size / 2, gate.y + size / 2]
  const at = (i: number) => {
    const a = -Math.PI * 0.75 + (Math.PI * 0.75 * i) / Math.max(1, orbs - 1)
    return {
      x: cx + r * Math.cos(a) - ORB_SIZE / 2,
      y: cy + r * Math.sin(a) - ORB_SIZE / 2,
      width: ORB_SIZE,
      height: ORB_SIZE,
    }
  }
  const slots = [0, 1, 2].map((i) => ({ x: width - 344, y: 24 + i * 152, width: 320, height: 140 }))
  return {
    gate,
    entered: gate,
    orbs: Array.from({ length: orbs }, (_, i) => at(i)),
    slots,
    focusOpen: null,
    inGate: false,
  }
}

/** How long the wall's circuits glow after the scene or a glance changed. */
export const GLOW_MS = 1500

/** True for a moment after core says the scene or a glance changed: decorative, reads nothing. */
function useWallGlow(): boolean {
  const client = useCore()
  const [glow, setGlow] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const ran = () => {
      setGlow(true)
      clearTimeout(timer)
      timer = setTimeout(() => {
        setGlow(false)
      }, GLOW_MS)
    }
    const off = [
      client.events.subscribe(SCENE_CHANGED, ran),
      client.events.subscribe(GLANCE_CHANGED, ran),
    ]
    return () => {
      clearTimeout(timer)
      for (const unsubscribe of off) unsubscribe()
    }
  }, [client])
  return glow
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => matchMedia(REDUCED).matches)
  useEffect(() => {
    const query = matchMedia(REDUCED)
    const change = () => {
      setReduced(query.matches)
    }
    query.addEventListener('change', change)
    return () => {
      query.removeEventListener('change', change)
    }
  }, [])
  return reduced
}

function Orb({
  portal,
  box,
  open,
  forward,
  reduced,
  Sphere,
  onHover,
  onOpen,
}: {
  portal: Portal
  box: Rect
  open: boolean
  forward: boolean
  reduced: boolean
  Sphere: ComponentType<ArtSlotProps['orb.sphere']>
  onHover: (id: string | null) => void
  onOpen: () => void
}) {
  const { word, tone } = portal.state
  // Transform and opacity only, and only on the hovered orb; under reduced motion, nothing moves.
  const motion: CSSProperties = reduced
    ? { transition: 'none' }
    : {
        transition: `transform ${String(HOVER_MS)}ms ease-out, opacity ${String(HOVER_MS)}ms ease-out`,
        ...(forward ? { transform: 'scale(1.12)', opacity: 1 } : {}),
      }
  return (
    <div className={styles.orb} style={{ ...place(box), ...motion }} data-forward={forward}>
      <button
        type="button"
        className={styles.orbButton}
        aria-label={word === '' ? portal.name : `${portal.name}, ${word}`}
        aria-pressed={open}
        data-portal={portal.id}
        style={{ borderColor: `var(--wb-tone-${tone})` }}
        onMouseEnter={() => {
          onHover(portal.id)
        }}
        onMouseLeave={() => {
          onHover(null)
        }}
        onFocus={() => {
          onHover(portal.id)
        }}
        onBlur={() => {
          onHover(null)
        }}
        onClick={onOpen}
      >
        <Sphere>
          <GlyphIcon name={portal.glyph} />
        </Sphere>
      </button>
      <span className={styles.caption} aria-hidden="true">
        {portal.name}
        {word !== '' && <small>{word}</small>}
      </span>
    </div>
  )
}

/** The scene at the shell's rects, or placed by itself when there is no shell (`rects` null). */
export function Scene({ rects: given, shell }: { rects: Rects | null; shell: SceneShell }) {
  const data = useSceneData()
  const rects = useMemo(
    () => given ?? fallbackRects(innerWidth, innerHeight, data.limit),
    [given, data.limit],
  )
  const reduced = useReducedMotion()
  const {
    'gate.background': Background,
    'gate.ring': Ring,
    'gate.wall': Wall,
    'gate.bench': Bench,
    'orb.sphere': Sphere,
    'slot.frame': SlotFrame,
  } = useArtSlots()
  const glow = useWallGlow()
  // Silas is busy while any of the scene's reads is in flight.
  const busy = useIsFetching({ queryKey: ['scene'] }) > 0
  const [hover, setHover] = useState<string | null>(null)
  const [collection, setCollection] = useState(false)
  const allPortals = useRef<HTMLButtonElement>(null)
  const { arrived, seen } = useArrivals(
    data.portals.map((p) => p.id),
    data.portals.length > 0,
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement
      if (e.key === '/' && !collection && !typing) {
        e.preventDefault()
        setCollection(true)
      } else if (e.key === 'Escape') {
        if (collection) {
          setCollection(false)
          seen()
          allPortals.current?.focus()
        } else if (rects.focusOpen !== null) shell.focus(null)
        else if (rects.inGate) shell.enter(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [collection, rects, shell, seen])

  // Something is inside the ring: a hub page, or a portal's body (#436). Either swells it.
  const inside = rects.inGate || rects.focusInRing === true
  const ring = inside ? rects.entered : rects.gate
  // A body already swelled the ring: the hub enters it with no second swell.
  const {
    controlRef,
    onClick: onEntry,
    onKeyDown: onEntryKey,
    swell,
  } = useEntry({ ...rects, gate: ring }, reduced, HUB_PAGE, (p, k) => shell.enter(p, k))
  const open = useFocusView(rects.focusOpen, shell)
  // Closed, the keyboard is back on the control that opened it.
  const closeCollection = () => {
    setCollection(false)
    seen()
    allPortals.current?.focus()
  }
  const gateState = !data.online
    ? STATE_WORDS.offline
    : data.error === null
      ? null
      : STATE_WORDS.failing
  return (
    <>
      <section
        className={styles.gate}
        style={{ ...place(ring), ...swell }}
        aria-label="The gate"
        data-entered={inside}
      >
        {/* The scene's window is the work area, so its left and bottom are the wall's anchor. */}
        <Wall glow={glow} anchor={{ left: ring.x, bottom: innerHeight - ring.y - ring.height }} />
        <Background />
        <Ring />
        {/* Plain while the gate says offline or failing; hidden while a page or a body is inside. */}
        {gateState === null && <Bench busy={busy} inside={inside} />}
        {gateState !== null && (
          <span className={styles.gateState} role="status" data-inside={inside}>
            {gateState}
          </span>
        )}
        <div className={styles.entry}>
          <button
            ref={controlRef}
            type="button"
            className={styles.entryButton}
            onClick={onEntry}
            onKeyDown={onEntryKey}
          >
            Open the hub
          </button>
          <button
            ref={allPortals}
            type="button"
            className={styles.entryButton}
            aria-expanded={collection}
            onClick={() => {
              if (collection) closeCollection()
              else setCollection(true)
            }}
          >
            All portals
          </button>
        </div>
      </section>
      {data.belt.map((p, i) => {
        const box = rects.orbs[i]
        if (box === undefined) return null
        return (
          <Orb
            key={p.id}
            portal={p}
            box={box}
            open={rects.focusOpen === p.id}
            forward={hover === p.id}
            reduced={reduced}
            Sphere={Sphere}
            onHover={setHover}
            onOpen={() => {
              open(p.id)
            }}
          />
        )
      })}
      {/* The slots' frames, outside each slot's box: nothing is drawn over a view. */}
      {rects.slots.slice(0, data.slots.count).map((r, i) => (
        <div key={i} className={styles.artPlace} style={place(r)} aria-hidden="true">
          <SlotFrame />
        </div>
      ))}
      <SlotRail rects={rects.slots} slots={data.slots} />
      {collection && (
        <Collection
          portals={data.portals}
          equipped={new Set(data.belt.map((p) => p.id))}
          arrived={reduced ? new Set() : arrived}
          gate={ring}
          onOpen={(id) => {
            closeCollection()
            shell.focus(id)
          }}
          onArrange={() => {
            closeCollection()
            shell.enter(HUB_PAGE)
          }}
        />
      )}
    </>
  )
}
