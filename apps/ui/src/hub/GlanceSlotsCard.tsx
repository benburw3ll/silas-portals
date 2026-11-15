// The hub's "Glance slots" card (#391, docs/design/desktop-scene.md section 5): a row per slot with
// its portal and view; Change opens a picker (the portal, then one of its views) with a preview
// drawn by the scene's own renderer at the slot's size; Apply, Clear and the up and down buttons
// write PATCH /v1/layout/scene/slots, the only way a slot changes (a new portal never fills one).
// One portal may fill two slots: the design page leaves it open, and nothing here refuses it.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { GlanceShape } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, Glance, glanceStateOf } from '@silas/ui'
import { useState } from 'react'
import {
  coreKey,
  GlanceAnswer,
  GlanceViews,
  Layout,
  Plugins,
  SlotsSaved,
  useCoreGet,
} from './api.ts'
import styles from './Hub.module.css'
import own from './WidgetsPage.module.css'

const LAYOUT = '/v1/layout'
/** The landscape slot's size, from the designer's layout: the preview draws at it. */
const PREVIEW = { width: 356, height: 120 }
const MAX_SLOTS = 6
export const STILL_NOTE = 'A still of the camera will show on the desktop.'
/** A card view (ADR-0032): the portal's own page in the slot, with its own controls. */
export const CARD_NOTE = 'Runs the portal’s own controls in the slot.'

interface View {
  portal: string
  view: string
}
const glancePath = (portal: string) => `/v1/portals/${encodeURIComponent(portal)}/glance`

/** "Example Portal · Next chore", or the ids while the names load. */
function ViewName({ view, names }: { view: View; names: Map<string, string> }) {
  const list = useCoreGet(glancePath(view.portal), GlanceViews)
  const found = list.data?.glance.find((g) => g.id === view.view)
  return (
    <span>
      {names.get(view.portal) ?? view.portal} · {found?.label ?? view.view}
      {found?.shape === 'still' && <span className={styles.muted}> · {STILL_NOTE}</span>}
      {found?.shape === 'card' && <span className={styles.muted}> · {CARD_NOTE}</span>}
    </span>
  )
}

