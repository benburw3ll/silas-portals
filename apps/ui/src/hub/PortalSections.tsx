// A portal's page's sections (#616; docs/design/v1-screens.md, section 7, "A portal's page"): each
// reads the list it always did from core and keeps this portal's part, saves with the PATCH it
// always did, and shows its own loading and error line, so one slow list never blanks the page.
// An off portal has no master, nudges or views loaded: each section says so plainly.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Toggle } from '@silas/ui'
import { useState } from 'react'
import {
  AutomationsView,
  type Cluster,
  CLUSTERS,
  ClusterSaved,
  coreKey,
  KeptSaved,
  Layout,
  MAX_KEPT,
  MastersView,
  MasterView,
  NudgesView,
  useCoreGet,
} from './api.ts'
import { AUTOMATIONS } from './AutomationParts.tsx'
import { AutomationRow } from './AutomationsPage.tsx'
import autos from './AutomationsPage.module.css'
import styles from './Hub.module.css'
import { NudgeRows } from './NudgesCard.tsx'
import { actionWords, Panel } from './PortalParts.tsx'
import page from './PortalPage.module.css'
import { useRefusals } from './refusals.ts'

const MASTERS = '/v1/masters'
const NUDGES = '/v1/nudges'
const LAYOUT = '/v1/layout'

/** The page's sections, in order: their anchors and their names in the section list. */
export const SECTIONS = [
  ['goals', 'Goals'],
  ['nudges', 'Nudges'],
  ['automations', 'Automations'],
  ['may', 'Silas may'],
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

/** A section's one line when it holds nothing: its words, or the off line. */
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
    // A nudge starts at its want's time and /v1/nudges says when: a saved goal moves the nudge
    // rows' "Starts at" too, so both lists are read again.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: coreKey(MASTERS) }),
        queryClient.invalidateQueries({ queryKey: coreKey(NUDGES) }),
      ]),
  })
  return { masters, master: masters.data?.masters.find((m) => m.id === id), save }
}

/** Goals and times: the master's wants, saved on blur; a switch among them stays a switch. */
export function GoalsSection(p: SectionProps) {
  const { masters, master, save } = useMaster(p.id)
  // A refused goal starts over from the saved value, and only that one (refusals.ts).
  const { tries, refused } = useRefusals()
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
              <Toggle
                checked={w.value === true}
                label={w.describe}
                disabled={save.isPending}
                onChange={(v) => {
                  save.mutate({ wants: { [w.field]: v } })
                }}
              />
            </div>
          ) : w.kind === 'enum' ? (
            // A choice is a select: "No goal" clears it.
            <label key={w.field} className={styles.field}>
              {w.describe}
              <select
                value={typeof w.value === 'string' ? w.value : ''}
                disabled={save.isPending}
                onChange={(e) => {
                  const raw = e.currentTarget.value
                  save.mutate({ wants: { [w.field]: raw === '' ? null : raw } })
                }}
              >
                <option value="">No goal</option>
                {(w.options ?? []).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            // The saved value is in the key: a goal changed elsewhere (Telegram, `cli masters
            // set`) remounts the field with it, so a blur never saves the old one back.
            <GoalInput
              key={`${w.field}:${String(w.value)}:${tries(w.field)}`}
              want={w}
              disabled={save.isPending}
              onSave={(value) => {
                save.mutate(
                  { wants: { [w.field]: value } },
                  {
                    onError: () => {
                      refused(w.field)
                    },
                  },
                )
              }}
            />
          ),
        )}
      </div>
      <SaveError error={save.error} />
    </Panel>
  )
}

/**
 * A number or time goal, saved when it loses focus; emptied, it clears the goal ("No goal"). A
 * time is the browser's time field, which gives HH:MM; a number is a number field. What the
 * browser can't read (a lone "-", a half-typed time) also reads as empty, with `badInput` set:
 * that is never sent, and the field shows the saved goal again.
 */
function GoalInput(props: {
  want: MasterView['wants'][number]
  disabled: boolean
  onSave: (value: string | number | null) => void
}) {
  const w = props.want
  const saved = typeof w.value === 'number' || typeof w.value === 'string' ? String(w.value) : ''
  return (
    <label className={styles.field}>
      {w.describe}
      <input
        type={w.kind === 'time' ? 'time' : 'number'}
        defaultValue={saved}
        placeholder="None"
        disabled={props.disabled}
        onBlur={(e) => {
          const input = e.currentTarget
          const raw = input.value.trim()
          const value = raw === '' ? null : w.kind === 'number' ? Number(raw) : raw
          if (input.validity.badInput || (typeof value === 'number' && !Number.isFinite(value))) {
            input.value = saved
          } else if (value !== w.value) {
            props.onSave(value)
          }
        }}
      />
    </label>
  )
}

/**
 * Nudges: the portal's nudge rows (NudgesCard's), then the master's own check-ins that are not
 * among them, each a switch sending { nudges: { <name>: { on } } }.
 */
