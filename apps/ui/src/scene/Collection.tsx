// The collection behind the gate (#390): every portal with a widget, five tiles a row, as the
// designer's prototype of 2026-11-08 has it. `/` focuses the search, the arrows move between
// tiles, Enter opens one; the current tile has the gold ring and a side preview. It writes
// nothing: "Arrange in the hub" opens the Widgets page, where the belt is equipped (ADR-0030).
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Portal } from './data.ts'
import { GlyphIcon } from './glyphs.tsx'
import type { Rect } from './slots/SlotRail.tsx'
import styles from './Scene.module.css'

export const COLUMNS = 5
const WIDTH = 760
const HEIGHT = 440

const STEP: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -COLUMNS,
  ArrowDown: COLUMNS,
}

export function Collection({
  portals,
  equipped,
  arrived,
  gate,
  onOpen,
  onArrange,
}: {
  portals: readonly Portal[]
  equipped: ReadonlySet<string>
  arrived: ReadonlySet<string>
  /** The ring: the panel is centred over it, kept inside the window. */
  gate: Rect
  onOpen: (id: string) => void
  onArrange: () => void
}) {
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState(0)
  const search = useRef<HTMLInputElement>(null)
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
    if (index + step < 0 && step === -COLUMNS) {
      search.current?.focus()
      return
    }
    const next = Math.min(shown.length - 1, Math.max(0, index + step))
    setCurrent(next)
    tiles.current[next]?.focus()
  }

  const left = Math.max(8, Math.min(gate.x + gate.width / 2 - WIDTH / 2, innerWidth - WIDTH - 8))
  const top = Math.max(8, Math.min(gate.y + gate.height / 2 - HEIGHT / 2, innerHeight - HEIGHT - 8))
  return (
    <section
      className={styles.collection}
      style={{ left, top, width: WIDTH, maxHeight: HEIGHT }}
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
        <div role="group" aria-label="Portals" className={styles.grid} onKeyDown={move}>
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
              aria-disabled={p.state.off}
              data-arrived={arrived.has(p.id) || undefined}
              onFocus={() => {
                setCurrent(i)
              }}
              onClick={() => {
                setCurrent(i)
                if (!p.state.off) onOpen(p.id)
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
            <button
              type="button"
              className={styles.entryButton}
              disabled={picked.state.off}
              onClick={() => {
                onOpen(picked.id)
              }}
            >
              Open
            </button>
          </>
        )}
        <button type="button" className={styles.linkButton} onClick={onArrange}>
          Arrange in the hub
        </button>
      </aside>
    </section>
  )
}
