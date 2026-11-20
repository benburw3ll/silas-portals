// An automation's params in the open row of the Automations page (#159): a label and a control
// each (number, switch, time, choice), saved at once with PATCH { params }.
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Slider, Toggle } from '@silas/ui'
import type { z } from 'zod'
import { type AutomationParamDef, type AutomationView, ChoicesOutput, coreKey } from './api.ts'
import { at, AUTOMATIONS, Ok } from './AutomationParts.tsx'
import own from './AutomationsPage.module.css'
import styles from './Hub.module.css'
import { useRefusals } from './refusals.ts'

/** The params block; `onSaved` runs after each save. Nothing when the spec has none. */
export function AutomationParams({ a, onSaved }: { a: AutomationView; onSaved: () => void }) {
  const client = useCore()
  const queryClient = useQueryClient()
  // Each refused param starts over from the saved value, and only that one (refusals.ts): another
  // param the owner is still editing keeps its text.
  const { tries, refused } = useRefusals()
  const save = useMutation<unknown, CoreError, Record<string, unknown>>({
    mutationFn: (params) => client.request('PATCH', at(a.id), Ok, { body: { params } }),
    onSuccess: () => {
      onSaved()
      return queryClient.invalidateQueries({ queryKey: coreKey(AUTOMATIONS) })
    },
    onError: (_err, params) => {
      refused(...Object.keys(params))
    },
  })
  const params = Object.entries(a.spec?.params ?? {})
  if (params.length === 0) return null
  return (
    <>
      <h4 className={styles.label}>
        Parameters {save.isSuccess && <span className={styles.ok}>Saved</span>}
      </h4>
      <div className={styles.form}>
        {params.map(([name, def]) => (
          <Param
            key={`${name}:${String(a.values[name])}:${tries(name)}`}
            name={name}
            def={def}
            value={a.values[name]}
            from={a.choicesFrom[name] ?? def.from}
            disabled={save.isPending}
            onSave={(v) => {
              save.mutate({ [name]: v })
            }}
          />
        ))}
      </div>
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
    </>
  )
}

/** One param as a label and its control, saved on change (numbers once the drag or edit ends). */
function Param(props: {
  name: string
  def: AutomationParamDef
  value: unknown
  from: string | undefined
  disabled: boolean
  onSave: (value: unknown) => void
}) {
  const { def, value, disabled, onSave } = props
  if (def.type === 'boolean') {
    return (
      <label className={styles.line}>
        <Toggle checked={value === true} label={def.label} disabled={disabled} onChange={onSave} />
        {def.label}
      </label>
    )
  }
  if (def.type === 'number') {
    return (
      <NumberParam
        def={def}
        value={typeof value === 'number' ? value : undefined}
        disabled={disabled}
        onSave={onSave}
      />
    )
  }
  if (def.type === 'time') {
    return (
      <TimeParam
        def={def}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        onSave={onSave}
      />
    )
  }
  return (
    <ChoiceParam
      label={def.label}
      value={typeof value === 'string' ? value : ''}
      from={props.from}
      disabled={disabled}
      onSave={onSave}
    />
  )
}

function NumberParam(props: {
  def: AutomationParamDef
  value: number | undefined
  disabled: boolean
  onSave: (value: unknown) => void
}) {
  const { def, disabled, onSave } = props
  const saved = props.value
  const [n, setN] = useState(saved ?? def.min ?? 0)
  const [text, setText] = useState(saved === undefined ? '' : String(saved))
  const commit = (v: number) => {
    if (Number.isFinite(v) && v !== saved) onSave(v)
  }
  const commitText = () => {
    const v = Number(text)
    if (text.trim() !== '' && Number.isFinite(v) && v !== saved) onSave(v)
    else setText(saved === undefined ? '' : String(saved))
  }
  const { min, max } = def
  return (
    <label className={styles.field}>
      {def.label}
      <span className={own.number}>
        {min !== undefined && max !== undefined && (
          <Slider
            label={def.label}
            value={n}
            min={min}
            max={max}
            disabled={disabled}
            onChange={(v) => {
              setN(v)
              setText(String(v))
            }}
            onCommit={commit}
          />
        )}
        <input
          type="number"
          aria-label={`${def.label} value`}
          value={text}
          {...(def.min === undefined ? {} : { min: def.min })}
          {...(def.max === undefined ? {} : { max: def.max })}
          disabled={disabled}
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
          onBlur={commitText}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitText()
          }}
        />
      </span>
    </label>
  )
}

function TimeParam(props: {
  def: AutomationParamDef
  value: string
  disabled: boolean
  onSave: (value: unknown) => void
}) {
  const { def, value, disabled, onSave } = props
  const [text, setText] = useState(value)
  // A cleared field saves nothing, so it shows the saved time again, as a number does.
  const commit = () => {
    if (text !== '' && text !== value) onSave(text)
    else setText(value)
  }
  return (
    <label className={styles.field}>
      {def.label}
      <input
        type="time"
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onBlur={commit}
      />
    </label>
  )
}

/** A choice param's select, filled from its read-only `from` action (POST /v1/actions/<name>). */
function ChoiceParam(props: {
  label: string
  value: string
  from: string | undefined
  disabled: boolean
  onSave: (value: unknown) => void
}) {
  const client = useCore()
  const { from } = props
  const choices = useQuery<z.output<typeof ChoicesOutput>, CoreError>({
    queryKey: coreKey(`/v1/actions/${from ?? ''}#choices`),
    queryFn: ({ signal }) =>
      client.request('POST', `/v1/actions/${encodeURIComponent(from ?? '')}`, ChoicesOutput, {
        body: {},
        signal,
      }),
    enabled: from !== undefined,
  })
  const list = choices.data?.output.choices ?? []
  return (
    <label className={styles.field}>
      {props.label}
      <select
        value={props.value}
        disabled={props.disabled || choices.isLoading}
        onChange={(e) => {
          const v = e.currentTarget.value
          if (v !== '' && v !== props.value) props.onSave(v)
        }}
      >
        {(props.value === '' || !list.some((c) => c.id === props.value)) && (
          <option value={props.value}>{props.value === '' ? 'Choose…' : props.value}</option>
        )}
        {list.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </select>
      {choices.error !== null && <span className={styles.error}>{choices.error.message}</span>}
    </label>
  )
}
