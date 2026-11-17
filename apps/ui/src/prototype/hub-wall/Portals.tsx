// The Portals page: a wall of sockets. Each cluster is a shelf, each portal a socket over its
// name plate, with its state word and its lever on the plate. In a short window, or past 21
// portals, the shelves turn into compact rows (compactRows in data.ts). Dev only (#582, B).
import { useLayoutEffect, useRef, useState } from 'react'
import {
  CLUSTERS,
  columnsFor,
  compactRows,
  shelfSpan,
  stateOf,
  TILE_GAP,
  type WallPortal,
} from './data.ts'
import type { WallProps } from './HubWall.tsx'
import { Lever, Orb, toneVar } from './parts.tsx'
import { PortalRow } from './Portal.tsx'
import s from './wall.module.css'

/** The search field appears from this many tiles up. */
const SEARCH_FROM = 12

const FILTERS = ['All', 'On', 'Off', 'Needs you'] as const
type Filter = (typeof FILTERS)[number]

const needsYou = (p: WallPortal, on: boolean) =>
  on && (p.health === 'setup' || p.health === 'failing')

const onResize = (cb: () => void) => {
  window.addEventListener('resize', cb)
  return () => {
    window.removeEventListener('resize', cb)
  }
}

export function PortalsPage(props: WallProps) {
  const { portals, more, on, flip } = props
  const [find, setFind] = useState('')
  const [filter, setFilter] = useState<Filter>('All')
  // Shelves sit side by side where they fit, so the wall's width is used: the columns are counted
  // from the wall's own width, and a shelf spans as many as it has portals.
  const wall = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(6)
  const [height, setHeight] = useState(() => window.innerHeight)
  useLayoutEffect(
    () =>
      onResize(() => {
        setHeight(window.innerHeight)
      }),
    [],
  )
  // The density follows the window and the number of portals, never the filter or the search.
  const rows = compactRows(height, portals.length)
  useLayoutEffect(() => {
    const el = wall.current
    if (el === null) return
    const measure = () => {
      setColumns(columnsFor(el.clientWidth))
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => {
      watch.disconnect()
    }
  }, [rows])
  const isOn = (p: WallPortal) => on[p.id] ?? p.on
  const count: Record<Filter, number> = {
    All: portals.length,
    On: portals.filter(isOn).length,
    Off: portals.filter((p) => !isOn(p)).length,
    'Needs you': portals.filter((p) => needsYou(p, isOn(p))).length,
  }
  const shown = portals.filter((p) => {
    if (!p.name.toLowerCase().includes(find.trim().toLowerCase())) return false
    if (filter === 'On') return isOn(p)
    if (filter === 'Off') return !isOn(p)
    if (filter === 'Needs you') return needsYou(p, isOn(p))
    return true
  })
  const head = (id: string, title: string, n: number, off: number, long: boolean) => (
    <div className={s.shelfHead}>
      <h2 id={id}>{title}</h2>
      <i aria-hidden="true" />
      <span>
        {long && `${String(n)} portals`}
        {long && off > 0 && ', '}
        {off > 0 && `${String(off)} off`}
      </span>
    </div>
  )
  return (
    <div className={s.page}>
      <header className={s.pageHead}>
        <div>
          <h1>Portals</h1>
          <p>
            {count.On} of {count.All} switched on
          </p>
        </div>
        <div className={s.tools}>
          <span role="radiogroup" aria-label="Show" className={s.seg}>
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                role="radio"
                aria-checked={f === filter}
                onClick={() => {
                  setFilter(f)
                }}
              >
                {f} <b>{count[f]}</b>
              </button>
            ))}
          </span>
          {portals.length >= SEARCH_FROM && (
            <input
              type="search"
              className={s.input}
              aria-label="Find a portal"
              placeholder="Find a portal"
              value={find}
              onChange={(e) => {
                setFind(e.target.value)
              }}
            />
          )}
        </div>
      </header>
      {shown.length === 0 && <p className={s.muted}>No portal matches.</p>}
      {rows ? (
        <div className={s.rowShelves}>
          {CLUSTERS.map((c) => {
            const list = shown.filter((p) => p.cluster === c.id)
            if (list.length === 0) return null
            const off = list.filter((p) => !isOn(p)).length
            return (
              <section key={c.id} aria-labelledby={`shelf-${c.id}`}>
                {head(`shelf-${c.id}`, c.title, list.length, off, true)}
                <ul className={s.rows}>
                  {list.map((p) => (
                    <PortalRow key={p.id} portal={p} more={more} on={on} flip={flip} everyWord />
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
      ) : (
        <div
          ref={wall}
          className={s.shelves}
          style={{
            gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))`,
            gap: `14px ${String(TILE_GAP)}px`,
          }}
        >
          {CLUSTERS.map((c) => {
            const tiles = shown.filter((p) => p.cluster === c.id)
            if (tiles.length === 0) return null
            const off = tiles.filter((p) => !isOn(p)).length
            const span = shelfSpan(tiles.length, columns)
            return (
              <section
                key={c.id}
                className={s.shelf}
                aria-labelledby={`shelf-${c.id}`}
                style={{ gridColumn: `span ${String(span)}` }}
              >
                {head(`shelf-${c.id}`, c.title, tiles.length, off, span > 2)}
                <ul
                  className={s.tiles}
                  style={{
                    gridTemplateColumns: `repeat(${String(span)}, minmax(0, 1fr))`,
                    gap: TILE_GAP,
                  }}
                >
                  {tiles.map((p, i) => {
                    const state = stateOf(p, isOn(p))
                    return (
                      <li
                        key={p.id}
                        className={s.tile}
                        data-off={!isOn(p) || undefined}
                        data-start={i % span === 0 || undefined}
                        data-end={i % span === span - 1 || i === tiles.length - 1 || undefined}
                      >
                        <Orb glyph={p.glyph} tone={state.tone} size={72} off={!isOn(p)} />
                        <div className={s.plate}>
                          <a className={s.plateName} href={`#page=portal&id=${p.id}${more}`}>
                            {p.name}
                          </a>
                          <span className={s.word} style={{ color: toneVar(state.tone) }}>
                            {state.word}
                          </span>
                          <Lever
                            label={p.name}
                            on={isOn(p)}
                            onChange={(next) => {
                              flip(p.id, next)
                            }}
                          />
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
