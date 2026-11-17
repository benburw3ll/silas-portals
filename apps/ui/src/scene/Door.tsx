// The gate as a tower door (#595, docs/design/desktop-scene.md section 15): the doorway at the
// shell's gate rect, its crown the ring's top half and its jambs the ring's lower half unrolled
// (baked once into door-jambs.webp), standing on a shelf whose sockets are the belt, each orb with
// its name plate under it; a live board hung in the crown and the two controls in the threshold.
// Where everything goes is the shell's (`door` in its rects); the page only draws there. The
// board reads only the glance routes the slots read; nothing here writes or calls a portal.
import { Glance, SCENE_LAYERS, useArtSlots, type ArtSlotProps } from '@silas/ui'
import {
  useEffect,
  useState,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
} from 'react'
import { type Portal, type SceneData } from './data.ts'
import styles from './Door.module.css'
import { GlyphIcon } from './glyphs.tsx'
import { NamePlate } from './Plate.tsx'
import type { DoorRects } from './rects.ts'
import { HOVER_MS, place, type Rect } from './Scene.tsx'
import { useSlotViews, type SlotCore, type SlotData } from './slots/useSlotViews.ts'

/** The baked jambs (layers.ts, `doorJambs`): four strips side by side, in its own px. */
const STRIP = { ring: 185, field: 317 }
/** A strip's px on the door: the jamb is 92.36 wide where the ring strip is 185. */
const PER = 92.36 / STRIP.ring
const sheet = (x: number, width: number): CSSProperties => ({
  width: width * PER,
  backgroundImage: `url(${SCENE_LAYERS.doorJambs.src})`,
  backgroundSize: `${String(SCENE_LAYERS.doorJambs.width * PER)}px 620px`,
  backgroundPosition: `${String(-x * PER)}px 0`,
})
const JAMB_L = sheet(0, STRIP.ring)
const JAMB_R = sheet(STRIP.ring, STRIP.ring)
const FIELD_L = sheet(2 * STRIP.ring, STRIP.field)
const FIELD_R = sheet(2 * STRIP.ring + STRIP.field, STRIP.field)

const tone = (t: string) => `var(--wb-tone-${t})`

/** The board's inside, in the door's own px: 440 by 270 less its padding and border. */
const BOARD_INNER = { width: 404, height: 234 }

/** The belt in plain words: how many portals, and how many in each state. */
export function beltSummary(belt: Portal[]): { head: string; parts: string[] } {
  const count = new Map<string, number>()
  for (const p of belt) count.set(p.state.word, (count.get(p.state.word) ?? 0) + 1)
  const parts = [...count].map(([word, n]) =>
    word === '' ? `${String(n)} ready` : `${String(n)} ${word.toLowerCase()}`,
  )
  const head = `${String(belt.length)} ${belt.length === 1 ? 'portal' : 'portals'} on the belt`
  return { head, parts }
}

/** `value` once it has held for `ms`; a clear ('') at once. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    if (value === '') {
      setSettled('')
      return
    }
    const timer = setTimeout(() => {
      setSettled(value)
    }, ms)
    return () => {
      clearTimeout(timer)
    }
  }, [value, ms])
  return settled
}

/** The view the board shows for a portal: its first that the page can draw (not a card). */
const boardView = (p: Portal) => p.views.find((v) => v.shape !== 'card')

const DuePayload = (d: SlotData | null): { title: string; state: string } | null => {
  if (d?.kind !== 'view' || d.state !== 'ready') return null
  const p = d.payload as { title?: unknown; state?: unknown } | null
  return typeof p?.title === 'string'
    ? { title: p.title, state: typeof p.state === 'string' ? p.state : '' }
    : null
}

