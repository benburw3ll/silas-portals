// The hub's Alerts page (#937; docs/design/v1-screens.md, section 7): what Silas sends on Telegram
// and when (ADR-0015). The owner's own alerts, then each portal's as a compact row that opens to
// its options, with an × that removes it and a fold that restores it; then the nudges, the weekly
// brief and the quiet check (#1440); delivery's limits for all of them in a closed fold below
// (#209, #1441). Every change saves at once, as `cli alerts` does.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Chip, Toggle } from '@silas/ui'
import { useEffect, useState } from 'react'
import type { z } from 'zod'
import { AlertDelivery, AlertsView, AlertView, coreKey, Plugins, useCoreGet } from './api.ts'
import own from './AlertsPage.module.css'
import rows from './AutomationsPage.module.css'
import styles from './Hub.module.css'
import { NoticedCard } from './NoticedCard.tsx'
import { NudgesCard } from './NudgesCard.tsx'
import { QuietCheckCard } from './QuietCheckCard.tsx'
import { useRefusals } from './refusals.ts'
import { WeeklyBriefCard } from './WeeklyBriefCard.tsx'
import { YourAlerts } from './YourAlerts.tsx'

const ALERTS = '/v1/alerts'

/** The alert every owner-made alert sends through: its switch heads "Your alerts". */
const OWNER_ALERT = 'core.automation'

/** How long "Removed …" and its Undo stay, unless another change comes first. */
const UNDO_MS = 8_000

type Alerts = z.output<typeof AlertsView>
interface AlertPatch {
  on?: boolean
  options?: Record<string, number | boolean>
  removed?: boolean
}

