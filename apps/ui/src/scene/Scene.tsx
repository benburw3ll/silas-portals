// The desktop scene (#390, ADR-0030; docs/design/desktop-scene.md sections 4, 6 and 8): the gate
// at the shell's ring rect, the belt of orbs at its orb rects, the glance slots (#391) and the
// collection behind the gate, dressed in the art slots of @silas/ui (#394). The page writes
// nothing: the belt is arranged on the hub's Desktop page.
import { useCore } from '@silas/sdk/react'
import { SCENE_FRAMES, useArtSlots, type ArtSlotProps } from '@silas/ui'
import { useIsFetching } from '@tanstack/react-query'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { useArrivals } from './arrival.ts'
import { Collection } from './Collection.tsx'
import { Console } from './Console.tsx'
import {
  GLANCE_CHANGED,
  type Portal,
  SCENE_CHANGED,
  type SceneData,
  STATE_WORDS,
  useSceneData,
} from './data.ts'
import { type FocusShell, useFocusView } from './focus.ts'
import { useEntry } from './entry.ts'
import { GlyphIcon } from './glyphs.tsx'
import { NamePlate } from './Plate.tsx'
import type { ConsoleRects, DoorRects } from './rects.ts'
import { Door } from './Door.tsx'
import { doorRects } from './door.ts'
import { SlotRail, useOwnCore, type Rect } from './slots/SlotRail.tsx'
import type { SlotCore } from './slots/useSlotViews.ts'
import styles from './Scene.module.css'

export type { Rect }

/** What the shell says (scene_rects and the wb:scene event), in logical px of the window. */
export interface Rects {
  /** The gate's style (#593): 'door' draws the tower door; anything else, or none, the classic. */
  style?: string | undefined
  /** The door's own rects, sent with the door style (#594). */
  door?: DoorRects | undefined
  /** The console's own rects, sent with the console style (#695, #697). */
  console?: ConsoleRects | undefined
  gate: Rect
  entered: Rect
  orbs: Rect[]
  /** Each orb's label (#465), in the orbs' order; a shell from before it sends none. */
  labels?: Rect[] | undefined
  slots: Rect[]
  focusOpen: string | null
  /** The open body is inside the ring (#436), not in the stage beside the gate. */
  focusInRing?: boolean | undefined
  /** Where the open body is (#468, #472): 'ring', 'stage', 'page' or 'slot'; null when none. */
  focusPlace?: string | null | undefined
  /** The slot the open body is under (#472); null when it is elsewhere. */
  focusSlot?: number | null | undefined
  /** The open body was opened from a slot (under it, or popped out from there, #472). */
  focusFromSlot?: boolean | undefined
  /** The hub is open on the hub screen (ADR-0031), its own window beside the gate. */
  hubOpen: boolean
  /** The collection's place (#466): the outside stage's, in the window's region while open. */
  collection?: Rect | undefined
  /** Whether the shell has the collection open; a shell from before #466 sends neither. */
  collectionOpen?: boolean | undefined
}

/** The shell's scene commands; no-ops outside the app. */
export interface SceneShell extends FocusShell {
  /** Enters on a hub page or leaves (null); `keyboard`: the hub window takes the keyboard. */
  enter(page: string | null, keyboard?: boolean): unknown
  /** Opens or closes the collection: the shell closes a body or the hub first (#466). */
  collection?(open: boolean): unknown
  /** Opens a portal's body under slot `slot` (#472), or closes the open body (null). */
  slotFocus?(plugin: string | null, slot: number): unknown
  /** Opens or closes the console's body (#695, `scene_console`); closing closes a body in it. */
  console?(open: boolean): unknown
  /** Shows the command bar (#695, `scene_bar`), while the owner's click gives the scene the keys. */
  bar?(): unknown
}

/** The collection's panel at most: the outside stage's shape on a landscape monitor. */
const COLLECTION_W = 720
const COLLECTION_H = 644

const REDUCED = '(prefers-reduced-motion: reduce)'
export const HOVER_MS = 150
/** The hub page the gate's entry and "Arrange in the hub" open. */
const HUB_PAGE = 'portals'
const ORB_SIZE = 72
const ORB_GAP = 12

export const place = (r: Rect): CSSProperties => ({
  left: r.x,
  top: r.y,
  width: r.width,
  height: r.height,
})

