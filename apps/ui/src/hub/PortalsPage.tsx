// The hub's Portals page (docs/design/v1-screens.md, section 7, "The Portals page"): every portal
// in sight on shelves by cluster, each a socketed orb over a name plate with its state word and
// its lever; a filter and, from twelve portals, a search. In a short window or past 21 portals the
// shelves turn into compact rows. The switch is the one `PortalsCard` had (#201), in words and
// behaviour: the same PATCH, "on after the restart" and the "Saved. Core restarts…" line.
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Lever, OrbGlyph, Toggle } from '@silas/ui'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { coreKey, GlanceAnswer, Layout, PortalStates, PortalSwitches, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import sk from './HubSkin.module.css'
import { PortalOrb, PortalRow, skinWord, wordColour } from './PortalParts.tsx'
import own from './PortalsPage.module.css'
import { portalHref } from './route.ts'
import { cx, useHubSkin } from './skin.ts'
import {
  columnsFor,
  compactRows,
  type PortalState,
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

/** A portal's switch (#201): PATCH /v1/plugins/switches/<id> { on }; the answer is the new list. */
export function usePortalSwitch() {
  const client = useCore()
  const queryClient = useQueryClient()
  return useMutation<PortalSwitches, CoreError, { id: string; on: boolean }>({
    mutationFn: ({ id, on }) =>
      client.request('PATCH', `${SWITCHES}/${encodeURIComponent(id)}`, PortalSwitches, {
        body: { on },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(coreKey(SWITCHES), data)
    },
  })
}

/** The switch's two lines, as PortalsCard had them: core about to restart, or the refusal. */
export function SwitchLines(props: { restarting: boolean; error: CoreError | null }) {
  return (
    <>
      {props.restarting && (
        <p className={styles.ok} role="status">
          Saved. Core restarts in a few seconds to apply it; the hub and the widget windows close
          and open again.
        </p>
      )}
      {props.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {props.error.message}
        </p>
      )}
    </>
  )
}

/** A line view's value (`line`'s payload), as the console skin's table shows it. */
const LineValue = z.object({ value: z.string() })

/** A value that reads as a number, a time or an id ("82.4 kg", "07:30", "#3", "--"). */
const NUMBER = /^([+\-−#]?\d|-+$)/

/** A line view's value: in the number face when it is a number, else words in the UI face. */
function Value({ value }: { value: string | undefined }) {
  const number = value !== undefined && NUMBER.test(value)
  return (
    <td className={sk.value} data-number={number || undefined}>
      {value}
    </td>
  )
}

/**
 * Each portal's line view's value (GET /v1/portals/<id>/glance/line, the scene's read), for the
 * ones on and running with a widget, read again each minute; none while the portal is not ready,
 * whose word says why, and none for a portal whose line view has another id (a 404, not polled).
 */
function useLineValues(portals: Switch[]): Map<string, string> {
  const client = useCore()
  const ids = portals.filter((p) => p.widget && p.on && p.running).map((p) => p.id)
  const paths = ids.map((id) => `/v1/portals/${encodeURIComponent(id)}/glance/line`)
  const answers = useQueries({
    queries: paths.map((path) => ({
      queryKey: coreKey(path),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        client.request('GET', path, GlanceAnswer, { signal }),
      refetchInterval: (q: { state: { error: unknown } }) =>
        q.state.error === null ? 60_000 : false,
    })),
  })
  const values = new Map<string, string>()
  ids.forEach((id, i) => {
    const answer = answers[i]?.data
    const line = LineValue.safeParse(answer?.payload)
    if (answer?.state === 'ready' && line.success) values.set(id, line.data.value)
  })
  return values
}

export function PortalsPage() {
  const switches = useCoreGet(SWITCHES, PortalSwitches)
  const layout = useCoreGet('/v1/layout', Layout)
  const status = useCoreGet('/v1/portals/status', PortalStates)
  const save = usePortalSwitch()
  const skin = useHubSkin()
  const [find, setFind] = useState('')
  const [filter, setFilter] = useState<Filter>('All')
  const height = useWindowHeight()
  const data = switches.data
  const portals = data?.plugins ?? []
  // Only the skin's table shows the values: the door's wall reads none.
  const values = useLineValues(skin ? portals : [])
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
    <section className={cx(own.page, skin && sk.portals)} aria-labelledby="portals-title">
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
            className={skin ? sk.seg : own.filter}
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
      <SwitchLines restarting={data?.restarting === true} error={save.error} />
      {portals.length > 0 && shown.length === 0 && (
        <p className={styles.muted}>No portal matches.</p>
      )}
      {skin ? (
        <PortalTable
          shelves={shelves}
          stateOf={stateOf}
          values={values}
          href={href}
          saving={save.isPending}
          onSwitch={flip}
        />
      ) : rows ? (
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
                            <a className={own.name} href={href(p.id)}>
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

/**
 * The console skin's table in place of the wall (#702; the concept's rules table): a group per
 * cluster under its name in small capitals, a row per portal with its glyph, its name (the link to
 * its page), its word only when it is not ready, its line view's value in the number face, and its
 * switch.
 */
function PortalTable(props: {
  shelves: { id: Shelf; title: string; portals: Switch[] }[]
  stateOf: (p: Switch) => PortalState
  values: Map<string, string>
  href: (id: string) => string
  saving: boolean
  onSwitch: (id: string, on: boolean) => void
}) {
  return (
    <div className={sk.groups}>
      {props.shelves.map((s) => (
        <section key={s.id} aria-labelledby={`shelf-${s.id}`}>
          <h2 id={`shelf-${s.id}`} className={sk.cap}>
            {s.title}
          </h2>
          <table className={sk.table}>
            <tbody>
              {s.portals.map((p) => {
                const state = props.stateOf(p)
                return (
                  <tr key={p.id} data-off={!state.lit || undefined}>
                    <td>
                      <OrbGlyph name={p.glyph} size={16} />
                    </td>
                    <th scope="row">
                      <a href={props.href(p.id)}>{p.name}</a>
                    </th>
                    <td style={{ color: wordColour(state, true) }}>{skinWord(state.word)}</td>
                    <Value value={props.values.get(p.id)} />
                    <td>
                      <Toggle
                        label={p.name}
                        checked={p.on}
                        disabled={props.saving}
                        onChange={(on) => {
                          props.onSwitch(p.id, on)
                        }}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      ))}
    </div>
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
