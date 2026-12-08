// The Desktop page's table (#730; docs/design/desktop-console.md, section 14; ADR-0040): every
// portal with a widget, in the portal order and then the rest by name, each with one control,
// Hidden · Glance · Full, saved the moment it changes (one PATCH /v1/layout/<id>/desktop, core
// changing that one portal in one transaction). "Hidden", not "Off" (#1441): it hides the portal
// from the desktop and switches nothing off; the Portals page's switch does that. A portal with two or more glance views gets a
// second control with their names while it is at a glance. ↑ and ↓ save the order with
// PATCH /v1/layout/scene/belt { order }.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { OrbGlyph } from '@silas/ui'
import {
  coreKey,
  DESKTOP_SHOWS,
  DesktopSaved,
  type DesktopShow,
  Layout,
  OrderSaved,
  Plugins,
  PortalStates,
  PortalSwitches,
  useCoreGet,
} from './api.ts'
import own from './DesktopPage.module.css'
import styles from './Hub.module.css'
import sk from './HubSkin.module.css'
import { LoadLine, type Read } from './LoadLine.tsx'
import { SWITCHES } from './PortalsPage.tsx'
import { portalHref } from './route.ts'
import { portalState } from './wall.ts'

const LAYOUT = '/v1/layout'

const SHOW_LABEL: Record<DesktopShow, string> = { off: 'Hidden', glance: 'Glance', full: 'Full' }

/** A row's line for a portal that waits for its connection. */
const NEEDS_SETUP = 'Needs setup'

/**
 * A refused change's one red line: the caps in words, else core's own message, which the layout
 * routes send as `{ error, issues: [{ message }] }`.
 */
export function refusalLine(err: CoreError): string {
  if (err.code === 'slots_full') return 'Twelve are at a glance already'
  if (err.code === 'kept_full') return 'Six are kept open already'
  const said = err.issues?.[0]?.message
  return typeof said === 'string' && said !== '' ? said : err.message
}

/** What a row knows of its portal. */
export interface DeskRow {
  id: string
  name: string
  glyph: string
  show: DesktopShow
  /** The view at a glance, when it is. */
  view: string | null
  views: { id: string; label: string }[]
  /** Why it can't be shown (off, or waiting on the owner), in amber; null when it can. */
  why: string | null
  /** Its place in the portal order; null for a portal outside it (one that is off). */
  at: number | null
}

/**
 * The rows, as core answers them: kept is Full, an entry at a glance is Glance, else Hidden. The
 * portal order first (every portal on, the saved order first), then the rest by name.
 */
export function deskRows(
  switches: PortalSwitches,
  layout: Layout,
  plugins: Plugins | undefined,
  states: PortalStates | undefined,
): DeskRow[] {
  const switched = switches.plugins.filter((p) => p.widget)
  // A dev home's synthetic stand-ins (#395) run with a widget but have no switch: on, as core runs them.
  const standIns = (plugins?.plugins ?? [])
    .filter((p) => p.widget && !switched.some((s) => s.id === p.id))
    .map((p) => ({
      ...{ id: p.id, name: p.name, glyph: p.scene?.glyph ?? 'generic' },
      ...{ on: true, running: true },
    }))
  const widgets = [...switched, ...standIns]
  const known = new Set(widgets.map((p) => p.id))
  const order = (layout.scene?.belt?.order ?? []).filter((id) => known.has(id))
  const glance = new Map(
    (layout.scene?.slots.views ?? []).flatMap((v) => (v === null ? [] : [[v.portal, v.view]])),
  )
  const kept = new Set(layout.scene?.kept?.ids ?? [])
  const views = new Map((plugins?.plugins ?? []).map((p) => [p.id, p.scene?.glance ?? []]))
  const statuses = new Map((states?.portals ?? []).map((s) => [s.id, s.status]))
  const rest = widgets
    .filter((p) => !order.includes(p.id))
    .sort((a, b) => a.name.localeCompare(b.name))
  const ordered = order.flatMap((id) => widgets.filter((p) => p.id === id))
  return [...ordered, ...rest].map((p) => {
    const state = portalState(p, statuses.get(p.id))
    // Inside the hub a portal waiting for its connection "needs setup", as its own page says
    // (#808, #901); the compact line's "Set up in the hub" is the console's word.
    const why = !p.on
      ? 'Switch it on first'
      : p.on !== p.running
        ? state.word
        : statuses.get(p.id)?.state === 'needs-setup'
          ? NEEDS_SETUP
          : null
    const at = order.indexOf(p.id)
    return {
      ...{ id: p.id, name: p.name, glyph: p.glyph },
      show: kept.has(p.id) ? 'full' : glance.has(p.id) ? 'glance' : 'off',
      view: glance.get(p.id) ?? null,
      views: views.get(p.id) ?? [],
      why,
      at: at < 0 ? null : at,
    }
  })
}