export function NudgesSection(p: SectionProps) {
  const { masters, master, save } = useMaster(p.id)
  const nudges = useCoreGet(NUDGES, NudgesView)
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
            <Toggle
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

/** One action Silas may run: its words, and Auto, Ask or Never. */
function MayRow(props: {
  a: MasterView['may'][number]
  disabled: boolean
  onSave: (may: string) => void
}) {
  const { a } = props
  return (
    <label className={page.row}>
      <span title={a.action}>{actionWords(a.action, a.label)}</span>
      <select
        value={a.may}
        disabled={props.disabled}
        onChange={(e) => {
          props.onSave(e.currentTarget.value)
        }}
      >
        <option value="auto">Auto</option>
        <option value="ask">Ask</option>
        <option value="never">Never</option>
      </select>
    </label>
  )
}

/**
 * What Silas may do: Auto, Ask or Never per action, and the memory switch. The writes are listed;
 * the reads, which change nothing and are nearly always Auto, fold under their count, closed
 * (#1498). Each keeps its select: only how the rows are grouped changed.
 */
export function MaySection(p: SectionProps) {
  const { masters, master, save } = useMaster(p.id)
  const none = masters.data !== undefined && master === undefined
  const writes = master?.may.filter((a) => a.mutates) ?? []
  const reads = master?.may.filter((a) => !a.mutates) ?? []
  const row = (a: MasterView['may'][number]) => (
    <MayRow
      key={a.action}
      a={a}
      disabled={save.isPending}
      onSave={(may) => {
        save.mutate({ may: { [a.action]: may } })
      }}
    />
  )
  return (
    <Panel
      title="What Silas may do"
      id="may"
      empty={fold(none, p, 'Nothing Silas may do', 'what Silas may do')}
    >
      <p className={styles.muted}>Auto runs it, Ask waits for your OK, Never is never offered.</p>
      <ListState pending={masters.isPending} error={masters.error} />
      {masters.data !== undefined && master === undefined && (
        <p className={styles.muted}>
          {p.running
            ? 'This portal has nothing Silas may do.'
            : offLine(p.name, 'what Silas may do', p.on)}
        </p>
      )}
      {writes.map(row)}
      {reads.length > 0 && (
        <details className={page.reads}>
          <summary>
            {reads.length} {reads.length === 1 ? 'read' : 'reads'}
          </summary>
          {reads.map(row)}
        </details>
      )}
      {master !== undefined && (
        <div className={page.row}>
          <span>
            Remember things about {master.name}{' '}
            <span className={styles.muted}>
              Silas keeps facts about it and recalls them; they are on the Memory page.
            </span>
          </span>
          <Toggle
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

const CLUSTER_TITLE: Record<Cluster, string> = { home: 'Home', body: 'Body', mind: 'Mind & tools' }

/** The fixed line under "Keep open on the desktop" (#700): the shell says nothing back to the hub. */
export const KEEP_LINE = 'Applies in the console. A body that finds no room beside it is not shown.'

/**
 * On the desktop: the portal's cluster (PATCH /v1/layout/<id>/cluster, as the Desktop page sent
 * it) and whether its body is kept open beside the console (#700). The belt and the compact
 * widget went with the door and the widget windows (ADR-0039).
 */
export function DesktopSection(p: SectionProps) {
  const client = useCore()
  const queryClient = useQueryClient()
  const layout = useCoreGet(LAYOUT, Layout)
  const done = () => queryClient.invalidateQueries({ queryKey: coreKey(LAYOUT) })
  const widget = encodeURIComponent(p.id)
  const cluster = useMutation<ClusterSaved, CoreError, Cluster>({
    mutationFn: (c) =>
      client.request('PATCH', `${LAYOUT}/${widget}/cluster`, ClusterSaved, {
        body: { cluster: c },
      }),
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
      <Panel
        title="On the desktop"
        id="desktop"
        empty="Not on the desktop: it works in the background"
      />
    )
  }
  const data = layout.data
  const saved = data?.widgets.find((w) => w.widget === p.id)?.cluster
  const inCluster = saved ?? data?.defaultClusters[p.id] ?? 'body'
  const keptIds = data?.scene?.kept?.ids ?? []
  const kept = keptIds.includes(p.id)
  const full = !kept && keptIds.length >= MAX_KEPT
  const saving = cluster.isPending || keep.isPending
  return (
    <Panel title="On the desktop" id="desktop">
      <ListState pending={layout.isPending} error={layout.error} />
      {data !== undefined && (
        <>
          <label className={page.row}>
            <span>
              Cluster <span className={styles.muted}>Its group on the Portals page</span>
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
          {data.scene !== undefined && (
            <div className={page.row}>
              <span>
                Keep open on the desktop{' '}
                <span className={styles.muted}>
                  {full && 'Six are already kept open. '}
                  {KEEP_LINE}
                </span>
              </span>
              <Toggle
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
      <SaveError error={cluster.error ?? keep.error} />
    </Panel>
  )
}
