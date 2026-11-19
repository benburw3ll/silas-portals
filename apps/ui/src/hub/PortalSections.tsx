// A portal's page's sections (#616; docs/design/v1-screens.md, section 7, "A portal's page"): each
// reads the list it always did from core and keeps this portal's part, saves with the PATCH it
// always did, and shows its own loading and error line, so one slow list never blanks the page.
// An off portal has no master, nudges or views loaded: each section says so plainly.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useState } from 'react'
import {
  AutomationsView,
  type Cluster,
  CLUSTERS,
  ClusterSaved,
  CompactSaved,
  type CompactValue,
  coreKey,
  GlanceViews,
  KeptSaved,
  Layout,
  MAX_KEPT,
  MastersView,
  MasterView,
  NudgesView,
  SceneSaved,
  SlotsSaved,
  useCoreGet,
} from './api.ts'
import { AUTOMATIONS } from './AutomationParts.tsx'
import { AutomationRow } from './AutomationsPage.tsx'
import autos from './AutomationsPage.module.css'
import own from './DesktopPage.module.css'
import sk from './HubSkin.module.css'
import styles from './Hub.module.css'
import { NudgeRows } from './NudgesCard.tsx'
import { Panel, SkinSwitch } from './PortalParts.tsx'
import page from './PortalPage.module.css'
import { cx, useHubSkin } from './skin.ts'

const MASTERS = '/v1/masters'
const LAYOUT = '/v1/layout'

/** The page's sections, in order: their anchors and their names in the section list. */
export const SECTIONS = [
  ['goals', 'Goals'],
  ['nudges', 'Nudges'],
  ['automations', 'Automations'],
  ['may', 'Silas may'],
  ['views', 'Slot views'],
  ['desktop', 'Desktop'],
] as const

/** What a section knows of its portal. */
export interface SectionProps {
  id: string
  name: string
  /** Running in this core: an off portal's master, nudges and views are not loaded. */
  running: boolean
  /** Switched on: with `running` false, it runs after core's restart. */
  on: boolean
  widget: boolean
  /** `?scene=1` when the hub is on the hub screen, for the links to other pages. */
  query: string
}

/** A list's loading and error lines, for one section. */
function ListState({ pending, error }: { pending: boolean; error: CoreError | null }) {
  if (error !== null) return <p className={styles.error}>{error.message}</p>
  return pending ? <p className={styles.muted}>Loading…</p> : null
}

function SaveError({ error }: { error: CoreError | null }) {
  return error === null ? null : (
    <p className={styles.error} role="alert">
      Not saved: {error.message}
    </p>
  )
}

/** An off portal's line; one switched on but not running yet says the head's own words. */
const offLine = (name: string, what: string, on = false) =>
  on
    ? `${name} is on after the restart: ${what} can be set then.`
    : `${name} is off: switch it on to set ${what}.`

/** A section's one line in the console skin when it holds nothing: its words, or the off line. */
const fold = (none: boolean, p: SectionProps, words: string, what: string) =>
  none ? (p.running ? words : offLine(p.name, what, p.on)) : undefined

/** This portal's master, and its fields' PATCH /v1/masters/<id> (the Silas page's masters card's until #616). */
function useMaster(id: string) {
  const client = useCore()
  const queryClient = useQueryClient()
  const masters = useCoreGet(MASTERS, MastersView)
  const save = useMutation<MasterView, CoreError, object>({
    mutationFn: (body) =>
      client.request('PATCH', `${MASTERS}/${encodeURIComponent(id)}`, MasterView, { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(MASTERS) }),
  })
  return { masters, master: masters.data?.masters.find((m) => m.id === id), save }
}

/** Goals and times: the master's wants, saved on blur; a switch among them stays a switch. */
export function GoalsSection(p: SectionProps) {
  const { masters, master, save } = useMaster(p.id)
  const none = masters.data !== undefined && (master === undefined || master.wants.length === 0)
  return (
    <Panel title="Goals and times" id="goals" empty={fold(none, p, 'No goals', 'its goals')}>
      <p className={styles.muted}>
        What this portal’s master works toward. Its nudges start at these times.
      </p>
      <ListState pending={masters.isPending} error={masters.error} />
      {masters.data !== undefined && master === undefined && (
        <p className={styles.muted}>
          {p.running ? 'This portal has no goals.' : offLine(p.name, 'its goals', p.on)}
        </p>
      )}
      {master?.wants.length === 0 && <p className={styles.muted}>This portal has no goals.</p>}
      <div className={page.fields}>
        {master?.wants.map((w) =>
          w.kind === 'switch' ? (
            <div key={w.field} className={page.row}>
              <span>{w.describe}</span>
              <SkinSwitch
                checked={w.value === true}
                label={w.describe}
                disabled={save.isPending}
                onChange={(v) => {
                  save.mutate({ wants: { [w.field]: v } })
                }}
              />
            </div>
          ) : (
            <label key={w.field} className={styles.field}>
              {w.describe}
              <input
                defaultValue={
                  typeof w.value === 'number' || typeof w.value === 'string' ? String(w.value) : ''
                }
                placeholder={w.options?.join(' / ') ?? 'no goal'}
                disabled={save.isPending}
                onBlur={(e) => {
                  const raw = e.currentTarget.value.trim()
                  const value = raw === '' ? null : w.kind === 'number' ? Number(raw) : raw
                  if (value !== w.value) save.mutate({ wants: { [w.field]: value } })
                }}
              />
            </label>
          ),
        )}
      </div>
      <SaveError error={save.error} />
    </Panel>
  )
}