/** An orb's label: its name and state word on two lines (LABEL_W, LABEL_H in layout.rs). */
export const LABEL_W = 104
export const LABEL_H = 34
const LABEL_GAP = 6

const meets = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** Whether `a` reaches into the circle inscribed in the square `ring`. */
const onRing = (a: Rect, ring: Rect) => {
  const r = ring.width / 2
  const [cx, cy] = [ring.x + r, ring.y + r]
  const nx = Math.min(Math.max(cx, a.x), a.x + a.width)
  const ny = Math.min(Math.max(cy, a.y), a.y + a.height)
  return Math.hypot(nx - cx, ny - cy) < r
}

/** A slot with its frame, which is drawn outside it. */
const framed = (s: Rect): Rect => {
  const b = SCENE_FRAMES.slot.border
  return { x: s.x - b, y: s.y - b, width: s.width + 2 * b, height: s.height + 2 * b }
}

type Side = 'below' | 'above' | 'right' | 'left'

/**
 * Each orb's label, by the shell's rule (layout.rs, label_rects): the side away from the ring's
 * centre when it fits, else the first of below, above, right and left, each centred on the orb or
 * flush with one of its edges; a label stays in the area and meets no orb, slot or other label,
 * nor the ring (that last one given up only when nothing else fits).
 */
export function placeLabels(orbs: Rect[], ring: Rect, area: Rect, slots: Rect[]): Rect[] {
  const [cx, cy] = [ring.x + ring.width / 2, ring.y + ring.height / 2]
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi))
  const labels: Rect[] = []
  for (const orb of orbs) {
    const [dx, dy] = [orb.x + orb.width / 2 - cx, orb.y + orb.height / 2 - cy]
    const away: Side =
      Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'above' : 'below'
    const at = (side: Side, align: number): Rect => {
      const along = (start: number, len: number, size: number, lo: number, hi: number) =>
        clamp(
          align === 0 ? start + (len - size) / 2 : align === 1 ? start : start + len - size,
          lo,
          hi - size,
        )
      return side === 'above' || side === 'below'
        ? {
            x: along(orb.x, orb.width, LABEL_W, area.x, area.x + area.width),
            y: side === 'above' ? orb.y - LABEL_GAP - LABEL_H : orb.y + orb.height + LABEL_GAP,
            width: LABEL_W,
            height: LABEL_H,
          }
        : {
            x: side === 'left' ? orb.x - LABEL_GAP - LABEL_W : orb.x + orb.width + LABEL_GAP,
            y: along(orb.y, orb.height, LABEL_H, area.y, area.y + area.height),
            width: LABEL_W,
            height: LABEL_H,
          }
    }
    const sides: Side[] = [away, 'below', 'above', 'right', 'left']
    const candidates = sides.flatMap((side) => [0, 1, 2].map((align) => at(side, align)))
    const clear = (l: Rect) =>
      l.x >= area.x &&
      l.y >= area.y &&
      l.x + l.width <= area.x + area.width &&
      l.y + l.height <= area.y + area.height &&
      ![...orbs, ...slots, ...labels].some((o) => meets(l, o))
    // The last resort, as the shell's: the away side, moved inside the area.
    const last = at(away, 0)
    const label = candidates.find((l) => clear(l) && !onRing(l, ring)) ??
      candidates.find(clear) ?? {
        ...last,
        x: clamp(last.x, area.x, area.x + area.width - LABEL_W),
        y: clamp(last.y, area.y, area.y + area.height - LABEL_H),
      }
    labels.push(label)
  }
  return labels
}