export function GlanceSlotsCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const layout = useCoreGet(LAYOUT, Layout)
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const [editing, setEditing] = useState<number | null>(null)
  const save = useMutation<SlotsSaved, CoreError, { views?: (View | null)[]; count?: number }>({
    mutationFn: (body) => client.request('PATCH', `${LAYOUT}/scene/slots`, SlotsSaved, { body }),
    onSuccess: () => {
      setEditing(null)
      return queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) })
    },
  })
  const slots = layout.data?.scene?.slots
  const names = new Map((plugins.data?.plugins ?? []).map((p) => [p.id, p.name]))
  const views =
    slots === undefined ? [] : Array.from({ length: slots.count }, (_, i) => slots.views[i] ?? null)
  const write = (next: (View | null)[]) => {
    save.mutate({ views: next })
  }
  const swap = (a: number, b: number) => {
    const next = [...views]
    ;[next[a], next[b]] = [next[b] ?? null, next[a] ?? null]
    write(next)
  }
  return (
    <Card title="Glance slots" accent="info">
      <p className={styles.muted}>
        What the desktop scene shows without hovering. Only you fill a slot: a new portal never
        takes one.
      </p>
      {layout.error !== null && <p className={styles.error}>{layout.error.message}</p>}
      {slots !== undefined && (
        <>
          <label className={styles.field}>
            Slots on the desktop
            <select
              aria-label="Slots on the desktop"
              value={slots.count}
              disabled={save.isPending}
              onChange={(e) => {
                save.mutate({ count: Number(e.currentTarget.value) })
              }}
            >
              {Array.from({ length: MAX_SLOTS + 1 }, (_, n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <ol className={styles.list} aria-label="Glance slots">
            {views.map((view, i) => (
              <li key={i} aria-label={`Slot ${String(i + 1)}`}>
                <div>
                  <strong>Slot {i + 1}</strong>{' '}
                  {view === null ? (
                    <span className={styles.muted}>Empty</span>
                  ) : (
                    <ViewName view={view} names={names} />
                  )}
                  {editing === i && (
                    <Picker
                      current={view}
                      names={names}
                      saving={save.isPending}
                      onApply={(chosen) => {
                        write(views.map((v, j) => (j === i ? chosen : v)))
                      }}
                      onCancel={() => {
                        setEditing(null)
                      }}
                    />
                  )}
                </div>
                <span className={own.choices}>
                  <Button
                    aria-label={`Move slot ${String(i + 1)} up`}
                    disabled={i === 0 || save.isPending}
                    onClick={() => {
                      swap(i, i - 1)
                    }}
                  >
                    ↑
                  </Button>
                  <Button
                    aria-label={`Move slot ${String(i + 1)} down`}
                    disabled={i === views.length - 1 || save.isPending}
                    onClick={() => {
                      swap(i, i + 1)
                    }}
                  >
                    ↓
                  </Button>
                  <Button
                    disabled={editing === i}
                    onClick={() => {
                      setEditing(i)
                    }}
                  >
                    Change
                  </Button>
                  <Button
                    disabled={view === null || save.isPending}
                    onClick={() => {
                      write(views.map((v, j) => (j === i ? null : v)))
                    }}
                  >
                    Clear
                  </Button>
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
      {save.isSuccess && (
        <p className={styles.ok} role="status">
          Saved
        </p>
      )}
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
    </Card>
  )
}

/** The portal, then one of its views, with the preview; Apply is the one primary button. */
function Picker({
  current,
  names,
  saving,
  onApply,
  onCancel,
}: {
  current: View | null
  names: Map<string, string>
  saving: boolean
  onApply: (view: View) => void
  onCancel: () => void
}) {
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const [portal, setPortal] = useState(current?.portal ?? '')
  const [view, setView] = useState(current?.view ?? '')
  return (
    <div className={styles.form} role="group" aria-label="Choose a view">
      <label className={styles.field}>
        Portal
        <select
          aria-label="Portal"
          value={portal}
          onChange={(e) => {
            setPortal(e.currentTarget.value)
            setView('')
          }}
        >
          <option value="">Choose a portal</option>
          {(plugins.data?.plugins ?? [])
            .filter((p) => p.widget)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </label>
      {portal === '' ? (
        <p className={styles.muted}>Choose a portal, then one of its views.</p>
      ) : (
        <Views
          key={portal}
          portal={portal}
          view={view}
          name={names.get(portal) ?? portal}
          saving={saving}
          setView={setView}
          onApply={() => {
            onApply({ portal, view })
          }}
        />
      )}
      <div>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

/** A portal's views, the preview of the one chosen, and Apply. */
function Views({
  portal,
  view,
  name,
  saving,
  setView,
  onApply,
}: {
  portal: string
  view: string
  name: string
  saving: boolean
  setView: (view: string) => void
  onApply: () => void
}) {
  const list = useCoreGet(glancePath(portal), GlanceViews)
  const views = list.data?.glance ?? []
  const chosen = views.find((v) => v.id === view)
  return (
    <>
      <label className={styles.field}>
        View
        <select
          aria-label="View"
          value={view}
          disabled={views.length === 0}
          onChange={(e) => {
            setView(e.currentTarget.value)
          }}
        >
          <option value="">Choose a view</option>
          {views.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
      {chosen?.shape === 'still' && <p className={styles.muted}>{STILL_NOTE}</p>}
      {chosen?.shape === 'card' && <p className={styles.muted}>{CARD_NOTE}</p>}
      {chosen !== undefined && (
        <Preview portal={portal} view={chosen.id} shape={chosen.shape} name={name} />
      )}
      <div>
        <Button variant="primary" disabled={chosen === undefined || saving} onClick={onApply}>
          Apply
        </Button>
      </div>
    </>
  )
}

/** The view as the desktop will draw it, by the same renderer at the landscape slot's size. */
function Preview({
  portal,
  view,
  shape,
  name,
}: {
  portal: string
  view: string
  shape: GlanceShape
  name: string
}) {
  const answer = useCoreGet(`${glancePath(portal)}/${encodeURIComponent(view)}`, GlanceAnswer)
  if (answer.error !== null) return <p className={styles.error}>{answer.error.message}</p>
  if (answer.data === undefined) return <p className={styles.muted}>Loading the preview…</p>
  return (
    <div aria-label="Preview">
      {/* The still's image stays on the desktop; the preview shows its caption and state. */}
      <Glance
        shape={shape}
        state={glanceStateOf(answer.data, shape)}
        payload={answer.data.payload}
        portalName={name}
        rect={PREVIEW}
        updatedAt={new Date(answer.data.updatedAt)}
        // A card has no payload to draw here: a placeholder with the note (ADR-0032).
        note={CARD_NOTE}
      />
    </div>
  )
}
