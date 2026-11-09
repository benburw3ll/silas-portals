// The desktop scene (#390, ADR-0030; docs/design/desktop-scene.md sections 4, 6 and 8): the gate
// at the shell's ring rect, the belt of orbs at its orb rects and the glance slots (#391). Plain
// glass here; the art issue (#394) dresses it. The page writes nothing: the belt is arranged in
// the hub's Widgets page.
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { type Portal, STATE_WORDS, useSceneData } from './data.ts'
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
  inGate: boolean
}

/** The shell's scene commands; no-ops outside the app. */
export interface SceneShell {
  focus(plugin: string | null): void
  enter(page: string | null): void
}

const REDUCED = '(prefers-reduced-motion: reduce)'
export const HOVER_MS = 150
/** The hub page the gate's entry opens. */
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
  onHover,
  onOpen,
}: {
  portal: Portal
  box: Rect
  open: boolean
  forward: boolean
  reduced: boolean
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
        <GlyphIcon name={portal.glyph} />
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
  const [hover, setHover] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (rects.focusOpen !== null) shell.focus(null)
      else if (rects.inGate) shell.enter(null)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [rects, shell])

  const ring = rects.inGate ? rects.entered : rects.gate
  const open = (id: string) => {
    shell.focus(rects.focusOpen === id ? null : id)
  }
  const gateState = !data.online
    ? STATE_WORDS.offline
    : data.error === null
      ? null
      : STATE_WORDS.failing
  return (
    <>
      <section className={styles.gate} style={place(ring)} aria-label="The gate">
        <div className={styles.socket} />
        {gateState !== null && (
          <span className={styles.gateState} role="status">
            {gateState}
          </span>
        )}
        <div className={styles.entry}>
          <button
            type="button"
            className={styles.entryButton}
            onClick={() => {
              shell.enter(HUB_PAGE)
            }}
          >
            Open the hub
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
            onHover={setHover}
            onOpen={() => {
              open(p.id)
            }}
          />
        )
      })}
      <SlotRail rects={rects.slots} slots={data.slots} />
    </>
  )
}