export function AlertsPage() {
  const client = useCore()
  const queryClient = useQueryClient()
  const alerts = useCoreGet(ALERTS, AlertsView)
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const [open, setOpen] = useState<string | null>(null)
  /** The alert just removed, for the line with Undo. */
  const [undo, setUndo] = useState<{ name: string; title: string } | null>(null)
  useEffect(() => {
    if (undo === null) return
    const timer = setTimeout(() => {
      setUndo(null)
    }, UNDO_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [undo])
  const refresh = () => queryClient.invalidateQueries({ queryKey: coreKey(ALERTS) })
  // Each refused field starts over from the saved value, and only that one (refusals.ts).
  const { tries, refused } = useRefusals()
  // The last refusal of either save, shown until a later save of either goes through.
  const [refusal, setRefusal] = useState<CoreError | null>(null)
  const save = useMutation<AlertView, CoreError, { name: string; body: AlertPatch }>({
    onError: (err, { name, body }) => {
      setRefusal(err)
      refused(...Object.keys(body.options ?? {}).map((field) => `${name}.${field}`))
    },
    mutationFn: ({ name, body }) =>
      client.request('PATCH', `${ALERTS}/${encodeURIComponent(name)}`, AlertView, { body }),
    // Core's answer is the alert as it now is: the row moves at once, then the list is read again.
    onSuccess: (view) => {
      setRefusal(null)
      queryClient.setQueryData<Alerts>(coreKey(ALERTS), (old) =>
        old === undefined
          ? old
          : { ...old, alerts: old.alerts.map((a) => (a.name === view.name ? view : a)) },
      )
      void refresh()
    },
  })
  const saveDelivery = useMutation<AlertDelivery, CoreError, object>({
    mutationFn: (body) => client.request('PATCH', ALERTS, AlertDelivery, { body }),
    onSuccess: () => {
      setRefusal(null)
      return refresh()
    },
    onError: (err, body) => {
      setRefusal(err)
      refused(...Object.keys(body))
    },
  })
  /** One alert's change; any change but a removal ends the last one's Undo. */
  const change = (a: AlertView, body: AlertPatch) => {
    setUndo(null)
    save.mutate(
      { name: a.name, body },
      body.removed === true
        ? {
            onSuccess: () => {
              setUndo({ name: a.name, title: a.title })
              setOpen((o) => (o === a.name ? null : o))
            },
          }
        : undefined,
    )
  }
  const pending = save.isPending || saveDelivery.isPending
  const data = alerts.data
  const names = new Map((plugins.data?.plugins ?? []).map((p) => [p.id, p.name]))
  // Core's own alerts are Silas's; every other owner is a portal, by its name.
  const portalName = (owner: string) => (owner === 'core' ? 'Silas' : (names.get(owner) ?? owner))
  const all = data?.alerts ?? []
  const ownerAlert = all.find((a) => a.name === OWNER_ALERT)
  const shown = all.filter((a) => a.name !== OWNER_ALERT && !a.removed)
  const removed = all.filter((a) => a.name !== OWNER_ALERT && a.removed)
  // Portals by name, Silas's own after them.
  const owners = [...new Set(shown.map((a) => a.owner))].sort((x, y) =>
    x === 'core' ? 1 : y === 'core' ? -1 : portalName(x).localeCompare(portalName(y)),
  )
  return (
    <div className={rows.page}>
      <h1>Alerts</h1>
      <p className={styles.lead}>
        What Silas sends you on Telegram, and when. Every change saves at once.
      </p>
      {alerts.isPending && <p className={styles.muted}>Loading…</p>}
      {alerts.error !== null && <p className={styles.error}>{alerts.error.message}</p>}
      {data !== undefined && <TelegramLine telegram={data.telegram} />}
      {refusal !== null && (
        <p className={styles.error} role="alert">
          Not saved: {refusal.message}
        </p>
      )}
      {undo !== null && (
        <p className={own.undo} role="status">
          Removed “{undo.title}”.
          <button
            type="button"
            className={rows.textButton}
            disabled={save.isPending}
            onClick={() => {
              const a = all.find((x) => x.name === undo.name)
              if (a !== undefined) change(a, { removed: false })
            }}
          >
            Undo
          </button>
        </p>
      )}
      <section aria-label="Your alerts" className={own.section}>
        <div className={own.sectionHead}>
          <h2 className={styles.section}>Your alerts</h2>
        </div>
        {ownerAlert?.on === false && (
          <p className={rows.warn}>
            Switched off, so none of your alerts is sent.{' '}
            <button
              type="button"
              className={rows.textButton}
              disabled={save.isPending}
              onClick={() => {
                change(ownerAlert, { on: true })
              }}
            >
              Switch on
            </button>
          </p>
        )}
        <YourAlerts />
      </section>
      {data !== undefined && (
        <section aria-label="From portals" className={own.section}>
          <h2 className={styles.section}>From portals</h2>
          {shown.length === 0 && (
            <p className={styles.muted}>
              {removed.length > 0
                ? 'Every portal’s alert is removed. Restore one below.'
                : 'No portal sends alerts yet.'}
            </p>
          )}
          {owners.map((o) => (
            <section key={o} aria-label={portalName(o)}>
              <h3 className={rows.portal}>{portalName(o)}</h3>
              <ul className={rows.rows}>
                {shown
                  .filter((a) => a.owner === o)
                  .map((a) => (
                    <AlertRow
                      key={a.name}
                      a={a}
                      open={open === a.name}
                      tries={tries}
                      disabled={pending}
                      onToggle={() => {
                        setOpen((x) => (x === a.name ? null : a.name))
                      }}
                      onChange={(body) => {
                        change(a, body)
                      }}
                    />
                  ))}
              </ul>
            </section>
          ))}
        </section>
      )}
      {removed.length > 0 && (
        <details className={own.removed}>
          <summary>Removed ({removed.length})</summary>
          <ul className={rows.rows}>
            {removed.map((a) => (
              <li key={a.name} className={`${rows.row} ${own.gone}`}>
                <span className={own.goneText}>
                  <b>{a.title}</b>
                  <span className={rows.meta}>{portalName(a.owner)}</span>
                </span>
                <button
                  type="button"
                  className={rows.textButton}
                  aria-label={`Restore ${a.title}`}
                  disabled={save.isPending}
                  onClick={() => {
                    change(a, { removed: false })
                  }}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {/* What else Silas sends on Telegram, each under its own heading (#1440): the nudges, the
          weekly report and the quiet check moved here from the Silas page, unchanged. */}
      <section aria-label="From Silas" className={own.section}>
        <h2 className={styles.section}>From Silas</h2>
        <NudgesCard />
        <WeeklyBriefCard />
        <NoticedCard />
        <QuietCheckCard />
      </section>
      {/* The limits for every alert, under the lists in a closed fold (#1441): the page opens on
          the alerts, which are what the owner comes to change. */}
      {data !== undefined && (
        <details className={own.removed} data-limits>
          <summary>Limits</summary>
          <DeliveryFields
            delivery={data.delivery}
            tries={tries}
            disabled={pending}
            onSave={(body) => {
              setUndo(null)
              saveDelivery.mutate(body)
            }}
          />
        </details>
      )}
    </div>
  )
}

/**
 * Whether Telegram can send (#209), at the top only when it can't: with the bot on and a chat
 * paired it says nothing, and the page opens on the alerts (#1441).
 */
function TelegramLine({ telegram }: { telegram: Alerts['telegram'] }) {
  const { on, chatSet } = telegram
  if (on && chatSet) return null
  return (
    <p className={own.telegram} role="status">
      <Chip tone="warn">{on ? 'No Telegram chat' : 'Telegram off'}</Chip>
      <span className={styles.hint}>
        {on
          ? 'No chat is paired yet, so no alert can be sent.'
          : 'The bot is off, so no alert can be sent yet.'}
      </span>
    </p>
  )
}

/**
 * One portal's alert: its title (the way to open it), one line of what it says, what waits, its
 * switch and its ×. Open, its options.
 */
function AlertRow(props: {
  a: AlertView
  open: boolean
  /** A field's refusals (refusals.ts), by `<alert>.<option>`: a new count starts it over. */
  tries: (field: string) => string
  disabled: boolean
  onToggle: () => void
  onChange: (body: AlertPatch) => void
}) {
  const { a, open } = props
  return (
    <li className={open ? `${rows.row} ${rows.open}` : rows.row}>
      <div
        className={rows.rowHead}
        // A click anywhere on the row opens it; the title button is the keyboard's way in.
        onClick={props.onToggle}
      >
        <div className={rows.rowText}>
          <span className={rows.titleLine}>
            <button
              type="button"
              className={rows.title}
              aria-expanded={open}
              onClick={(e) => {
                e.stopPropagation()
                props.onToggle()
              }}
            >
              {a.title}
            </button>
            {a.active > 0 && <Chip tone="warn">{a.active} waiting</Chip>}
          </span>
          <span className={`${rows.summary} ${open ? '' : own.clamp}`}>{a.description}</span>
        </div>
        <span
          className={own.controls}
          onClick={(e) => {
            e.stopPropagation()
          }}
        >
          <Toggle
            checked={a.on}
            label={a.title}
            disabled={props.disabled}
            onChange={(on) => {
              props.onChange({ on })
            }}
          />
          {/* Core refuses to remove its own alerts: they have no ×, only its room, so every switch
              on the page lines up (#1497). */}
          {a.owner === 'core' ? (
            <span className={own.removeSlot} aria-hidden="true" />
          ) : (
            <button
              type="button"
              className={own.remove}
              aria-label={`Remove ${a.title}`}
              title="Remove"
              disabled={props.disabled}
              onClick={() => {
                props.onChange({ removed: true })
              }}
            >
              <span aria-hidden="true">×</span>
            </button>
          )}
        </span>
      </div>
      {open && (
        <div className={own.options}>
          {Object.entries(a.schema.properties ?? {}).map(([field, prop]) => {
            const value = a.options[field]
            const label = prop.description ?? field
            return prop.type === 'boolean' ? (
              <label key={field} className={styles.line}>
                <Toggle
                  checked={value === true}
                  label={label}
                  disabled={props.disabled}
                  onChange={(v) => {
                    props.onChange({ options: { [field]: v } })
                  }}
                />
                {label}
              </label>
            ) : (
              <AlertNumber
                key={`${field}:${String(value)}:${props.tries(`${a.name}.${field}`)}`}
                label={label}
                value={typeof value === 'number' ? value : 0}
                min={prop.minimum}
                max={prop.maximum}
                step={prop.type === 'integer' ? 1 : 'any'}
                onSave={(v) => {
                  props.onChange({ options: { [field]: v } })
                }}
              />
            )
          })}
        </div>
      )}
    </li>
  )
}

/**
 * Delivery's limits, for every alert (#209): the hourly limit and how long a failed send is
 * retried. Each change sends only what PATCH /v1/alerts takes: `perHour` (a number or null) or
 * `expiryMinutes`.
 */
function DeliveryFields(props: {
  delivery: AlertDelivery
  /** A field's refusals (refusals.ts), by its key in the PATCH: a new count starts it over. */
  tries: (field: string) => string
  disabled: boolean
  onSave: (body: object) => void
}) {
  const { perHour, expiryMinutes } = props.delivery
  return (
    <section aria-label="Delivery" className={own.strip}>
      <div className={own.fields}>
        <PerHourField
          key={`${String(perHour)}:${props.tries('perHour')}`}
          value={perHour}
          disabled={props.disabled}
          onSave={(n) => {
            props.onSave({ perHour: n })
          }}
        />
        <ExpiryField
          key={`${String(expiryMinutes)}:${props.tries('expiryMinutes')}`}
          value={expiryMinutes}
          disabled={props.disabled}
          onSave={(n) => {
            props.onSave({ expiryMinutes: n })
          }}
        />
      </div>
      <p className={styles.hint}>Past the hourly limit, the rest go in one summary.</p>
    </section>
  )
}

/** A whole number in range, saved when the field loses focus or Enter is pressed. */
function useWhole(props: {
  value: number | null
  min: number
  max: number
  /** Blank saves null when the value may be none; otherwise blank puts the value back. */
  blank: boolean
  onSave: (value: number | null) => void
}) {
  const shown = props.value === null ? '' : String(props.value)
  const [text, setText] = useState(shown)
  const commit = () => {
    const n = Number(text)
    if (text.trim() === '' && props.blank) {
      if (props.value !== null) props.onSave(null)
    } else if (
      text.trim() !== '' &&
      Number.isInteger(n) &&
      n >= props.min &&
      n <= props.max &&
      n !== props.value
    ) {
      props.onSave(n)
    } else {
      setText(shown)
    }
  }
  return {
    value: text,
    onChange: (e: { currentTarget: HTMLInputElement }) => {
      setText(e.currentTarget.value)
    },
    onBlur: commit,
    onKeyDown: (e: { key: string }) => {
      if (e.key === 'Enter') commit()
    },
  }
}

/** The most alerts an hour, 1 to 60, or blank for no limit. */
function PerHourField(props: {
  value: number | null
  disabled: boolean
  onSave: (value: number | null) => void
}) {
  const input = useWhole({ ...props, min: 1, max: 60, blank: true })
  return (
    <label className={`${styles.field} ${own.number}`}>
      Most alerts an hour
      <input
        type="number"
        min={1}
        max={60}
        step={1}
        placeholder="No limit"
        disabled={props.disabled}
        {...input}
      />
    </label>
  )
}

/** How long a failed send is tried again, 1 to 1,440 minutes. */
function ExpiryField(props: { value: number; disabled: boolean; onSave: (value: number) => void }) {
  const input = useWhole({
    value: props.value,
    min: 1,
    max: 1440,
    blank: false,
    onSave: (n) => {
      if (n !== null) props.onSave(n)
    },
  })
  return (
    <label className={`${styles.field} ${own.number}`}>
      Retry a failed send for
      <span className={own.unit}>
        <input type="number" min={1} max={1440} step={1} disabled={props.disabled} {...input} />
        min
      </span>
    </label>
  )
}

/** A number option, saved when the field loses focus or Enter is pressed. */
function AlertNumber(props: {
  label: string
  value: number
  min: number | undefined
  max: number | undefined
  step: number | 'any'
  onSave: (value: number) => void
}) {
  const [text, setText] = useState(String(props.value))
  const commit = () => {
    const n = Number(text)
    if (text.trim() !== '' && Number.isFinite(n) && n !== props.value) props.onSave(n)
    else setText(String(props.value))
  }
  return (
    <label className={`${styles.field} ${own.number}`}>
      {props.label}
      <input
        type="number"
        value={text}
        {...(props.min === undefined ? {} : { min: props.min })}
        {...(props.max === undefined ? {} : { max: props.max })}
        step={props.step}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
    </label>
  )
}