/**
 * Nudges: the portal's nudge rows (NudgesCard's), then the master's own check-ins that are not
 * among them, each a switch sending { nudges: { <name>: { on } } }.
 */
export function NudgesSection(p: SectionProps) {
  const { masters, master, save } = useMaster(p.id)
  const nudges = useCoreGet('/v1/nudges', NudgesView)
  // A failed /v1/nudges read: its error line shows above, and every check-in from /v1/masters
  // stays a switch here, as the masters card had them.
  const rows = new Set((nudges.data?.nudges ?? []).map((n) => n.name))
  const checkIns = (master?.nudges ?? []).filter((n) => !rows.has(n.name))
  const read = nudges.data !== undefined || nudges.error !== null
  // Nothing in it: no nudge row of this portal's and no check-in, both lists read.
  const none =
    nudges.data?.nudges.some((n) => n.portal === p.id) === false &&
    masters.data !== undefined &&
    checkIns.length === 0
  return (
    <Panel
      title="Nudges"
      id="nudges"
      empty={fold(!p.running || none, p, 'No nudges', 'its nudges')}
    >
      {p.running ? (
        <NudgeRows portal={p.id} />
      ) : (
        <p className={styles.muted}>{offLine(p.name, 'its nudges', p.on)}</p>
      )}
      {p.running &&
        read &&
        checkIns.map((n) => (
          <div key={n.name} className={page.row}>
            <span>{n.title}</span>
            <SkinSwitch
              checked={n.on}
              label={n.title}
              disabled={save.isPending}
              onChange={(on) => {
                save.mutate({ nudges: { [n.name]: { on } } })
              }}
            />
          </div>
        ))}
      <SaveError error={save.error} />
    </Panel>
  )
}

/** Automations: the ones this portal owns, as the Automations page's rows. */
export function AutomationsSection(p: SectionProps) {
  const list = useCoreGet(AUTOMATIONS, AutomationsView)
  const [open, setOpen] = useState<string | null>(null)
  const mine = (list.data?.automations ?? []).filter((a) => a.owner === p.id)
  return (
    <Panel
      title="Automations"
      id="automations"
      aside={<a href={`#/automations${p.query}`}>All automations</a>}
      empty={fold(
        list.data !== undefined && mine.length === 0,
        p,
        'No automations',
        'its automations',
      )}
    >
      <ListState pending={list.isPending} error={list.error} />
      {list.data !== undefined && mine.length === 0 && (
        <p className={styles.muted}>
          {p.running
            ? 'This portal owns no automations.'
            : offLine(p.name, 'its automations', p.on)}
        </p>
      )}
      <ul className={autos.rows}>
        {mine.map((a) => (
          <AutomationRow
            key={a.id}
            a={a}
            open={open === a.id}
            onToggle={() => {
              setOpen((o) => (o === a.id ? null : a.id))
            }}
          />
        ))}
      </ul>
    </Panel>
  )
}

/** What Silas may do: Auto, Ask or Never per action, and the memory switch. */
export function MaySection(p: SectionProps) {
  const { masters, master, save } = useMaster(p.id)
  const none = masters.data !== undefined && master === undefined
  return (
    <Panel
      title="What Silas may do"
      id="may"
      empty={fold(none, p, 'Nothing Silas may do', 'what Silas may do')}
    >
      <p className={styles.muted}>
        Auto runs. Ask waits for your OK when Silas starts it. Never is never offered. You can set
        any action back to Ask here at any time; after you approve one several times in a row, Silas
        may ask to do it without asking.
      </p>
      <ListState pending={masters.isPending} error={masters.error} />
      {masters.data !== undefined && master === undefined && (
        <p className={styles.muted}>
          {p.running
            ? 'This portal has nothing Silas may do.'
            : offLine(p.name, 'what Silas may do', p.on)}
        </p>
      )}
      {master?.may.map((a) => (
        <label key={a.action} className={page.row}>
          <span>{a.action}</span>
          <select
            value={a.may}
            disabled={save.isPending}
            onChange={(e) => {
              save.mutate({ may: { [a.action]: e.currentTarget.value } })
            }}
          >
            <option value="auto">Auto</option>
            <option value="ask">Ask</option>
            <option value="never">Never</option>
          </select>
        </label>
      ))}
      {master !== undefined && (
        <div className={page.row}>
          <span>Remember things about {master.name}</span>
          <SkinSwitch
            checked={master.memory}
            label={`Remember things about ${master.name}`}
            disabled={save.isPending}
            onChange={(on) => {
              save.mutate({ memory: on })
            }}
          />
        </div>
      )}
      <SaveError error={save.error} />
    </Panel>
  )
}

