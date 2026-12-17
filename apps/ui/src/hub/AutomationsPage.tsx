// The hub's Automations page (#159; docs/design/v1-screens.md, section 3): every automation by
// cluster and portal, then the owner's own, each with its switch and last run; a click opens its
// params, dry run and run log (AutomationDetails.tsx). Making and editing one stays in the API
// and `cli` (#293).
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Chip, Toggle } from '@silas/ui'
import {
  AssistantView,
  AutomationsView,
  type AutomationView,
  type Cluster,
  CLUSTERS,
  coreKey,
  Layout,
  Plugins,
  Profile,
  useCoreGet,
} from './api.ts'
import { AutomationDetails } from './AutomationDetails.tsx'
import {
  at,
  AUTOMATIONS,
  Dot,
  Ok,
  OUTCOME,
  OUTCOME_REASON,
  ownerMade,
  skipText,
  when,
} from './AutomationParts.tsx'
import own from './AutomationsPage.module.css'
import styles from './Hub.module.css'
import { InboxCard } from './Inbox.tsx'
import { pageHref } from './route.ts'
import { isOwnAlert } from './YourAlerts.tsx'

/** The column headings: the widgets' clusters (section 2), then the owner's own. */
const CLUSTER_TITLE: Record<Cluster, string> = { home: 'Home', body: 'Body', mind: 'Mind & tools' }

const usesSun = (a: AutomationView) =>
  a.spec !== null && ('sun' in a.spec.trigger || (a.spec.conditions ?? []).some((c) => 'sun' in c))

