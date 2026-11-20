// The hub's Alerts page (#937; docs/design/v1-screens.md, section 7): what Silas sends on Telegram
// and when (ADR-0015). Delivery for all of them at the top (#209), then the owner's own alerts,
// then each portal's as a compact row that opens to its options, with an × that removes it and a
// fold that restores it. Every change saves at once, as `cli alerts` does.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Chip, Toggle } from '@silas/ui'
import { useEffect, useState } from 'react'
import type { z } from 'zod'
import {
  AlertDelivery,
  AlertsView,
  AlertView,
  coreKey,
  Plugins,
  QUIET_MODES,
  useCoreGet,
  type QuietMode,
} from './api.ts'
import own from './AlertsPage.module.css'
import rows from './AutomationsPage.module.css'
import styles from './Hub.module.css'
import { useRefusals } from './refusals.ts'
import { YourAlerts } from './YourAlerts.tsx'

const ALERTS = '/v1/alerts'

/** The alert every owner-made alert sends through: its quiet mode heads "Your alerts". */
const OWNER_ALERT = 'core.automation'

/** How long "Removed …" and its Undo stay, unless another change comes first. */
const UNDO_MS = 8_000

/** What an alert does in quiet hours, in the owner's words. */
const QUIET_TEXT: Record<QuietMode, string> = {
  send: 'Send it anyway',
  hold: 'Wait until they end',
  drop: 'Drop it',
}

/** A row's word when its quiet mode isn't the default, waiting. */
const QUIET_WORD: Record<QuietMode, string | null> = {
  send: 'Sends in quiet hours',
  hold: null,
  drop: 'Dropped in quiet hours',
}

/** The quiet hours a switch turns on, until the owner sets their own. */
const NIGHT = { start: '22:00', end: '07:00' } as const

type Alerts = z.output<typeof AlertsView>
interface AlertPatch {
  on?: boolean
  options?: Record<string, number | boolean>
  quiet?: QuietMode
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
      {data !== undefined && (
        <DeliveryFields
          telegram={data.telegram}
          delivery={data.delivery}
          tries={tries}
          disabled={pending}
          onSave={(body) => {
            setUndo(null)
            saveDelivery.mutate(body)
          }}
        />
      )}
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
          {ownerAlert !== undefined && (
            <QuietSelect
              value={ownerAlert.quiet}
              disabled={pending}
              onChange={(quiet) => {
                change(ownerAlert, { quiet })
              }}
            />
          )}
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
    </div>
  )
}

/** "In quiet hours": send anyway, wait until they end, or drop. */
function QuietSelect(props: {
  value: QuietMode
  disabled: boolean
  onChange: (quiet: QuietMode) => void
}) {
  return (
    <label className={`${styles.field} ${own.quiet}`}>
      In quiet hours
      <select
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => {
          const value = e.currentTarget.value
          const quiet = QUIET_MODES.find((q) => q === value)
          if (quiet !== undefined) props.onChange(quiet)
        }}
      >
        {QUIET_MODES.map((q) => (
          <option key={q} value={q}>
            {QUIET_TEXT[q]}
          </option>
        ))}
      </select>
    </label>
  )
}

/**
 * One portal's alert: its title (the way to open it), one line of what it says, what waits, its
 * quiet word, its switch and its ×. Open, its options and what it does in quiet hours.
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
  const word = QUIET_WORD[a.quiet]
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
            {word !== null && <span className={rows.meta}>{word}</span>}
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
          {/* Core refuses to remove its own alerts, so they have no ×. */}
          {a.owner !== 'core' && (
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
          <QuietSelect
            value={a.quiet}
            disabled={props.disabled}
            onChange={(quiet) => {
              props.onChange({ quiet })
            }}
          />
        </div>
      )}
    </li>
  )
}

/**
 * Delivery, for every alert (#209): whether Telegram can send, quiet hours, the hourly limit and
 * how long a failed send is retried. Each change sends only what PATCH /v1/alerts takes:
 * `quietHours` ({ start, end } or null), `perHour` (a number or null) or `expiryMinutes`.
 */
function DeliveryFields(props: {
  telegram: Alerts['telegram']
  delivery: AlertDelivery
  /** A field's refusals (refusals.ts), by its key in the PATCH: a new count starts it over. */
  tries: (field: string) => string
  disabled: boolean
  onSave: (body: object) => void
}) {
  const { quietHours, perHour, expiryMinutes } = props.delivery
  const { on, chatSet } = props.telegram
  return (
    <section aria-label="Delivery" className={own.strip}>
      <div className={own.telegram}>
        {on && chatSet ? (
          <Chip>Telegram on</Chip>
        ) : (
          <>
            <Chip tone="warn">{on ? 'No Telegram chat' : 'Telegram off'}</Chip>
            <span className={styles.hint}>
              {on
                ? 'No chat is paired yet, so no alert can be sent.'
                : 'The bot is off, so no alert can be sent yet.'}
            </span>
          </>
        )}
      </div>
      <div className={own.fields}>
        <label className={styles.line}>
          <Toggle
            checked={quietHours !== null}
            label="Quiet hours"
            disabled={props.disabled}
            onChange={(on) => {
              props.onSave({ quietHours: on ? NIGHT : null })
            }}
          />
          Quiet hours
        </label>
        {quietHours !== null && (
          <QuietHoursFields
            key={`${quietHours.start}-${quietHours.end}:${props.tries('quietHours')}`}
            value={quietHours}
            disabled={props.disabled}
            onSave={(q) => {
              props.onSave({ quietHours: q })
            }}
          />
        )}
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
      <p className={styles.hint}>
        In quiet hours each alert goes anyway, waits until they end or is dropped, as it is set.
        Past the hourly limit, the rest go in one summary, apart from those set to send anyway.
      </p>
    </section>
  )
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

/** Quiet hours' start and end, saved when either field loses focus with a new, whole time. */
function QuietHoursFields(props: {
  value: { start: string; end: string }
  disabled: boolean
  onSave: (value: { start: string; end: string }) => void
}) {
  const [start, setStart] = useState(props.value.start)
  const [end, setEnd] = useState(props.value.end)
  const commit = () => {
    if (!HHMM.test(start) || !HHMM.test(end)) {
      setStart(props.value.start)
      setEnd(props.value.end)
    } else if (start !== props.value.start || end !== props.value.end) {
      props.onSave({ start, end })
    }
  }
  return (
    <>
      <label className={`${styles.field} ${own.time}`}>
        From
        <input
          type="time"
          value={start}
          disabled={props.disabled}
          onChange={(e) => {
            setStart(e.currentTarget.value)
          }}
          onBlur={commit}
        />
      </label>
      <label className={`${styles.field} ${own.time}`}>
        To
        <input
          type="time"
          value={end}
          disabled={props.disabled}
          onChange={(e) => {
            setEnd(e.currentTarget.value)
          }}
          onBlur={commit}
        />
      </label>
    </>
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