function Board({
  belt,
  focus,
  gateState,
  core,
}: {
  belt: Portal[]
  focus: Portal | null
  gateState: string | null
  core: SlotCore | null
}) {
  // Two read lists: each belt portal's due view, which stays put while the pointer moves, and the
  // hovered portal's view alone, read only once the pointer has rested on it for HOVER_MS.
  const focusView = focus === null ? undefined : boardView(focus)
  const dues = belt.flatMap((p) => {
    const v = p.views.find((x) => x.shape === 'due')
    return v === undefined ? [] : [{ portal: p.id, view: v.id }]
  })
  const wanted =
    focusView === undefined || focus === null ? null : { portal: focus.id, view: focusView.id }
  const settled = useSettled(wanted === null ? '' : `${wanted.portal}\n${wanted.view}`, HOVER_MS)
  const [portal = '', view = ''] = settled.split('\n')
  const hovered = useSlotViews(core, settled === '' ? [] : [{ portal, view }])
  const dueRead = useSlotViews(core, dues)
  // A view still on its way for the hovered portal reads as loading, never another's.
  const fresh = wanted !== null && settled === `${wanted.portal}\n${wanted.view}`
  const shown = fresh ? (hovered[0] ?? null) : null
  if (gateState !== null) {
    return (
      <>
        <span className={styles.eyebrow}>The gate</span>
        <strong className={styles.boardHead}>{gateState}</strong>
        <p className={styles.boardText}>
          {gateState === 'Offline'
            ? 'Silas cannot reach the core. The portals come back when it does.'
            : 'Silas cannot read the belt just now. It tries again by itself.'}
        </p>
      </>
    )
  }
  if (focus !== null) {
    return (
      <>
        <div className={styles.boardTitle}>
          <span className={styles.chip} style={{ borderColor: tone(focus.state.tone) }}>
            <GlyphIcon name={focus.glyph} size={24} />
          </span>
          <strong>{focus.name}</strong>
          {focus.state.word !== '' && (
            <span className={styles.word} style={{ color: tone(focus.state.tone) }}>
              {focus.state.word}
            </span>
          )}
        </div>
        {shown?.kind === 'view' ? (
          <div className={styles.glance} data-board-glance={shown.shape}>
            <Glance
              shape={shown.shape}
              state={shown.state}
              payload={shown.payload}
              src={shown.src}
              portalName={shown.name}
              rect={{ width: BOARD_INNER.width, height: BOARD_INNER.height - 52 }}
              updatedAt={shown.updatedAt}
            />
          </div>
        ) : (
          <p className={styles.boardText}>
            {focusView === undefined ? 'Nothing to show here.' : 'Reading…'}
          </p>
        )}
      </>
    )
  }
  const { head, parts } = beltSummary(belt)
  const next = dueRead.map(DuePayload).find((d) => d !== null) ?? null
  return (
    <>
      <span className={styles.eyebrow}>The belt</span>
      <strong className={styles.boardHead}>{head}</strong>
      <p className={styles.boardText}>{parts.join(' · ')}</p>
      <div className={styles.roster} aria-hidden="true">
        {belt.map((p) => (
          <span key={p.id} className={styles.chip} style={{ borderColor: tone(p.state.tone) }}>
            <GlyphIcon name={p.glyph} size={18} />
          </span>
        ))}
      </div>
      <ul className={styles.wants}>
        {belt
          .filter((p) => p.state.word !== '')
          .slice(0, 3)
          .map((p) => (
            <li key={p.id} style={{ color: tone(p.state.tone) }}>
              <b>{p.name}</b> {p.state.word.toLowerCase()}
            </li>
          ))}
      </ul>
      {next !== null && (
        <p className={styles.boardNext}>
          <b>Next</b> {next.state === '' ? next.title : `${next.title} · ${next.state}`}
        </p>
      )}
    </>
  )
}

