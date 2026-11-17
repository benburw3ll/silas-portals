// The belt on a small door (#596): the shelf of the desktop's tower door (#595) at a small size,
// one socket per place up to the limit, each orb with its name plate, arranged by hand. Drag an
// orb along the shelf to move it, off the shelf to unequip it, a listed portal onto a socket to
// equip it there; or from the keyboard (Space or Enter picks up, the arrows move, Enter drops,
// Escape puts back, Delete unequips, Enter on a listed portal equips). Every change saves at once
// through `onSave` (PATCH /v1/layout/scene/belt); a refused save puts the shelf back and says why.
// Self-contained: it takes the belt, the portals and a save, and owns nothing else of the page.
import { Button, SCENE_LAYERS } from '@silas/ui'
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { GlyphIcon } from '../scene/glyphs.tsx'
import { NamePlate } from '../scene/Plate.tsx'
import styles from './BeltEditor.module.css'

/** One change at a time, as PATCH /v1/layout/scene/belt takes it. */
export type BeltPatchOut = { order: string[] } | { limit: number }
export interface Box {
  x: number
  y: number
  width: number
  height: number
}
/** The belt's limit: 1 to 12 (core's MAX_BELT). */
export const MAX_BELT = 12

/** `order` with `id` at `index` (taken out first if it was there), never past its end. */
export function moveTo(order: readonly string[], id: string, index: number): string[] {
  const rest = order.filter((o) => o !== id)
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, id)
  return rest
}

/**
 * Where a drag lands, from the pointer and the rects measured when it began: 'off' outside the
 * shelf, else the socket nearest the pointer (by its centre). Pure, so tests feed it rects.
 */
export function dropAt(p: { x: number; y: number }, shelf: Box, sockets: Box[]): number | 'off' {
  const inside =
    p.x >= shelf.x &&
    p.x <= shelf.x + shelf.width &&
    p.y >= shelf.y &&
    p.y <= shelf.y + shelf.height
  if (!inside || sockets.length === 0) return 'off'
  let best = 0
  let far = Infinity
  sockets.forEach((s, i) => {
    const d = Math.hypot(p.x - (s.x + s.width / 2), p.y - (s.y + s.height / 2))
    if (d < far) [best, far] = [i, d]
  })
  return best
}

const box = (el: Element | null): Box => {
  const r = el?.getBoundingClientRect()
  return { x: r?.x ?? 0, y: r?.y ?? 0, width: r?.width ?? 0, height: r?.height ?? 0 }
}

interface Drag {
  id: string
  from: 'belt' | 'list'
  start: { x: number; y: number }
  moved: boolean
  at: number | 'off'
  shelf: Box
  sockets: Box[]
}