/**
 * Where things go with no shell (dev in a browser, the e2e): the gate at the bottom left of the
 * window, the orbs on an arc from its top round to its right, three slots top right, and each
 * orb's label as the shell places it.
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
  const orbRects = Array.from({ length: orbs }, (_, i) => at(i))
  return {
    gate,
    entered: gate,
    orbs: orbRects,
    labels: placeLabels(orbRects, gate, { x: 0, y: 0, width, height }, slots.map(framed)),
    slots,
    focusOpen: null,
    hubOpen: false,
    // With no shell nothing is clipped: the panel at its landscape size, centred near the top.
    collection: {
      x: Math.max(24, (width - Math.min(COLLECTION_W, width - 48)) / 2),
      y: 24,
      width: Math.max(0, Math.min(COLLECTION_W, width - 48)),
      height: Math.max(0, Math.min(COLLECTION_H, height - 48)),
    },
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
  label,
  open,
  forward,
  reduced,
  Sphere,
  onHover,
  onOpen,
}: {
  portal: Portal
  box: Rect
  /** Its label's rect (#465); none from an older shell: the words under the orb, as before. */
  label: Rect | undefined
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
    <>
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
        {label === undefined && (
          <span className={styles.caption} aria-hidden="true">
            <span className={styles.labelLine}>{portal.name}</span>
            {word !== '' && <small className={styles.labelLine}>{word}</small>}
          </span>
        )}
      </div>
      {/* Its own rect in the window's region, off the ring's art; a click opens the orb. The
          button already says the name and the state, so the label is hidden from readers. The
          plate (#595) is as wide as its words, centred in the rect. */}
      {label !== undefined && (
        <div
          className={styles.label}
          style={place(label)}
          data-label={portal.id}
          aria-hidden="true"
          onClick={onOpen}
        >
          <NamePlate name={portal.name} word={word} tone={tone} size="classic" />
        </div>
      )}
    </>
  )
}

interface SceneProps {
  rects: Rects | null
  shell: SceneShell
  core?: SlotCore | undefined
  /** The console's clock (#697), for tests; the time now otherwise. */
  clock?: (() => Date) | undefined
}

const systemClock = () => new Date()

/**
 * The scene at the shell's rects, or placed by itself when there is no shell (`rects` null): the
 * console when core's setting says so (#697), else the tower door (#595), as the shell's default
 * style. `core` is for tests; the page boots the window's own for the glance reads (the slots, the
 * door's board and the console).
 */
export function Scene(props: SceneProps) {
  const data = useSceneData()
  const given = props.rects
  if ((given === null ? data.style : given.style) !== 'console') {
    return <Gate {...props} data={data} />
  }
  return (
    <Console
      rects={{
        focusOpen: given?.focusOpen ?? null,
        hubOpen: given?.hubOpen ?? false,
        console: given?.console ?? null,
      }}
      data={data}
      shell={props.shell}
      core={props.core}
      clock={props.clock ?? systemClock}
    />
  )
}