function DoorOrb({
  portal,
  box,
  plate,
  open,
  forward,
  reduced,
  Sphere,
  onHover,
  onOpen,
}: {
  portal: Portal
  box: Rect
  plate: Rect | undefined
  open: boolean
  forward: boolean
  reduced: boolean
  Sphere: ComponentType<ArtSlotProps['orb.sphere']>
  onHover: (id: string | null) => void
  onOpen: () => void
}) {
  const { word, tone: t } = portal.state
  const hover = {
    onMouseEnter: () => {
      onHover(portal.id)
    },
    onMouseLeave: () => {
      onHover(null)
    },
  }
  const motion: CSSProperties = reduced
    ? { transition: 'none' }
    : {
        transition: `transform ${String(HOVER_MS)}ms ease-out`,
        ...(forward ? { transform: 'scale(1.12)' } : {}),
      }
  return (
    <>
      <div className={styles.socket} style={place(box)} data-forward={forward}>
        <button
          type="button"
          className={styles.orb}
          aria-label={word === '' ? portal.name : `${portal.name}, ${word}`}
          aria-pressed={open}
          data-portal={portal.id}
          style={{ borderColor: tone(t), ...motion }}
          {...hover}
          onFocus={() => {
            onHover(portal.id)
          }}
          onBlur={() => {
            onHover(null)
          }}
          onClick={onOpen}
        >
          <Sphere>
            <GlyphIcon name={portal.glyph} size={40} />
          </Sphere>
        </button>
      </div>
      {/* The button says the name and the state; the plate is for the eye. */}
      {plate !== undefined && (
        <div
          className={styles.plate}
          style={place(plate)}
          data-label={portal.id}
          data-forward={forward || open}
          aria-hidden="true"
          onClick={onOpen}
          {...hover}
        >
          <NamePlate name={portal.name} word={word} tone={t} size="door" />
        </div>
      )}
    </>
  )
}

export interface DoorProps {
  rects: { gate: Rect; door: DoorRects; orbs: Rect[]; labels?: Rect[] | undefined }
  data: SceneData
  core: SlotCore | null
  /** The portal whose body is open, and whether it is inside the doorway. */
  open: string | null
  inside: boolean
  hover: string | null
  reduced: boolean
  busy: boolean
  glow: boolean
  /** "Offline" or "Not responding", in words; null while all is well. */
  gateState: string | null
  onHover: (id: string | null) => void
  onOpen: (id: string) => void
  hub: {
    ref: Ref<HTMLButtonElement>
    onClick: () => void
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void
  }
  all: { ref: Ref<HTMLButtonElement>; expanded: boolean; onClick: () => void }
}

