// The hub's Portals page (docs/design/v1-screens.md, section 7, "The Portals page"): every portal
// in sight on shelves by cluster, each a socketed orb over a name plate with its state word and
// its lever; a filter and, from twelve portals, a search. In a short window or past 21 portals the
// shelves turn into compact rows. The switch is the one `PortalsCard` had (#201), in words and
// behaviour: the same PATCH, "on after the restart" and the "Saved. Core restarts…" line.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Lever } from '@silas/ui'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { coreKey, Layout, PortalStates, PortalSwitches, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { PortalOrb, PortalRow } from './PortalParts.tsx'
import own from './PortalsPage.module.css'
import { portalHref } from './route.ts'
import {
  columnsFor,
  compactRows,
  portalState,
  SEARCH_FROM,
  type Shelf,
  shelfSpan,
  SHELVES,
  TILE_GAP,
} from './wall.ts'

export const SWITCHES = '/v1/plugins/switches'

const FILTERS = ['All', 'On', 'Off', 'Needs you'] as const
type Filter = (typeof FILTERS)[number]
const ARROW_STEP: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
}

type Switch = PortalSwitches['plugins'][number]

/** The window's height, kept as it changes: the density rule reads it. */
function useWindowHeight() {
  const [height, setHeight] = useState(() => window.innerHeight)
  useLayoutEffect(() => {
    const onResize = () => {
      setHeight(window.innerHeight)
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
    }
  }, [])
  return height
}

