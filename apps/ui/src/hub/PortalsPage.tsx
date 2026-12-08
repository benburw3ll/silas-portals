// The hub's Portals page (docs/design/v1-screens.md, section 7, "The Portals page"; the console
// skin's table, #702): every portal in a table grouped by cluster, a row each with its glyph, its
// name, its word, its line view's value and its switch; a filter and, from twelve portals, a
// search. The switch is the one `PortalsCard` had (#201), in words and behaviour: the same PATCH,
// "on after the restart" and the "Saved. Core restarts…" line.
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { GLANCE_SHAPES } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { OrbGlyph, Toggle } from '@silas/ui'
import { useState } from 'react'
import { z } from 'zod'
import { linePath, lineViewOf } from '../scene/data.ts'
import { coreKey, GlanceAnswer, Layout, PortalStates, PortalSwitches, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import sk from './HubSkin.module.css'
import { stateWord, wordColour } from './PortalParts.tsx'
import own from './PortalsPage.module.css'
import { portalHref } from './route.ts'
import {
  nestTabs,
  type PortalState,
  portalState,
  SEARCH_FROM,
  type Shelf,
  SHELVES,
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
          Saved. Core restarts in a few seconds to apply it; the hub and the console close and open
          again.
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

/** A line view's value and state word (`line`'s payload), as the table shows it. */
const LineValue = z.object({ value: z.string(), state: z.string().optional() })

/**
 * What the table shows of a line: its value, or its state word where the value is the bare "--"
 * ("No data yet"), as the console's rail says it (#1272).
 */
const lineShown = (line: { value: string; state?: string | undefined }): string => {
  const bare = line.value.trim() === '' || line.value.trim() === '--'
  const word = line.state?.trim() ?? ''
  return bare && word !== '' ? word : line.value
}

/**
 * A value that reads as a number, a time or an id, with at most one unit word ("82.4 kg", "07:30",
 * "#3", "--"); a sentence that starts with a digit ("2 of 6 items checked off.") is words (#900).
 */
const NUMBER = /^([+\-−#]?\d\S*(\s\S*[^\s.])?|-+)$/

/** A line view's value: in the number face when it is a number, else words in the UI face. */
function Value({ value }: { value: string | undefined }) {
  const number = value !== undefined && NUMBER.test(value)
  return (
    <td className={sk.value} data-number={number || undefined}>
      {value}
    </td>
  )
}

/** Each portal's glance views with their shapes, to find its line view (#703). */
const LineViews = z.object({
  plugins: z.array(
    z.object({
      id: z.string(),
      scene: z
        .object({
          glance: z.array(z.object({ id: z.string(), shape: z.enum(GLANCE_SHAPES) })).optional(),
        })
        .optional(),
    }),
  ),
})

/**
 * Each portal's line view's value, read as the console reads it: its own line view, or the free
 * `line` when it has none (#703), for the ones on and running with a widget, read again each
 * minute; its state word where the value is "--" (#1272); none while the portal is not ready,
 * whose word says why. The views are read first, so a portal with its own line view is never
 * asked for the free one (a 404).
 */
function useLineValues(portals: Switch[]): Map<string, string> {
  const client = useCore()
  // Its own key: the hub's other pages cache /v1/plugins parsed without the views' shapes.
  const views = useQuery({
    queryKey: [...coreKey('/v1/plugins'), 'line views'],
    queryFn: ({ signal }) => client.request('GET', '/v1/plugins', LineViews, { signal }),
  })
  const viewOf = new Map(
    (views.data?.plugins ?? []).map((p) => [p.id, lineViewOf(p.scene?.glance)]),
  )
  // An older core or a failed read: the free line, as before.
  const ids = views.isPending
    ? []
    : portals.filter((p) => p.widget && p.on && p.running).map((p) => p.id)
  const paths = ids.map((id) => linePath(id, viewOf.get(id)))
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
    if (answer?.state === 'ready' && line.success) values.set(id, lineShown(line.data))
  })
  return values
}

export function PortalsPage() {
  const switches = useCoreGet(SWITCHES, PortalSwitches)
  const layout = useCoreGet('/v1/layout', Layout)
  const status = useCoreGet('/v1/portals/status', PortalStates)
  const save = usePortalSwitch()
  const [find, setFind] = useState('')
  const [filter, setFilter] = useState<Filter>('All')
  const data = switches.data
  const portals = data?.plugins ?? []
  const values = useLineValues(portals)
  // The same cluster a widget sits in on the Desktop page; a portal with no widget has no shelf
  // on the desktop.
  const saved = new Map((layout.data?.widgets ?? []).map((w) => [w.widget, w.cluster]))
  const ownShelf = (p: Switch): Shelf =>
    p.widget ? (saved.get(p.id) ?? layout.data?.defaultClusters[p.id] ?? 'body') : 'none'
  // A tab sits on its main portal's shelf, under it (ADR-0068 decision 7).
  const shelfOf = (p: Switch): Shelf => {
    const main = p.tabOf === undefined ? undefined : portals.find((m) => m.id === p.tabOf)
    return ownShelf(main ?? p)
  }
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
    portals: nestTabs(shown.filter((p) => shelfOf(p) === s.id)),
  })).filter((s) => s.portals.length > 0)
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
            className={sk.seg}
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
      <PortalTable
        shelves={shelves}
        stateOf={stateOf}
        values={values}
        href={href}
        saving={save.isPending}
        onSwitch={flip}
      />
    </section>
  )
}

/**
 * The table (#702; the console concept's rules table): a group per cluster under its name in small
 * capitals, a row per portal with its glyph, its name (the link to its page), its word only when
 * it is not ready, its line view's value in the number face, and its switch. A tab (ADR-0068
 * decision 7) is the row right under its main portal's, set in, with its own switch.
 */
function PortalTable(props: {
  shelves: { id: Shelf; title: string; portals: { portal: Switch; under: string | null }[] }[]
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
              {s.portals.map(({ portal: p, under }) => {
                const state = props.stateOf(p)
                return (
                  <tr
                    key={p.id}
                    data-off={!state.lit || undefined}
                    data-tab={under === null ? undefined : ''}
                  >
                    <td>
                      <OrbGlyph name={p.glyph} size={16} />
                    </td>
                    <th scope="row">
                      <a href={props.href(p.id)}>{p.name}</a>
                      {under !== null && <span className={styles.hidden}>, a tab of {under}</span>}
                    </th>
                    <td style={{ color: wordColour(state) }}>{stateWord(state.word)}</td>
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
