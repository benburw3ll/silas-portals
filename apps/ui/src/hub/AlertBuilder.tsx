// The builder for the owner's own alerts (#937): a name, when it fires (a portal's event with an
// optional "only if", a time on some days, or sunrise or sunset), the message and how often at
// most. It saves an owner automation whose one action is a fixed-text alert (alertRule.ts).
import { type SyntheticEvent, useEffect, useId, useState } from 'react'
import { type UseQueryResult, useMutation, useQueryClient } from '@tanstack/react-query'
import { AUTOMATION_DAYS, MAX_AUTOMATION_ALERT_CHARS, MAX_SUN_OFFSET_MINUTES } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import {
  ALERT_WHEN,
  type AlertForm,
  alertSlug,
  CatalogView,
  DAY_WORDS,
  firstSentence,
  formProblems,
  formToSpec,
  MAX_COOLDOWN_MINUTES,
  MAX_TITLE_CHARS,
  OP_WORDS,
  opsFor,
  type PayloadField,
  payloadFields,
  previewOf,
  problemsOf,
  WHEN_WORDS,
  words,
} from './alertRule.ts'
import { AssistantView, coreKey, useCoreGet } from './api.ts'
import { at, AUTOMATIONS, Ok } from './AutomationParts.tsx'
import styles from './Hub.module.css'
import { pageHref } from './route.ts'
import mine from './YourAlerts.module.css'

const CATALOG = '/v1/catalog'