interface SlotView {
  portal: string
  view: string
}

/**
 * Slot views: the glance views this portal offers, and the slot that shows each. A choice writes
 * the slots as the Desktop page's Glance slots card does (PATCH /v1/layout/scene/slots { views }):
 * the view leaves the slots it was in and takes the one chosen.
 */
export function SlotViewsSection(p: SectionProps) {
  const client = useCore()
  const queryClient = useQueryClient()
  const views = useCoreGet(`/v1/portals/${encodeURIComponent(p.id)}/glance`, GlanceViews)
  const layout = useCoreGet(LAYOUT, Layout)
  const save = useMutation<SlotsSaved, CoreError, (SlotView | null)[]>({
    mutationFn: (next) =>
      client.request('PATCH', `${LAYOUT}/scene/slots`, SlotsSaved, { body: { views: next } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) }),
  })
  const slots = layout.data?.scene?.slots
  const current =
    slots === undefined ? [] : Array.from({ length: slots.count }, (_, i) => slots.views[i] ?? null)
  const slotOf = (view: string) =>
    current.findIndex((v) => v !== null && v.portal === p.id && v.view === view)
  const place = (view: string, slot: number) => {
    const next = current.map((v) => (v !== null && v.portal === p.id && v.view === view ? null : v))
    if (slot >= 0) next[slot] = { portal: p.id, view }
    save.mutate(next)
  }
  if (!p.running) {
    const off = offLine(p.name, 'its slot views', p.on)
    return (
      <Panel title="Slot views" id="views" empty={off}>
        <p className={styles.muted}>{off}</p>
      </Panel>
    )
  }
  const none = views.data?.glance.length === 0 && layout.error === null
  return (
    <Panel title="Slot views" id="views" empty={fold(none, p, 'No glance views', 'its slot views')}>
      <p className={styles.muted}>The glances this portal offers, and the slot that shows each.</p>
      <ListState pending={views.isPending} error={views.error} />
      <ListState pending={layout.isPending} error={layout.error} />
      {layout.data !== undefined && slots === undefined && (
        <p className={styles.muted}>The slots come with the desktop scene&apos;s layout.</p>
      )}
      {views.data?.glance.length === 0 && (
        <p className={styles.muted}>This portal has no glance views.</p>
      )}
      {views.data?.glance.map((v) => (
        <label key={v.id} className={page.row}>
          <span>
            {v.label} <span className={styles.muted}>{v.shape}</span>
          </span>
          <select
            value={String(slotOf(v.id))}
            disabled={save.isPending || slots === undefined}
            onChange={(e) => {
              place(v.id, Number(e.currentTarget.value))
            }}
          >
            <option value="-1">Not shown</option>
            {current.map((_, i) => (
              <option key={i} value={String(i)}>
                Slot {i + 1}
              </option>
            ))}
          </select>
        </label>
      ))}
      <SaveError error={save.error} />
    </Panel>
  )
}