export function AutomationsPage() {
  const list = useCoreGet(AUTOMATIONS, AutomationsView)
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const layout = useCoreGet('/v1/layout', Layout)
  const profile = useCoreGet('/v1/profile', Profile)
  // Silas's name, for the inbox's words; until it is read, "the assistant".
  const assistant = useCoreGet('/v1/assistant', AssistantView)
  const name = assistant.data?.settings.name.trim() ?? ''
  const [open, setOpen] = useState<string | null>(null)
  const names = new Map((plugins.data?.plugins ?? []).map((p) => [p.id, p.name]))
  // The same cluster a portal's widget sits in on the Desktop page.
  const saved = new Map((layout.data?.widgets ?? []).map((w) => [w.widget, w.cluster]))
  const clusterOf = (id: string): Cluster =>
    saved.get(id) ?? layout.data?.defaultClusters[id] ?? 'body'
  const all = list.data?.automations ?? []
  // A portal's rule that can't run until a value is set, and is off, waits in one closed fold
  // under the rest (#1441): shipped and never set up, it is not something gone wrong.
  const waiting = (a: AutomationView) => !ownerMade(a) && !a.available && !a.on
  const later = all.filter(waiting)
  const portals = all.filter((a) => !ownerMade(a) && !waiting(a))
  // The owner's alerts are listed on Alerts only, each with its switch there (#1440).
  const alerts = all.filter(isOwnAlert).length
  const yours = all.filter((a) => ownerMade(a) && !isOwnAlert(a))
  const columns = [
    ...CLUSTERS.map((c) => {
      const inCluster = portals.filter((a) => clusterOf(a.owner) === c)
      const owners = [...new Set(inCluster.map((a) => a.owner))].sort((x, y) =>
        (names.get(x) ?? x).localeCompare(names.get(y) ?? y),
      )
      return {
        key: c,
        title: CLUSTER_TITLE[c],
        groups: owners.map((o) => ({
          key: o,
          name: names.get(o) ?? o,
          items: inCluster.filter((a) => a.owner === o),
        })),
      }
    }),
    {
      key: 'yours',
      title: 'Yours',
      groups: [{ key: 'yours', name: null, items: yours }],
    },
  ].filter((col) => col.groups.some((g) => g.items.length > 0))
  // A rule still waiting in the fold is not one the owner runs: no warning for it (#1498).
  const needsLocation =
    profile.data?.profile.location === null && all.some((a) => usesSun(a) && !waiting(a))
  // None at all: the empty line says to ask, so the head doesn't say it too.
  const none = list.data !== undefined && columns.length === 0
  const toggle = (id: string) => {
    setOpen((o) => (o === id ? null : id))
  }
  return (
    <div className={own.page}>
      <h1>Automations</h1>
      <div className={own.head}>
        <p className={styles.lead}>
          What runs on its own, with no AI: a trigger, its conditions, its actions.
        </p>
        {!none && (
          <p className={styles.muted}>To add one, ask {name === '' ? 'the assistant' : name}.</p>
        )}
      </div>
      <InboxCard name={name} />
      {list.isPending && <p className={styles.muted}>Loading…</p>}
      {list.error !== null && <p className={styles.error}>{list.error.message}</p>}
      {needsLocation && (
        <p className={own.warn} role="status">
          A sun automation needs a location. Set it in{' '}
          <a href={pageHref('settings', location.hash)}>Settings</a>.
        </p>
      )}
      {none && (
        <p>
          No automations yet. Ask {name === '' ? 'the assistant' : name}: when this happens, do
          that.
        </p>
      )}
      {alerts > 0 && (
        <p className={styles.muted}>
          {alerts === 1 ? 'Your alert is' : `Your ${String(alerts)} alerts are`} on the{' '}
          <a href={pageHref('alerts', location.hash)}>Alerts</a> page.
        </p>
      )}
      <div className={own.columns}>
        {columns.map((col) => (
          <section key={col.key} aria-label={col.title} className={own.column}>
            <h2 className={styles.section}>{col.title}</h2>
            {col.groups.map((g) => (
              <section key={g.key} aria-label={g.name ?? undefined}>
                {g.name !== null && <h3 className={own.portal}>{g.name}</h3>}
                <ul className={own.rows}>
                  {g.items.map((a) => (
                    <AutomationRow
                      key={a.id}
                      a={a}
                      open={open === a.id}
                      onToggle={() => {
                        toggle(a.id)
                      }}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </section>
        ))}
      </div>
      {later.length > 0 && (
        <details className={own.later} data-later>
          <summary>{later.length} more can be set up</summary>
          <ul className={own.rows}>
            {later.map((a) => (
              <AutomationRow
                key={a.id}
                a={a}
                portal={names.get(a.owner) ?? a.owner}
                open={open === a.id}
                onToggle={() => {
                  toggle(a.id)
                }}
              />
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/** A reason in words, with "Settings" as a link to the Settings page when it names it. */
function Reason({ text }: { text: string }) {
  const i = text.indexOf('Settings')
  if (i < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <a href={pageHref('settings', location.hash)}>Settings</a>
      {text.slice(i + 'Settings'.length)}
    </>
  )
}
/** The newest of the last run and the last skip: a dot, the time, the outcome and its reason. */
function LastRun({ a }: { a: AutomationView }) {
  const run = a.lastRun
  const skip = a.lastSkipAt
  if (run === null && skip === null) return <p className={own.meta}>Not run yet</p>
  if (skip !== null && (run === null || Date.parse(skip) > Date.parse(run.at))) {
    return (
      <p className={own.meta}>
        <Dot tone="neutral" /> {when(skip)} · Skipped
        {a.lastSkipReason !== null && `: ${skipText(a.lastSkipReason)}`}
      </p>
    )
  }
  if (run === null) return null
  const o = OUTCOME[run.outcome]
  const why = OUTCOME_REASON[run.outcome]
  return (
    <p className={own.meta}>
      <Dot tone={o.tone} /> {when(run.at)} · {o.word}
      {why !== undefined && `: ${why}`}
    </p>
  )
}

export function AutomationRow({
  a,
  open,
  onToggle,
  portal,
}: {
  a: AutomationView
  open: boolean
  onToggle: () => void
  /** Its portal's name, for a row shown outside its portal's group (the set-up fold, #1441). */
  portal?: string
}) {
  const client = useCore()
  const queryClient = useQueryClient()
  const save = useMutation<unknown, CoreError, object>({
    mutationFn: (body) => client.request('PATCH', at(a.id), Ok, { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(AUTOMATIONS) }),
  })
  // Switching off always works; switching on waits until it can run.
  const canSwitch = a.on || a.available
  return (
    <li className={open ? `${own.row} ${own.open}` : own.row}>
      <div
        className={own.rowHead}
        // A click anywhere on the row opens it; the title button is the keyboard's way in.
        onClick={onToggle}
      >
        <div className={own.rowText}>
          <span className={own.titleLine}>
            <button
              type="button"
              className={own.title}
              aria-expanded={open}
              onClick={(e) => {
                e.stopPropagation()
                onToggle()
              }}
            >
              {a.title}
            </button>
            {portal !== undefined && <span className={own.meta}>{portal}</span>}
            {/* In the set-up fold a rule waiting on a value is no warning: it says what it needs. */}
            {!a.available && portal === undefined && <Chip tone="warn">Unavailable</Chip>}
          </span>
          <span className={own.summary}>{a.summary}</span>
          {a.available || a.reason === null ? (
            <LastRun a={a} />
          ) : (
            <p className={portal === undefined ? own.warn : own.meta}>
              <Reason text={a.reason} />
            </p>
          )}
        </div>
        <span
          onClick={(e) => {
            e.stopPropagation()
          }}
        >
          <Toggle
            checked={a.on}
            label={a.title}
            disabled={!canSwitch || save.isPending}
            onChange={(on) => {
              save.mutate({ on })
            }}
          />
        </span>
      </div>
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
      {open && <AutomationDetails a={a} />}
    </li>
  )
}
