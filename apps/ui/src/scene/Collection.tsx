// The collection (#390): every portal with a widget, five tiles a row when they fit, as the
// designer's prototype of 2026-11-08 has it. `/` focuses the search, the arrows move between
// tiles, Enter opens one; the current tile has the gold ring and a side preview. It fills the
// place the shell gives it (#466), the outside stage's, which is in the scene window's region
// while it is open: opaque, the grid scrolling inside, the preview column never cut. It writes
// nothing: "Arrange in the hub" enters the hub (the belt is equipped on its Desktop page, ADR-0030). A
// portal that is off (#617) shows unlit, last; choosing it offers "Switch on in the hub", which
// enters the hub at `portals/<id>`: that portal's page once the hub has one (#616); until then the
// hub shows the page it falls back to, which has the switches. No body opens for it.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Portal } from './data.ts'
import { GlyphIcon } from './glyphs.tsx'
import type { Rect } from './slots/SlotRail.tsx'
import styles from './Scene.module.css'

/** At most this many tiles a row. */
export const COLUMNS = 5
/** The panel's padding, the gap before the preview, the preview's width (Scene.module.css). */
const PAD = 16
const GAP = 12
export const PREVIEW = 180
/** The grid's own padding and gap, and the narrowest tile that holds a name. */
const GRID_PAD = 4
const TILE_GAP = 8
const TILE_MIN = 88

/** How many tiles a row fit in a panel this wide: five at most, one at least. */
export function columnsFor(width: number): number {
  const grid = width - 2 * PAD - GAP - PREVIEW - 2 * GRID_PAD
  return Math.max(1, Math.min(COLUMNS, Math.floor((grid + TILE_GAP) / (TILE_MIN + TILE_GAP))))
}

export function Collection({
  portals,
  equipped,
  arrived,
  rect,
  onOpen,
  onSwitchOn,
  onArrange,
}: {
  portals: readonly Portal[]
  equipped: ReadonlySet<string>
  arrived: ReadonlySet<string>
  /** Its place: the shell's, or fallbackRects' with no shell. */
  rect: Rect
  onOpen: (id: string) => void
  /** An off portal's way back: the hub on its page. */
  onSwitchOn: (id: string) => void
  onArrange: () => void
}) {
  const columns = columnsFor(rect.width)
  const STEP: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -columns,
    ArrowDown: columns,
  }
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState(0)
  const search = useRef<HTMLInputElement>(null)
  const switchOn = useRef<HTMLButtonElement>(null)
  // Each choice of an off portal moves the keyboard to its "Switch on in the hub".
  const [offered, setOffered] = useState(0)
  useEffect(() => {
    if (offered > 0) switchOn.current?.focus()
  }, [offered])
  const tiles = useRef<(HTMLButtonElement | null)[]>([])
  const q = query.trim().toLowerCase()
  const shown = portals.filter((p) => p.name.toLowerCase().includes(q))
  const index = Math.min(current, Math.max(0, shown.length - 1))
  const picked = shown[index]

  useEffect(() => {
    search.current?.focus()
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === '/' && e.target !== search.current) {
        e.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  const move = (e: KeyboardEvent) => {
    const step = STEP[e.key]
    if (step === undefined || shown.length === 0) return
    e.preventDefault()
    // Up from the first row goes back to the search.
    if (index + step < 0 && step === -columns) {
      search.current?.focus()
      return
    }
    const next = Math.min(shown.length - 1, Math.max(0, index + step))
    setCurrent(next)
    tiles.current[next]?.focus()
  }

  return (
    <section
      className={styles.collection}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
      aria-label="All portals"
    >
      <div className={styles.collectionMain}>
        <input
          ref={search}
          type="search"
          className={styles.search}
          aria-label="Search portals"
          placeholder="Search portals  /"
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value)
            setCurrent(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              tiles.current[index]?.focus()
            }
          }}
        />
        <div
          role="group"
          aria-label="Portals"
          className={styles.grid}
          style={{ gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))` }}
          onKeyDown={move}
        >
          {shown.map((p, i) => (
            <button
              key={p.id}
              ref={(el) => {
                tiles.current[i] = el
              }}
              type="button"
              className={styles.tile}
              tabIndex={i === index ? 0 : -1}
              aria-label={[p.name, p.state.word, equipped.has(p.id) ? 'Equipped' : '']
                .filter((w) => w !== '')
                .join(', ')}
              aria-current={i === index}
              data-off={p.state.off || undefined}
              data-arrived={arrived.has(p.id) || undefined}
              onFocus={() => {
                setCurrent(i)
              }}
              onClick={() => {
                setCurrent(i)
                // Off: the preview's "Switch on in the hub" takes the keyboard; nothing opens.
                if (p.state.off) setOffered((n) => n + 1)
                else onOpen(p.id)
              }}
            >
              <GlyphIcon name={p.glyph} size={32} />
              <span className={styles.tileName}>{p.name}</span>
              {p.state.word !== '' && (
                <span
                  className={styles.tileState}
                  style={{ color: `var(--wb-tone-${p.state.tone})` }}
                >
                  {p.state.word}
                </span>
              )}
              {equipped.has(p.id) && <span className={styles.equipped}>Equipped</span>}
            </button>
          ))}
          {shown.length === 0 && <p className={styles.muted}>No portal matches.</p>}
        </div>
      </div>
      <aside className={styles.preview} aria-label="Preview">
        {picked !== undefined && (
          <>
            <GlyphIcon name={picked.glyph} />
            <strong>{picked.name}</strong>
            <span className={styles.muted}>
              {picked.state.word === '' ? '—' : picked.state.word}
            </span>
            {picked.state.off ? (
              <button
                ref={switchOn}
                type="button"
                className={styles.entryButton}
                onClick={() => {
                  onSwitchOn(picked.id)
                }}
              >
                Switch on in the hub
              </button>
            ) : (
              <button
                type="button"
                className={styles.entryButton}
                onClick={() => {
                  onOpen(picked.id)
                }}
              >
                Open
              </button>
            )}
          </>
        )}
        <button type="button" className={styles.linkButton} onClick={onArrange}>
          Arrange in the hub
        </button>
      </aside>
    </section>
  )
}