export function BeltEditor({
  belt,
  portals,
  onSave,
  measure,
}: {
  belt: { limit: number; order: string[] }
  /** Each portal with its orb's glyph (#614); one without shows the generic glyph. */
  portals: { id: string; name: string; on: boolean; glyph?: string }[]
  /** Saves one change; rejects when core refuses it. */
  onSave: (patch: BeltPatchOut) => Promise<unknown>
  /** The shelf's and the sockets' rects when a drag begins; the page measures them. */
  measure?: () => { shelf: Box; sockets: Box[] }
}) {
  const [local, setLocal] = useState<string[] | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [picked, setPicked] = useState<{ id: string; index: number } | null>(null)
  const [said, say] = useState('')
  const shelfRef = useRef<HTMLDivElement>(null)
  const orbs = useRef(new Map<string, HTMLButtonElement>())
  const dragged = useRef(false)
  const order = local ?? belt.order
  const limit = Math.max(belt.limit, order.length)
  const names = new Map(portals.map((p) => [p.id, p.name]))
  const nameOf = (id: string) => names.get(id) ?? id
  const glyphs = new Map(portals.map((p) => [p.id, p.glyph ?? 'generic']))
  const rest = portals.filter((p) => !order.includes(p.id))
  const full = order.length >= belt.limit
  const place = (i: number) => `place ${String(i + 1)} of ${String(belt.limit)}`

  // One save at a time: a change while one is on its way waits for it, so a refusal always puts
  // the shelf back to what core holds and never undoes a later change.
  const [busy, setBusy] = useState(false)
  const save = (patch: BeltPatchOut, done: string) => {
    if (busy) {
      say('Still saving the last change')
      return
    }
    setBusy(true)
    if ('order' in patch) setLocal(patch.order)
    onSave(patch).then(
      () => {
        setBusy(false)
        setLocal(null)
        say(done)
      },
      (err: unknown) => {
        setBusy(false)
        setLocal(null)
        const why = err instanceof Error ? err.message : 'core refused it'
        say(`Not saved: ${why}. The shelf is back as it was.`)
      },
    )
  }
  const reorder = (id: string, index: number) => {
    const next = moveTo(order, id, index)
    if (next.join() === order.join()) say(`${nameOf(id)} stays at ${place(order.indexOf(id))}`)
    else save({ order: next }, `${nameOf(id)} moved to ${place(next.indexOf(id))}`)
  }
  const unequip = (id: string) => {
    const i = order.indexOf(id)
    const next = order[i + 1] ?? order[i - 1]
    save({ order: order.filter((o) => o !== id) }, `${nameOf(id)} unequipped`)
    // The keyboard stays on the shelf: on the orb that takes its place, or the one before it.
    if (next !== undefined) setTimeout(() => orbs.current.get(next)?.focus(), 0)
  }
  const equip = (id: string, index: number) => {
    if (full) {
      say(`The belt is full: add a socket or unequip a portal first`)
      return
    }
    const next = moveTo(order, id, index)
    save({ order: next }, `${nameOf(id)} equipped at ${place(next.indexOf(id))}`)
  }

  // A keyboard pick keeps its orb focused while it moves along the shelf.
  useEffect(() => {
    if (picked !== null) orbs.current.get(picked.id)?.focus()
  }, [picked])

  // What the shelf shows: the belt, with a drag's or a pick's own preview. An orb dragged off the
  // shelf stays in its socket, dimmed, until it is dropped: the element under the pointer stays.
  let shown = order
  if (picked !== null) shown = moveTo(order, picked.id, picked.index)
  else if (drag?.moved === true && drag.from === 'belt') {
    if (drag.at !== 'off') shown = moveTo(order, drag.id, drag.at)
  } else if (drag?.moved === true && drag.at !== 'off' && !full) {
    shown = moveTo(order, drag.id, drag.at)
  }

  const begin = (e: ReactPointerEvent<HTMLElement>, id: string, from: Drag['from']) => {
    if (e.button !== 0) return
    dragged.current = false
    const m = measure?.() ?? {
      shelf: box(shelfRef.current),
      sockets: [...(shelfRef.current?.querySelectorAll('[data-socket]') ?? [])].map(box),
    }
    // jsdom has no pointer capture; a browser keeps the drag's events on the dragged element.
    if ('setPointerCapture' in e.currentTarget) e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ id, from, start: { x: e.clientX, y: e.clientY }, moved: false, at: 'off', ...m })
  }
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    if (drag === null) return
    const moved = drag.moved || Math.hypot(e.clientX - drag.start.x, e.clientY - drag.start.y) > 4
    setDrag({
      ...drag,
      moved,
      at: dropAt({ x: e.clientX, y: e.clientY }, drag.shelf, drag.sockets),
    })
  }
  const end = () => {
    if (drag === null) return
    setDrag(null)
    // The click a drag ends in is not an equip of its own.
    dragged.current = drag.moved
    setTimeout(() => {
      dragged.current = false
    }, 0)
    if (!drag.moved) return
    if (drag.from === 'belt') {
      if (drag.at === 'off') unequip(drag.id)
      else reorder(drag.id, drag.at)
    } else if (drag.at !== 'off') equip(drag.id, drag.at)
  }
  const dragging = {
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: () => {
      setDrag(null)
    },
  }

  const onOrbKey = (e: KeyboardEvent<HTMLButtonElement>, id: string) => {
    const at = picked?.id === id ? picked.index : order.indexOf(id)
    const last = order.length - 1
    if (picked?.id !== id) {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        setPicked({ id, index: at })
        say(`${nameOf(id)} picked up at ${place(at)}. Arrows move it, Enter drops, Escape cancels`)
      } else if (e.key === 'Delete') {
        e.preventDefault()
        unequip(id)
      }
      return
    }
    e.preventDefault()
    if (
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowRight' ||
      e.key === 'ArrowDown'
    ) {
      const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1
      const index = Math.max(0, Math.min(last, at + step))
      setPicked({ id, index })
      say(`${nameOf(id)} over ${place(index)}`)
    } else if (e.key === 'Enter' || e.key === ' ') {
      setPicked(null)
      reorder(id, at)
    } else if (e.key === 'Escape') {
      setPicked(null)
      say(`${nameOf(id)} put back at ${place(order.indexOf(id))}`)
    } else if (e.key === 'Delete') {
      setPicked(null)
      unequip(id)
    }
  }

  const setLimit = (n: number) => {
    save({ limit: n }, `The belt holds ${String(n)} ${n === 1 ? 'orb' : 'orbs'}`)
  }

  return (
    <section className={styles.editor} aria-labelledby="belt-editor-title" {...dragging}>
      <h3 id="belt-editor-title">The belt</h3>
      <p className={styles.hint} id="belt-editor-hint">
        Drag an orb along the shelf to move it, or off the shelf to unequip it; drag a portal onto a
        socket to equip it. From the keyboard: Space picks an orb up, the arrows move it, Enter
        drops it, Escape puts it back, Delete unequips it.
      </p>
      <div className={styles.stage}>
        {/* A small door: the ring's top half as its crown, as on the desktop. */}
        <div className={styles.door} aria-hidden="true">
          <img src={SCENE_LAYERS.ring.src} alt="" draggable={false} />
        </div>
        <div className={styles.limit}>
          <Button
            aria-label="One socket fewer"
            disabled={busy || belt.limit <= 1 || full}
            onClick={() => {
              setLimit(belt.limit - 1)
            }}
          >
            −
          </Button>
          <span>
            {belt.limit} {belt.limit === 1 ? 'socket' : 'sockets'}
          </span>
          <Button
            aria-label="One socket more"
            disabled={busy || belt.limit >= MAX_BELT}
            onClick={() => {
              setLimit(belt.limit + 1)
            }}
          >
            +
          </Button>
        </div>
      </div>
      <div
        ref={shelfRef}
        className={styles.shelf}
        role="list"
        aria-label="On the belt"
        data-dragging={drag?.moved === true}
        data-off={drag?.moved === true && drag.at === 'off'}
      >
        {Array.from({ length: limit }, (_, i) => {
          const id = shown[i]
          if (id === undefined) {
            return (
              <div key={`empty-${String(i)}`} className={styles.cell} role="listitem" data-socket>
                <span className={styles.socket} data-empty aria-label={`Empty, ${place(i)}`} />
              </div>
            )
          }
          const lifted = picked?.id === id || (drag?.moved === true && drag.id === id)
          return (
            <div
              key={id}
              className={styles.cell}
              role="listitem"
              data-socket
              data-lifted={lifted}
              data-leaving={lifted && drag?.at === 'off'}
            >
              <span className={styles.socket}>
                <button
                  ref={(el) => {
                    if (el === null) orbs.current.delete(id)
                    else orbs.current.set(id, el)
                  }}
                  type="button"
                  className={styles.orb}
                  aria-label={`${nameOf(id)}, ${place(i)}`}
                  aria-describedby="belt-editor-hint"
                  aria-pressed={picked?.id === id}
                  data-portal={id}
                  onPointerDown={(e) => {
                    begin(e, id, 'belt')
                  }}
                  onKeyDown={(e) => {
                    onOrbKey(e, id)
                  }}
                  onBlur={(e) => {
                    // Tabbing away puts it back; its own move along the shelf does not.
                    if (picked?.id === id && e.relatedTarget !== null) setPicked(null)
                  }}
                >
                  <GlyphIcon name={glyphs.get(id) ?? 'generic'} size={28} />
                </button>
              </span>
              <NamePlate name={nameOf(id)} word="" tone="good" size="classic" />
            </div>
          )
        })}
      </div>
      {full && <p className={styles.hint}>The belt is full: add a socket to equip another.</p>}
      <ul aria-label="In the collection only" className={styles.rest}>
        {rest.map((p) => (
          <li key={p.id}>
            {p.on ? (
              <button
                type="button"
                className={styles.portal}
                aria-label={`Equip ${p.name}`}
                disabled={busy || full}
                onPointerDown={(e) => {
                  begin(e, p.id, 'list')
                }}
                onClick={() => {
                  if (dragged.current) dragged.current = false
                  else equip(p.id, order.length)
                }}
              >
                {p.name}
              </button>
            ) : (
              <span className={styles.off}>
                {p.name} <small>Off</small>
              </span>
            )}
          </li>
        ))}
      </ul>
      <p className={styles.said} role="status" aria-live="polite">
        {said}
      </p>
    </section>
  )
}