export function PortalsPage() {
  const client = useCore()
  const queryClient = useQueryClient()
  const switches = useCoreGet(SWITCHES, PortalSwitches)
  const layout = useCoreGet('/v1/layout', Layout)
  const status = useCoreGet('/v1/portals/status', PortalStates)
  const save = useMutation<PortalSwitches, CoreError, { id: string; on: boolean }>({
    mutationFn: ({ id, on }) =>
      client.request('PATCH', `${SWITCHES}/${encodeURIComponent(id)}`, PortalSwitches, {
        body: { on },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(coreKey(SWITCHES), data)
    },
  })
  const [find, setFind] = useState('')
  const [filter, setFilter] = useState<Filter>('All')
  const height = useWindowHeight()
  const data = switches.data
  const portals = data?.plugins ?? []
  // The same cluster a widget sits in on the Desktop page; a portal with no widget has no shelf
  // on the desktop.
  const saved = new Map((layout.data?.widgets ?? []).map((w) => [w.widget, w.cluster]))
  const shelfOf = (p: Switch): Shelf =>
    p.widget ? (saved.get(p.id) ?? layout.data?.defaultClusters[p.id] ?? 'body') : 'none'
  const statuses = new Map((status.data?.portals ?? []).map((s) => [s.id, s.status]))
  const stateOf = (p: Switch) => portalState(p, statuses.get(p.id))
  const count: Record<Filter, number> = {
    All: portals.length,
    On: portals.filter((p) => p.on).length,
    Off: portals.filter((p) => !p.on).length,
    'Needs you': portals.filter((p) => stateOf(p).needsYou).length,
  }
  const needle = find.trim().toLowerCase()
  const shown = portals.filter((p) => {
    if (needle !== '' && !p.name.toLowerCase().includes(needle)) return false
    if (filter === 'On') return p.on
    if (filter === 'Off') return !p.on
    if (filter === 'Needs you') return stateOf(p).needsYou
    return true
  })
  const shelves = SHELVES.map((s) => ({
    ...s,
    portals: shown.filter((p) => shelfOf(p) === s.id),
  })).filter((s) => s.portals.length > 0)
  // The density follows the window and the number of portals, never the filter or the search.
  const rows = compactRows(height, portals.length)
  const flip = (id: string, on: boolean) => {
    save.mutate({ id, on })
  }
  const href = (id: string) => portalHref(id, location.hash)
  return (
    <section className={own.page} aria-labelledby="portals-title">
      <header className={own.head}>
        <div>
          <h1 id="portals-title">Portals</h1>
          {data !== undefined && (
            <p className={styles.lead}>
              {count.On} of {count.All} switched on
            </p>
          )}
        </div>
        <div className={own.tools}>
          <span
            role="radiogroup"
            aria-label="Show"
            className={own.filter}
            onKeyDown={(e) => {
              // A radio group: one Tab stop, the arrows move the choice and the focus.
              const step = Object.hasOwn(ARROW_STEP, e.key) ? ARROW_STEP[e.key] : undefined
              if (step === undefined) return
              e.preventDefault()
              const next =
                FILTERS[(FILTERS.indexOf(filter) + step + FILTERS.length) % FILTERS.length] ?? 'All'
              setFilter(next)
              const radios = e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')
              radios[FILTERS.indexOf(next)]?.focus()
            }}
          >
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                role="radio"
                aria-checked={f === filter}
                tabIndex={f === filter ? 0 : -1}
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
              className={own.search}
              aria-label="Find a portal"
              placeholder="Find a portal"
              value={find}
              onChange={(e) => {
                setFind(e.currentTarget.value)
              }}
            />
          )}
        </div>
      </header>
      {switches.error !== null && <p className={styles.error}>{switches.error.message}</p>}
      {data?.restarting === true && (
        <p className={styles.ok} role="status">
          Saved. Core restarts in a few seconds to apply it; the hub and the widget windows close
          and open again.
        </p>
      )}
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
      {portals.length > 0 && shown.length === 0 && (
        <p className={styles.muted}>No portal matches.</p>
      )}
      {rows ? (
        <div className={own.rowShelves}>
          {shelves.map((s) => (
            <section key={s.id} aria-labelledby={`shelf-${s.id}`}>
              <ShelfHead id={`shelf-${s.id}`} title={s.title} portals={s.portals} long />
              <ul className={own.rows}>
                {s.portals.map((p) => (
                  <PortalRow
                    key={p.id}
                    portal={p}
                    state={stateOf(p)}
                    href={href(p.id)}
                    disabled={save.isPending}
                    onSwitch={(on) => {
                      flip(p.id, on)
                    }}
                    everyWord
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <Shelves>
          {(columns) =>
            shelves.map((s) => {
              const span = shelfSpan(s.portals.length, columns)
              return (
                <section
                  key={s.id}
                  className={own.shelf}
                  aria-labelledby={`shelf-${s.id}`}
                  style={{ gridColumn: `span ${String(span)}` }}
                >
                  <ShelfHead
                    id={`shelf-${s.id}`}
                    title={s.title}
                    portals={s.portals}
                    long={span > 2}
                  />
                  <ul
                    className={own.tiles}
                    style={{
                      gridTemplateColumns: `repeat(${String(span)}, minmax(0, 1fr))`,
                      gap: TILE_GAP,
                    }}
                  >
                    {s.portals.map((p, i) => {
                      const state = stateOf(p)
                      return (
                        <li
                          key={p.id}
                          className={own.tile}
                          data-off={!state.lit || undefined}
                          data-start={i % span === 0 || undefined}
                          data-end={
                            i % span === span - 1 || i === s.portals.length - 1 || undefined
                          }
                        >
                          <PortalOrb glyph={p.glyph} state={state} size={72} />
                          <div className={own.plate}>
                            {/* What PortalsCard said under the name, until the portal's page
                                (#616) has it in its head. */}
                            <a
                              className={own.name}
                              href={href(p.id)}
                              title={[
                                p.description,
                                ...(p.devOnly ? ['Dev only.'] : []),
                                ...(p.experimental === undefined
                                  ? []
                                  : [`Experimental: ${p.experimental}`]),
                              ].join(' ')}
                            >
                              {p.name}
                            </a>
                            <span
                              className={own.word}
                              style={{ color: `var(--wb-tone-${state.tone})` }}
                            >
                              {state.word}
                            </span>
                            <Lever
                              label={p.name}
                              checked={p.on}
                              disabled={save.isPending}
                              onChange={(on) => {
                                flip(p.id, on)
                              }}
                            />
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )
            })
          }
        </Shelves>
      )}
    </section>
  )
}

/** A shelf's head: its name engraved, a brass rule, and "<n> portals, <m> off". */
function ShelfHead(props: { id: string; title: string; portals: Switch[]; long: boolean }) {
  const n = props.portals.length
  const off = props.portals.filter((p) => !p.on).length
  const parts = [
    ...(props.long ? [`${String(n)} ${n === 1 ? 'portal' : 'portals'}`] : []),
    ...(off > 0 ? [`${String(off)} off`] : []),
  ]
  return (
    <div className={own.shelfHead}>
      <h2 id={props.id}>{props.title}</h2>
      <i aria-hidden="true" />
      <span>{parts.join(', ')}</span>
    </div>
  )
}

/**
 * The wall of shelves: as many tile columns as its measured width holds (`columnsFor`), so short
 * shelves share a row. Measured with a ResizeObserver; where there is none, one column.
 */
function Shelves({ children }: { children: (columns: number) => ReactNode }) {
  const wall = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(1)
  useLayoutEffect(() => {
    const el = wall.current
    if (el === null) return
    const measure = () => {
      setColumns(columnsFor(el.clientWidth))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => {
      watch.disconnect()
    }
  }, [])
  return (
    <div
      ref={wall}
      className={own.shelves}
      style={{
        gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))`,
        gap: `14px ${String(TILE_GAP)}px`,
      }}
    >
      {children(columns)}
    </div>
  )
}
