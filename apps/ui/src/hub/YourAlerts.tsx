// The owner's own alerts on the Alerts page (#937): owner-made automations whose actions are only
// alerts, each with its switch, Edit and Delete, and the "New alert" builder (AlertBuilder.tsx)
// that makes and edits them. One the builder can't show is edited on the Automations page.
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Toggle } from '@silas/ui'
import { AlertBuilder } from './AlertBuilder.tsx'
import { type AlertForm, blankForm, specToForm } from './alertRule.ts'
import { AutomationsView, type AutomationView, coreKey, useCoreGet } from './api.ts'
import { at, AUTOMATIONS, Ok, ownerMade, when } from './AutomationParts.tsx'
import own from './AutomationsPage.module.css'
import styles from './Hub.module.css'
import { pageHref } from './route.ts'
import mine from './YourAlerts.module.css'

/**
 * Made by the owner, and every action (at least one) an alert. Listed here only: the Automations
 * page leaves these out of "Yours" (#1440).
 */
export const isOwnAlert = (a: AutomationView): boolean => {
  const actions = a.spec?.actions ?? []
  return ownerMade(a) && actions.length > 0 && actions.every((x) => 'alert' in x)
}

/** The builder that is open: a new alert (`id` null) or one of the rows, with its form. */
type Open = { id: string | null; form: AlertForm } | null

/**
 * The builder left open when the page went (its own link to Settings, the rail): it opens again,
 * as it was, on the next visit. In memory only, never stored; Save and Cancel forget it.
 */
let parked: Open = null

/** "Your alerts": the list, its "New alert" button and the builder. Self-contained. */
export function YourAlerts() {
  const list = useCoreGet(AUTOMATIONS, AutomationsView)
  const [kept, setOpen] = useState<Open>(() => parked)
  const alerts = (list.data?.automations ?? []).filter(isOwnAlert)
  // A kept edit whose alert has gone since (deleted by asking Silas) opens nothing.
  const open =
    kept?.id != null && list.isSuccess && !alerts.some((a) => a.id === kept.id) ? null : kept
  const park = (form: AlertForm) => {
    parked = open === null ? null : { id: open.id, form }
  }
  const close = () => {
    parked = null
    setOpen(null)
  }
  return (
    <div className={mine.section}>
      {open === null && (
        <div className={mine.head}>
          <p className={styles.hint}>
            {list.isSuccess && alerts.length === 0
              ? 'An alert of your own sends your words to Telegram when something happens, at a time, or at sunrise or sunset.'
              : ''}
          </p>
          <Button
            variant="primary"
            onClick={() => {
              setOpen({ id: null, form: blankForm() })
            }}
          >
            New alert
          </Button>
        </div>
      )}
      {open?.id === null && (
        <AlertBuilder id={null} initial={open.form} onDone={close} onForm={park} />
      )}
      {list.isPending && <p className={styles.hint}>Loading…</p>}
      {list.error !== null && <p className={styles.error}>{list.error.message}</p>}
      {alerts.length > 0 && (
        <ul className={own.rows} aria-label="Your alerts">
          {alerts.map((a) =>
            open !== null && open.id === a.id ? (
              <li key={a.id}>
                <AlertBuilder id={a.id} initial={open.form} onDone={close} onForm={park} />
              </li>
            ) : (
              <AlertRow
                key={a.id}
                a={a}
                onEdit={(form) => {
                  setOpen({ id: a.id, form })
                }}
              />
            ),
          )}
        </ul>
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

/** When it last went: the time, "Failed" in red when it didn't, or not yet. */
function LastSent({ a }: { a: AutomationView }) {
  const run = a.lastRun
  if (run === null) return <p className={own.meta}>Not sent yet</p>
  if (run.outcome === 'done') return <p className={own.meta}>Last sent {when(run.at)}</p>
  return (
    <p className={own.meta}>
      Last tried {when(run.at)} · <span className={styles.error}>Failed</span>
    </p>
  )
}

/** One alert: its title, core's summary, when it last went, Edit, its switch and ×. */
function AlertRow({ a, onEdit }: { a: AutomationView; onEdit: (form: AlertForm) => void }) {
  const client = useCore()
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: coreKey(AUTOMATIONS) })
  const save = useMutation<unknown, CoreError, boolean>({
    mutationFn: (on) => client.request('PATCH', at(a.id), Ok, { body: { on } }),
    onSuccess: refresh,
  })
  const remove = useMutation<unknown, CoreError>({
    mutationFn: () => client.request('DELETE', at(a.id), Ok),
    onSuccess: refresh,
  })
  const [asking, setAsking] = useState(false)
  const form = specToForm(a.spec, a.title)
  // Switching off always works; switching on waits until it can run.
  const canSwitch = a.on || a.available
  return (
    <li className={own.row}>
      <div className={mine.rowHead}>
        <div className={mine.rowText}>
          <span className={mine.title}>{a.title}</span>
          <span className={own.summary}>{a.summary}</span>
          {a.available || a.reason === null ? (
            <LastSent a={a} />
          ) : (
            <p className={own.warn}>
              <Reason text={a.reason} />
            </p>
          )}
        </div>
        <div className={mine.controls}>
          {form === null ? (
            <a className={mine.link} href={pageHref('automations', location.hash)}>
              Edit in Automations
            </a>
          ) : (
            <Button
              onClick={() => {
                onEdit(form)
              }}
            >
              Edit
            </Button>
          )}
          <Toggle
            checked={a.on}
            label={a.title}
            disabled={!canSwitch || save.isPending}
            onChange={(on) => {
              save.mutate(on)
            }}
          />
          <button
            type="button"
            className={mine.remove}
            aria-label={`Delete ${a.title}`}
            title="Delete"
            disabled={asking}
            onClick={() => {
              setAsking(true)
            }}
          >
            ×
          </button>
        </div>
      </div>
      {asking && (
        <div className={mine.confirm} role="group" aria-label={`Delete ${a.title}?`}>
          <span>Delete “{a.title}”?</span>
          <Button
            disabled={remove.isPending}
            onClick={() => {
              remove.mutate()
            }}
          >
            Delete
          </Button>
          <button
            type="button"
            className={mine.textButton}
            onClick={() => {
              setAsking(false)
            }}
          >
            Keep
          </button>
        </div>
      )}
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
      {remove.error !== null && (
        <p className={styles.error} role="alert">
          Not deleted: {remove.error.message}
        </p>
      )}
    </li>
  )
}