/** The door, its shelf, the belt's orbs and their plates. */
export function Door(props: DoorProps) {
  const { rects, data, open, inside, hover, reduced, gateState } = props
  const { gate, door } = rects
  const { 'gate.bench': Bench, 'orb.sphere': Sphere } = useArtSlots()
  const k = door.scale
  // The shell's rects inside the door, in the door's own px (it is drawn at 760 by 1000, scaled).
  const local = (r: Rect): CSSProperties => ({
    left: (r.x - gate.x) / k,
    top: (r.y - gate.y) / k,
    width: r.width / k,
    height: r.height / k,
  })
  const focus = hover === null ? null : (data.belt.find((p) => p.id === hover) ?? null)
  const opened = open === null ? null : (data.portals.find((p) => p.id === open) ?? null)
  const still = reduced || gateState !== null
  const shelf = door.shelf
  const tierHeight = shelf.height / Math.max(1, door.tiers.length)
  return (
    <>
      <section
        className={styles.door}
        style={{ left: gate.x, top: gate.y, transform: `scale(${String(k)})` }}
        aria-label="The gate"
        data-entered={inside}
        data-offline={gateState !== null}
        data-lit={hover !== null || open !== null}
        data-still={still}
      >
        {/* First in the keyboard's order (section 10): the gold action, then the collection. */}
        <button
          ref={props.hub.ref}
          type="button"
          className={styles.hub}
          style={local(door.controls.hub)}
          onClick={props.hub.onClick}
          onKeyDown={props.hub.onKeyDown}
        >
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            <path
              d="M5 21V10a7 7 0 0 1 14 0v11M3 21h18M12 3v18"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </svg>
          Open the hub
        </button>
        <button
          ref={props.all.ref}
          type="button"
          className={styles.all}
          style={local(door.controls.all)}
          aria-expanded={props.all.expanded}
          onClick={props.all.onClick}
        >
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            {[5, 12, 19].flatMap((x) =>
              [5, 12, 19].map((y) => (
                <circle
                  key={`${String(x)}-${String(y)}`}
                  cx={x}
                  cy={y}
                  r="2.4"
                  fill="currentColor"
                />
              )),
            )}
          </svg>
          All portals
        </button>
        <div className={styles.inside} aria-hidden={inside}>
          <div className={styles.field}>
            <div className={styles.half}>
              <img src={SCENE_LAYERS.field.src} alt="" draggable={false} />
            </div>
            <span className={styles.fieldL} style={FIELD_L} />
            <span className={styles.fieldR} style={FIELD_R} />
          </div>
          <img className={styles.wallL} src={SCENE_LAYERS.wall.src} alt="" draggable={false} />
          <img className={styles.wallR} src={SCENE_LAYERS.wall.src} alt="" draggable={false} />
          {!inside && gateState === null && (
            <div className={styles.bench}>
              <Bench busy={props.busy} />
            </div>
          )}
          {!inside && (
            <>
              <svg className={styles.chains} viewBox="0 0 760 1000" aria-hidden="true">
                <path d="M196 196V139M564 196V139" />
              </svg>
              <div
                className={styles.board}
                style={local(door.board)}
                role="status"
                aria-live={focus === null ? undefined : 'off'}
                data-board={gateState !== null ? 'state' : focus === null ? 'idle' : 'focus'}
              >
                <Board belt={data.belt} focus={focus} gateState={gateState} core={props.core} />
              </div>
            </>
          )}
          {inside && opened !== null && (
            <div className={styles.tympanum}>
              <span className={styles.chip} style={{ borderColor: tone(opened.state.tone) }}>
                <GlyphIcon name={opened.glyph} size={24} />
              </span>
              <strong>{opened.name}</strong>
              <span>Open in the doorway</span>
            </div>
          )}
        </div>
        <div className={styles.crown} aria-hidden="true">
          <img src={SCENE_LAYERS.ring.src} alt="" draggable={false} />
        </div>
        <span className={styles.jambL} style={JAMB_L} aria-hidden="true" />
        <span className={styles.jambR} style={JAMB_R} aria-hidden="true" />
        <span className={styles.plinthL} aria-hidden="true" />
        <span className={styles.plinthR} aria-hidden="true" />
        <span className={styles.gem} aria-hidden="true" data-glow={props.glow} />
      </section>
      {/* The shelf: one rect of the region; every socket, orb and plate lies inside it. */}
      <div className={styles.shelf} style={place(shelf)} aria-hidden="true" data-shelf>
        {door.tiers.map((_, row) => (
          <div key={row} className={styles.tier} style={{ top: row * tierHeight }}>
            <span className={styles.track} />
          </div>
        ))}
        {door.sockets.slice(data.belt.length).map((r, i) => (
          <span
            key={i}
            className={styles.empty}
            style={place({ ...r, x: r.x - shelf.x, y: r.y - shelf.y })}
            data-socket="empty"
          />
        ))}
      </div>
      {data.belt.map((p, i) => {
        const box = rects.orbs[i]
        if (box === undefined) return null
        return (
          <DoorOrb
            key={p.id}
            portal={p}
            box={box}
            plate={rects.labels?.[i]}
            open={open === p.id}
            forward={hover === p.id}
            reduced={reduced}
            Sphere={Sphere}
            onHover={props.onHover}
            onOpen={() => {
              props.onOpen(p.id)
            }}
          />
        )
      })}
    </>
  )
}