const CLUSTER_TITLE: Record<Cluster, string> = { home: 'Home', body: 'Body', mind: 'Mind' }
const COMPACT_CHOICES: readonly { value: CompactValue | null; label: string }[] = [
  { value: null, label: 'Default' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
]

/**
 * On the desktop: the widget's cluster and compact choice (PATCH /v1/layout/<id>/cluster and
 * /compact, as the Desktop page sent them) and whether it is on the belt (the belt's { order }).
 */
/** The fixed line under "Keep open on the desktop" (#700): the shell says nothing back to the hub. */
export const KEEP_LINE = 'Applies in the console. A body that finds no room beside it is not shown.'

export function DesktopSection(p: SectionProps) {
  const client = useCore()
  const queryClient = useQueryClient()
  const layout = useCoreGet(LAYOUT, Layout)
  const skin = useHubSkin()
  const done = () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) })
  const widget = encodeURIComponent(p.id)
  const cluster = useMutation<ClusterSaved, CoreError, Cluster>({
    mutationFn: (c) =>
      client.request('PATCH', `${LAYOUT}/${widget}/cluster`, ClusterSaved, {
        body: { cluster: c },
      }),
    onSuccess: done,
  })
  const compact = useMutation<CompactSaved, CoreError, CompactValue | null>({
    mutationFn: (c) =>
      client.request('PATCH', `${LAYOUT}/${widget}/compact`, CompactSaved, {
        body: { compact: c },
      }),
    onSuccess: done,
  })
  const belt = useMutation<SceneSaved, CoreError, string[]>({
    mutationFn: (order) =>
      client.request('PATCH', `${LAYOUT}/scene/belt`, SceneSaved, { body: { order } }),
    onSuccess: done,
  })
  // #700: one id at a time, as the body's own control does, so neither undoes the other.
  const keep = useMutation<KeptSaved, CoreError, boolean>({
    mutationFn: (kept) =>
      client.request('PATCH', `${LAYOUT}/${widget}/kept`, KeptSaved, { body: { kept } }),
    onSuccess: done,
  })
  if (!p.widget) {
    return (
      <Panel title="On the desktop" id="desktop" empty="No widget: it works in the background">
        <p className={styles.muted}>This portal has no widget: it works in the background.</p>
      </Panel>
    )
  }
  const data = layout.data
  const saved = data?.widgets.find((w) => w.widget === p.id)?.cluster
  const inCluster = saved ?? data?.defaultClusters[p.id] ?? 'body'
  const choice = data?.compact?.widgets[p.id] ?? null
  const order = data?.scene?.belt.order ?? []
  const limit = data?.scene?.belt.limit ?? 0
  const at = order.indexOf(p.id)
  const keptIds = data?.scene?.kept?.ids ?? []
  const kept = keptIds.includes(p.id)
  const full = !kept && keptIds.length >= MAX_KEPT
  const saving = cluster.isPending || compact.isPending || belt.isPending || keep.isPending
  return (
    <Panel title="On the desktop" id="desktop">
      <ListState pending={layout.isPending} error={layout.error} />
      {data !== undefined && (
        <>
          <label className={page.row}>
            <span>
              Cluster <span className={styles.muted}>Where Tidy puts its widget</span>
            </span>
            <select
              value={inCluster}
              disabled={saving}
              onChange={(e) => {
                const c = CLUSTERS.find((k) => k === e.currentTarget.value)
                if (c !== undefined) cluster.mutate(c)
              }}
            >
              {CLUSTERS.map((k) => (
                <option key={k} value={k}>
                  {CLUSTER_TITLE[k]}
                </option>
              ))}
            </select>
          </label>
          {data.compact !== undefined && (
            <div className={page.row}>
              <span>
                Compact widget{' '}
                <span className={styles.muted}>Default follows the Desktop page</span>
              </span>
              <span
                role="group"
                aria-label={`Compact for ${p.name}`}
                className={cx(own.choices, skin && sk.seg)}
              >
                {COMPACT_CHOICES.map((c) => (
                  <Button
                    key={c.label}
                    variant={choice === c.value && !skin ? 'primary' : 'default'}
                    aria-pressed={choice === c.value}
                    disabled={saving}
                    onClick={() => {
                      if (choice !== c.value) compact.mutate(c.value)
                    }}
                  >
                    {c.label}
                  </Button>
                ))}
              </span>
            </div>
          )}
          {data.scene !== undefined && (
            <div className={page.row}>
              <span>
                On the belt{' '}
                <span className={styles.muted}>
                  {at >= 0
                    ? `Socket ${String(at + 1)} of ${String(limit)}`
                    : order.length >= limit
                      ? 'The belt is full'
                      : 'In the collection only'}
                </span>
              </span>
              <SkinSwitch
                checked={at >= 0}
                label="On the belt"
                disabled={saving || (at < 0 && (!p.running || order.length >= limit))}
                onChange={(on) => {
                  belt.mutate(on ? [...order, p.id] : order.filter((o) => o !== p.id))
                }}
              />
            </div>
          )}
          {data.scene !== undefined && (
            <div className={page.row}>
              <span>
                Keep open on the desktop{' '}
                <span className={styles.muted}>
                  {full && 'Four are already kept open. '}
                  {KEEP_LINE}
                </span>
              </span>
              <SkinSwitch
                checked={kept}
                label="Keep open on the desktop"
                disabled={saving || (!kept && (!p.running || full))}
                onChange={(on) => {
                  keep.mutate(on)
                }}
              />
            </div>
          )}
        </>
      )}
      <SaveError error={cluster.error ?? compact.error ?? belt.error ?? keep.error} />
    </Panel>
  )
}