/** The builder, inline: a new alert (`id` null) or one of the owner's own, prefilled. */
export function AlertBuilder({
  id,
  initial,
  onDone,
  onForm,
}: {
  id: string | null
  initial: AlertForm
  onDone: () => void
  /** Told the form as it changes, so the page can keep the draft while the owner is away. */
  onForm?: (form: AlertForm) => void
}) {
  const client = useCore()
  const queryClient = useQueryClient()
  const catalog = useCoreGet(CATALOG, CatalogView)
  // Who sends it, for the preview: the assistant's name, "Silas" until it is read.
  const assistant = useCoreGet('/v1/assistant', AssistantView)
  const named = assistant.data?.settings.name.trim() ?? ''
  const sender = named === '' ? 'Silas' : named
  const [form, setForm] = useState(initial)
  useEffect(() => {
    onForm?.(form)
  }, [form, onForm])
  const [refused, setRefused] = useState<string[]>([])
  /** A change to the form, or one worked out from the form as it is then (a day's toggle). */
  const set: Patch = (patch) => {
    setForm((f) => ({ ...f, ...(typeof patch === 'function' ? patch(f) : patch) }))
  }
  const save = useMutation<unknown, CoreError, AlertForm>({
    mutationFn: (f) => {
      const title = f.title.trim()
      const spec = formToSpec(f)
      return id === null
        ? client.request('POST', AUTOMATIONS, Ok, {
            body: { slug: alertSlug(title), title, spec, on: true },
          })
        : client.request('PATCH', at(id), Ok, { body: { title, spec } })
    },
    onSuccess: () => {
      onDone()
      return queryClient.invalidateQueries({ queryKey: coreKey(AUTOMATIONS) })
    },
  })
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    const problems = formProblems(form)
    setRefused(problems)
    if (problems.length === 0) save.mutate(form)
  }
  const problems = refused.length > 0 ? refused : save.error === null ? [] : problemsOf(save.error)

  const all = catalog.data?.portals ?? []
  const portal = all.find((p) => p.id === form.portal)
  const name = useId()
  const textLength = form.text.trim().length
  return (
    <form
      className={mine.builder}
      aria-label={id === null ? 'New alert' : `Edit ${initial.title}`}
      onSubmit={submit}
      noValidate
    >
      <h3>{id === null ? 'New alert' : 'Edit alert'}</h3>
      <label className={styles.field}>
        Name
        <input
          value={form.title}
          maxLength={MAX_TITLE_CHARS}
          placeholder="Front door left open"
          onChange={(e) => {
            set({ title: e.currentTarget.value })
          }}
        />
      </label>
      <fieldset className={mine.fieldset}>
        <legend>When</legend>
        <div className={mine.seg}>
          {ALERT_WHEN.map((w) => (
            <label key={w}>
              <input
                type="radio"
                name={name}
                value={w}
                checked={form.when === w}
                onChange={() => {
                  set({ when: w })
                }}
              />
              {WHEN_WORDS[w]}
            </label>
          ))}
        </div>
        {form.when === 'event' && <EventFields form={form} set={set} catalog={catalog} />}
        {form.when === 'time' && <TimeFields form={form} set={set} />}
        {form.when === 'sun' && <SunFields form={form} set={set} />}
      </fieldset>
      <div className={mine.fieldset}>
        <label className={styles.field}>
          Message
          <textarea
            value={form.text}
            rows={3}
            onChange={(e) => {
              set({ text: e.currentTarget.value })
            }}
          />
        </label>
        <div className={mine.under}>
          <p className={styles.hint}>Sent as written: it can’t include the event’s values.</p>
          <span
            className={
              textLength > MAX_AUTOMATION_ALERT_CHARS ? `${mine.count} ${mine.over}` : mine.count
            }
          >
            {textLength} / {MAX_AUTOMATION_ALERT_CHARS}
          </span>
        </div>
      </div>
      <details className={mine.advanced}>
        <summary>Advanced</summary>
        <label className={mine.inline}>
          At most once every
          <input
            type="number"
            aria-label="Minutes between sends"
            min={0}
            max={MAX_COOLDOWN_MINUTES}
            step={1}
            value={Number.isNaN(form.cooldownMinutes) ? '' : form.cooldownMinutes}
            onChange={(e) => {
              set({ cooldownMinutes: e.currentTarget.valueAsNumber })
            }}
          />
          minutes
        </label>
      </details>
      <p className={mine.preview} aria-label="Preview">
        {previewOf(form, portal?.name ?? form.portal, sender)}
      </p>
      {problems.length > 0 && (
        <div className={mine.problems} role="alert">
          <p>Not saved:</p>
          <ul>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <div className={mine.foot}>
        <Button variant="primary" type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </form>
  )
}

type Patch = (patch: Partial<AlertForm> | ((form: AlertForm) => Partial<AlertForm>)) => void

/** Something happens: the portal, its event, and the optional "only if" on its payload. */
function EventFields({
  form,
  set,
  catalog,
}: {
  form: AlertForm
  set: Patch
  catalog: UseQueryResult<CatalogView, CoreError>
}) {
  const all = catalog.data?.portals ?? []
  const portals = all
    .filter((p) => p.on && p.events.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name))
  const portal = all.find((p) => p.id === form.portal)
  const events = portal?.events ?? []
  const event = events.find((e) => e.topic === form.topic)
  const fields = event === undefined ? [] : payloadFields(event.payload)
  const field = fields.find((f) => f.name === form.field)
  // A saved alert's portal or event that is off or gone still shows, so the form says what it is.
  const portalGone = form.portal !== '' && !portals.some((p) => p.id === form.portal)
  const eventGone = form.topic !== '' && event === undefined
  return (
    <>
      {catalog.error !== null && (
        <p className={styles.error}>The portals didn’t load: {catalog.error.message}</p>
      )}
      <div className={mine.fields}>
        <label className={styles.field}>
          Portal
          <select
            value={form.portal}
            onChange={(e) => {
              set({ portal: e.currentTarget.value, topic: '', field: '', value: '' })
            }}
          >
            <option value="">{catalog.isPending ? 'Loading…' : 'Choose a portal'}</option>
            {portalGone && (
              <option value={form.portal}>
                {portal?.name ?? form.portal} ({catalog.isPending ? '…' : 'off'})
              </option>
            )}
            {portals.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          Event
          <select
            value={form.topic}
            disabled={form.portal === ''}
            onChange={(e) => {
              set({ topic: e.currentTarget.value, field: '', kind: 'string', op: 'eq', value: '' })
            }}
          >
            <option value="">Choose what happens</option>
            {eventGone && <option value={form.topic}>{words(form.topic)}</option>}
            {events.map((e) => (
              <option key={e.topic} value={e.topic} title={e.description}>
                {firstSentence(e.description)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {(fields.length > 0 || form.onlyIf) && (
        <label className={mine.check}>
          <input
            type="checkbox"
            checked={form.onlyIf}
            onChange={(e) => {
              set({ onlyIf: e.currentTarget.checked })
            }}
          />
          Only if
        </label>
      )}
      {form.onlyIf && <OnlyIf form={form} set={set} fields={fields} field={field} />}
    </>
  )
}

/** The "only if": a payload field, a comparison in words and a value typed by the field. */
function OnlyIf({
  form,
  set,
  fields,
  field,
}: {
  form: AlertForm
  set: Patch
  fields: PayloadField[]
  field: PayloadField | undefined
}) {
  const pick = (name: string) => {
    const f = fields.find((x) => x.name === name)
    if (f === undefined) {
      set({ field: '', value: '' })
      return
    }
    const value = f.kind === 'boolean' ? 'true' : (f.options?.[0] ?? '')
    set({ field: f.name, kind: f.kind, op: 'eq', value })
  }
  const options = field?.options ?? null
  return (
    <div className={mine.fields}>
      <label className={styles.field}>
        Field
        <select
          value={form.field}
          onChange={(e) => {
            pick(e.currentTarget.value)
          }}
        >
          <option value="">Choose a field</option>
          {form.field !== '' && field === undefined && (
            <option value={form.field}>{words(form.field)}</option>
          )}
          {fields.map((f) => (
            <option key={f.name} value={f.name}>
              {words(f.name)}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        Comparison
        <select
          value={form.op}
          onChange={(e) => {
            const op = opsFor(form.kind).find((o) => o === e.currentTarget.value)
            if (op !== undefined) set({ op })
          }}
        >
          {opsFor(form.kind).map((o) => (
            <option key={o} value={o}>
              {OP_WORDS[o]}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        Value
        {form.kind === 'boolean' || options !== null ? (
          <select
            value={form.value}
            onChange={(e) => {
              set({ value: e.currentTarget.value })
            }}
          >
            {(options ?? ['true', 'false']).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        ) : (
          <input
            type={form.kind === 'number' ? 'number' : 'text'}
            value={form.value}
            maxLength={200}
            {...(field?.min === undefined ? {} : { min: field.min })}
            {...(field?.max === undefined ? {} : { max: field.max })}
            onChange={(e) => {
              set({ value: e.currentTarget.value })
            }}
          />
        )}
      </label>
    </div>
  )
}

/** At a time: "HH:MM", and the days it fires on (all seven: every day). */
function TimeFields({ form, set }: { form: AlertForm; set: Patch }) {
  return (
    <div className={mine.fields}>
      <label className={styles.field}>
        Time
        <input
          type="time"
          value={form.at}
          onChange={(e) => {
            set({ at: e.currentTarget.value })
          }}
        />
      </label>
      <div className={mine.days} role="group" aria-label="Days">
        {AUTOMATION_DAYS.map((d) => {
          const on = form.days.includes(d)
          return (
            <button
              key={d}
              type="button"
              className={mine.day}
              aria-pressed={on}
              // From the days as they are then, so two quick presses both land.
              onClick={() => {
                set((f) => ({
                  days: f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d],
                }))
              }}
            >
              {DAY_WORDS[d]}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Sunrise or sunset, moved by up to three hours either way. */
function SunFields({ form, set }: { form: AlertForm; set: Patch }) {
  return (
    <>
      <div className={mine.fields}>
        <label className={styles.field}>
          Sunrise or sunset
          <select
            value={form.sun}
            onChange={(e) => {
              set({ sun: e.currentTarget.value === 'sunrise' ? 'sunrise' : 'sunset' })
            }}
          >
            <option value="sunrise">Sunrise</option>
            <option value="sunset">Sunset</option>
          </select>
        </label>
        <label className={styles.field}>
          Minutes after (negative: before)
          <input
            type="number"
            min={-MAX_SUN_OFFSET_MINUTES}
            max={MAX_SUN_OFFSET_MINUTES}
            step={1}
            value={Number.isNaN(form.offsetMinutes) ? '' : form.offsetMinutes}
            onChange={(e) => {
              set({ offsetMinutes: e.currentTarget.valueAsNumber })
            }}
          />
        </label>
      </div>
      <p className={styles.hint}>
        Sun alerts need a location in <a href={pageHref('settings', location.hash)}>Settings</a>.
      </p>
    </>
  )
}