function Gate({ rects: given, shell, core: givenCore, data }: SceneProps & { data: SceneData }) {
  const rects = useMemo(
    () => given ?? doorRects(innerWidth, innerHeight, data.belt.length, data.limit),
    [given, data.belt.length, data.limit],
  )
  const core = useOwnCore(givenCore)
  // The door when the shell says so and sends its rects; anything else is the classic gate.
  const door = rects.style === 'door' ? rects.door : undefined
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
  // The collection is open: the shell's word when it gives one (#466), which also closes it when
  // a body opens or the gate is entered; with no shell, the page's own.
  const [local, setLocal] = useState(false)
  const shellOwns = rects.collectionOpen !== undefined
  const collection = shellOwns ? rects.collectionOpen === true : local
  const setCollection = (open: boolean) => {
    setLocal(open)
    if (shellOwns) {
      // The shell closes a body or the hub first, then sends the rects with it open.
      void shell.collection?.(open)
    } else if (open) {
      // One thing at a time, as the shell keeps it.
      if (rects.focusOpen !== null) shell.focus(null)
      if (rects.hubOpen) shell.enter(null)
    }
  }
  const allPortals = useRef<HTMLButtonElement>(null)
  const { arrived, seen } = useArrivals(
    // An off portal (#617) arrives when it's switched on, not before.
    data.portals.filter((p) => !p.state.off).map((p) => p.id),
    data.portals.length > 0,
  )
  // However it closed (Escape, a body, an entry), the arrival cues it showed are spent.
  const wasOpen = useRef(collection)
  useEffect(() => {
    if (wasOpen.current && !collection) seen()
    wasOpen.current = collection
  }, [collection, seen])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement
      if (e.key === '/' && !collection && !typing) {
        e.preventDefault()
        setCollection(true)
      } else if (e.key === 'Escape') {
        if (collection) {
          setCollection(false)
          allPortals.current?.focus()
        } else if (rects.focusOpen !== null) shell.focus(null)
        else if (rects.hubOpen) shell.enter(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  })

  // A portal's body is inside the ring (#436), which swells it. The hub has its own screen beside
  // the gate (ADR-0031): the ring stays at idle, the figure and the state word as they are.
  const inside = rects.focusInRing === true
  const ring = inside ? rects.entered : rects.gate
  const {
    controlRef,
    onClick: onEntry,
    onKeyDown: onEntryKey,
  } = useEntry(rects.hubOpen, HUB_PAGE, (p, k) => shell.enter(p, k))
  // A body opened from a slot, not from an orb: hover mode leaves it open (#472), popped out too.
  const open = useFocusView(
    rects.focusOpen,
    shell,
    rects.focusPlace === 'slot' || rects.focusFromSlot === true,
  )
  // Closed, the keyboard is back on the control that opened it.
  const closeCollection = () => {
    setCollection(false)
    allPortals.current?.focus()
  }
  // A body or the hub about to open: the shell closes the collection itself; with no shell, the
  // page does.
  const giveWay = () => {
    setLocal(false)
  }
  const gateState = !data.online
    ? STATE_WORDS.offline
    : data.error === null
      ? null
      : STATE_WORDS.failing
  const hubClick = () => {
    giveWay()
    onEntry()
  }
  const hubKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter' || e.key === ' ') giveWay()
    onEntryKey(e)
  }
  const allClick = () => {
    if (collection) closeCollection()
    else setCollection(true)
  }
  const openOrb = (id: string) => {
    giveWay()
    open(id)
  }
  // The door (#595) never grows for a body: it opens inside the doorway at the shell's rect.
  const gate =
    door !== undefined ? (
      <Door
        rects={{ gate: rects.gate, door, orbs: rects.orbs, labels: rects.labels }}
        data={data}
        core={core}
        open={rects.focusOpen}
        inside={inside}
        hover={hover}
        reduced={reduced}
        busy={busy}
        glow={glow}
        gateState={gateState}
        onHover={setHover}
        onOpen={openOrb}
        hubRef={controlRef}
        onHub={hubClick}
        onHubKey={hubKey}
        allRef={allPortals}
        allExpanded={collection}
        onAll={allClick}
      />
    ) : null
  return (
    <>
      {gate}
      {gate === null && (
        <section
          className={styles.gate}
          style={place(ring)}
          aria-label="The gate"
          data-entered={inside}
        >
          {/* The scene's window is the work area, so its left and bottom are the wall's anchor. The
            wall is kept to the ring's circle (#595): in the rest of a label rect, beside its
            plate, the desktop shows, never a cut patch of the wall. The clip is the ring's
            border box; the wall is sized and placed from the box inside it, the gate's padding
            box, as before. */}
          <div className={styles.wallClip}>
            <div className={styles.wallBox}>
              <Wall
                glow={glow}
                anchor={{ left: ring.x, bottom: innerHeight - ring.y - ring.height }}
              />
            </div>
          </div>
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
              onClick={hubClick}
              onKeyDown={hubKey}
            >
              Open the hub
            </button>
            <button
              ref={allPortals}
              type="button"
              className={styles.entryButton}
              aria-expanded={collection}
              onClick={allClick}
            >
              All portals
            </button>
          </div>
        </section>
      )}
      {gate === null &&
        data.belt.map((p, i) => {
          const box = rects.orbs[i]
          if (box === undefined) return null
          return (
            <Orb
              key={p.id}
              portal={p}
              box={box}
              label={rects.labels?.[i]}
              open={rects.focusOpen === p.id}
              forward={hover === p.id}
              reduced={reduced}
              Sphere={Sphere}
              onHover={setHover}
              onOpen={() => {
                openOrb(p.id)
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
      <SlotRail
        core={core}
        rects={rects.slots}
        slots={data.slots}
        open={{ portal: rects.focusOpen, slot: rects.focusSlot ?? null }}
        onExpand={(portal, i) => {
          giveWay()
          void shell.slotFocus?.(portal, i)
        }}
      />
      {collection && (
        <Collection
          portals={data.portals}
          equipped={new Set(data.belt.map((p) => p.id))}
          arrived={reduced ? new Set() : arrived}
          rect={rects.collection ?? fallbackRects(innerWidth, innerHeight, 0).collection ?? ring}
          onOpen={(id) => {
            giveWay()
            allPortals.current?.focus()
            shell.focus(id)
          }}
          onSwitchOn={(id) => {
            // An off portal: the hub at its page, where its switch is (#617, #616). No body opens.
            giveWay()
            allPortals.current?.focus()
            shell.enter(`portals/${id}`)
          }}
          onArrange={() => {
            giveWay()
            allPortals.current?.focus()
            shell.enter(HUB_PAGE)
          }}
        />
      )}
    </>
  )
}