export function DesktopTable() {
  const client = useCore()
  const queryClient = useQueryClient()
  const switches = useCoreGet(SWITCHES, PortalSwitches)
  const layout = useCoreGet(LAYOUT, Layout)
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const states = useCoreGet('/v1/portals/status', PortalStates)
  const move = useMutation<OrderSaved, CoreError, { order: string[]; id: string }>({
    mutationFn: ({ order }) =>
      client.request('PATCH', `${LAYOUT}/scene/belt`, OrderSaved, { body: { order } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) }),
  })
  // The table needs both reads (#899): until both have answered it is one line, Loading or the
  // failure with "Try again", which reads both again.
  if (switches.data === undefined || layout.data === undefined) {
    const both: Read = {
      isPending: switches.isPending || layout.isPending,
      isFetching: switches.isFetching || layout.isFetching,
      error: switches.error ?? layout.error,
      refetch: () => Promise.all([switches.refetch(), layout.refetch()]),
    }
    return <LoadLine read={both} />
  }
  const rows = deskRows(switches.data, layout.data, plugins.data, states.data)
  const order = rows.flatMap((r) => (r.at === null ? [] : [r.id]))
  const saved = layout.data.scene?.belt?.order ?? []
  /** Swaps this row with its neighbour in the saved order, the rest of it as it was. */
  const swap = (row: DeskRow, step: -1 | 1) => {
    const other = order[order.indexOf(row.id) + step]
    if (other === undefined) return
    const next = [...saved]
    const [a, b] = [next.indexOf(row.id), next.indexOf(other)]
    next[a] = other
    next[b] = row.id
    move.mutate({ order: next, id: row.id })
  }
  const glance = rows.filter((r) => r.show === 'glance').length
  const full = rows.filter((r) => r.show === 'full').length
  return (
    <>
      <table className={own.table} aria-label="On the desktop">
        <tbody>
          {rows.map((row) => (
            <Row
              key={row.id}
              row={row}
              first={row.at === 0}
              last={row.at === order.length - 1}
              moving={move.isPending}
              moveError={move.variables?.id === row.id ? move.error : null}
              onMove={(step) => {
                swap(row, step)
              }}
            />
          ))}
        </tbody>
      </table>
      {plugins.error !== null && (
        <p className={styles.error}>
          The portals&apos; glance views didn&apos;t load, so Glance waits: {plugins.error.message}
        </p>
      )}
      <p className={own.foot}>
        <span>
          <b>{glance}</b> at a glance · <b>{full}</b> full
        </span>
        <span>Items that do not fit the screen are left out, last first.</span>
      </p>
    </>
  )
}

function Row(props: {
  row: DeskRow
  first: boolean
  last: boolean
  moving: boolean
  moveError: CoreError | null
  onMove: (step: -1 | 1) => void
}) {
  const { row } = props
  const client = useCore()
  const queryClient = useQueryClient()
  // Pending until the layout is read again, so the control never flicks back before it lands.
  const save = useMutation<DesktopSaved, CoreError, { show: DesktopShow; view?: string }>({
    mutationFn: (body) =>
      client.request('PATCH', `${LAYOUT}/${encodeURIComponent(row.id)}/desktop`, DesktopSaved, {
        body,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) }),
  })
  // While it saves, the control shows the change; after a refusal, where core still has it.
  const asked = save.isPending ? save.variables : undefined
  const show = asked?.show ?? row.show
  const view = asked?.view ?? row.view ?? row.views[0]?.id
  const blocked = row.why !== null
  const allowed = (s: DesktopShow) =>
    s === 'off' || (!blocked && (s === 'full' || row.views.length > 0))
  const refusal = save.error ?? props.moveError
  return (
    <tr data-off={blocked || undefined}>
      <td className={own.glyph}>
        <OrbGlyph name={row.glyph} size={16} />
      </td>
      <th scope="row">
        <span className={own.name}>{row.name}</span>
        {refusal !== null ? (
          <span className={own.refused} role="alert">
            {refusalLine(refusal)}
          </span>
        ) : (
          // What waits on the owner leads to where it is done: the portal's page (#822).
          row.why !== null && (
            <a className={own.why} href={portalHref(row.id, location.hash)}>
              {row.why}
            </a>
          )
        )}
      </th>
      <td>
        <div className={own.controls}>
          <span role="group" aria-label={`${row.name} on the desktop`} className={sk.seg}>
            {DESKTOP_SHOWS.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={show === s}
                disabled={save.isPending || !allowed(s)}
                onClick={() => {
                  if (show !== s) save.mutate({ show: s })
                }}
              >
                {SHOW_LABEL[s]}
              </button>
            ))}
          </span>
          {show === 'glance' && row.views.length >= 2 && (
            <span role="group" aria-label={`${row.name}'s glance`} className={sk.seg}>
              {row.views.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={view === v.id}
                  disabled={save.isPending || blocked}
                  onClick={() => {
                    if (view !== v.id) save.mutate({ show: 'glance', view: v.id })
                  }}
                >
                  {v.label}
                </button>
              ))}
            </span>
          )}
        </div>
      </td>
      <td className={own.moves}>
        <button
          type="button"
          aria-label={`Move ${row.name} up`}
          title={`Move ${row.name} up`}
          disabled={props.moving || row.at === null || props.first}
          onClick={() => {
            props.onMove(-1)
          }}
        >
          ↑
        </button>
        <button
          type="button"
          aria-label={`Move ${row.name} down`}
          title={`Move ${row.name} down`}
          disabled={props.moving || row.at === null || props.last}
          onClick={() => {
            props.onMove(1)
          }}
        >
          ↓
        </button>
      </td>
    </tr>
  )
}
