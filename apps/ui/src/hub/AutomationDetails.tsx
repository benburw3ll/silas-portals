// The open row of the Automations page (#159; docs/design/v1-screens.md, section 3): its params,
// saved at once, the dry run (#158), the last 20 runs and, for the owner's own, Delete.
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Slider, Toggle } from '@silas/ui'
import type { z } from 'zod'
import {
  AutomationDryRun,
  type AutomationParamDef,
  AutomationRuns,
  type AutomationView,
  ChoicesOutput,
  coreKey,
  useCoreGet,
} from './api.ts'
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

/** The open row: params, the dry run, the run history and, for the owner's own, Delete. */
export function AutomationDetails({ a }: { a: AutomationView }) {
  const client = useCore()
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: coreKey(AUTOMATIONS) })
  const dry = useMutation<AutomationDryRun, CoreError>({
    mutationFn: () => client.request('POST', `${at(a.id)}/dry-run`, AutomationDryRun, { body: {} }),
  })
  // Bumped when a save fails, so each control starts over from the saved value.
  const [failures, setFailures] = useState(0)
  const save = useMutation<unknown, CoreError, Record<string, unknown>>({
    mutationFn: (params) => client.request('PATCH', at(a.id), Ok, { body: { params } }),
    onSuccess: () => {
      // A dry run from before the change no longer says what would happen.
      dry.reset()
      return refresh()
    },
    onError: () => {
      setFailures((n) => n + 1)
    },
  })
  const remove = useMutation<unknown, CoreError>({
    mutationFn: () => client.request('DELETE', at(a.id), Ok),
    onSuccess: refresh,
  })
  const [showRuns, setShowRuns] = useState(false)
  const [asking, setAsking] = useState(false)
  const params = Object.entries(a.spec?.params ?? {})
  const skips = Object.entries(a.skips).filter(([, n]) => n > 0)
  const setParam = (name: string, value: unknown) => {
    save.mutate({ [name]: value })
  }
  return (
    <div className={own.details}>
      {params.length > 0 && (
        <>
          <h4 className={styles.label}>
            Parameters {save.isSuccess && <span className={styles.ok}>Saved</span>}
          </h4>
          <div className={styles.form}>
            {params.map(([name, def]) => (
              <Param
                key={`${name}:${String(a.values[name])}:${String(failures)}`}
                name={name}
                def={def}
                value={a.values[name]}
                from={a.choicesFrom[name] ?? def.from}
                disabled={save.isPending}
                onSave={(v) => {
                  setParam(name, v)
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
      )}
      {skips.length > 0 && (
        <p className={own.meta}>
          Skipped: {skips.map(([r, n]) => `${skipText(r)} ${String(n)}`).join(' · ')}
          {a.lastSkipReason !== null && ` (last: ${skipText(a.lastSkipReason)})`}
        </p>
      )}
      <div className={styles.actions}>
        <Button
          variant="primary"
          disabled={dry.isPending}
          onClick={() => {
            dry.mutate()
          }}
        >
          ▶ Dry run
        </Button>
        <Button
          aria-expanded={showRuns}
          onClick={() => {
            setShowRuns((s) => !s)
          }}
        >
          {showRuns ? 'Hide run history' : 'Run history'}
        </Button>
        {ownerMade(a) && !asking && (
          <button
            type="button"
            className={own.textButton}
            onClick={() => {
              setAsking(true)
            }}
          >
            Delete
          </button>
        )}
      </div>
      {asking && (
        <div className={styles.actions} role="group" aria-label="Delete this automation?">
          <span>Delete “{a.title}”? It can’t be undone.</span>
          <Button
            disabled={remove.isPending}
            onClick={() => {
              remove.mutate()
            }}
          >
            Yes, delete
          </Button>
          <button
            type="button"
            className={own.textButton}
            onClick={() => {
              setAsking(false)
            }}
          >
            Keep it
          </button>
        </div>
      )}
      {remove.error !== null && (
        <p className={styles.error} role="alert">
          Not deleted: {remove.error.message}
        </p>
      )}
      {dry.error !== null && <p className={styles.error}>Dry run failed: {dry.error.message}</p>}
      {dry.data !== undefined && <DryRunResult result={dry.data} />}
      {showRuns && <RunHistory id={a.id} />}
    </div>
  )
}

/** #158's explanation: whether it would fire now, and each condition with why. */
function DryRunResult({ result }: { result: AutomationDryRun }) {
  const { verdict } = result
  return (
    <div className={own.dry} aria-label="Dry run result">
      <p>
        {verdict.fires ? 'It would run now.' : 'It would not run now'}
        {!verdict.fires && verdict.reason !== undefined && `: ${verdict.reason}`}
        {!verdict.fires && verdict.reason === undefined && '.'}
      </p>
      {result.problems.map((p) => (
        <p key={p}>{p}</p>
      ))}
      {result.conditions.length > 0 && (
        <ul>
          {result.conditions.map((c) => (
            <li key={c.at}>
              {c.holds ? '✓' : '✗'} {c.at}
              {c.why !== undefined && `: ${c.why}`}
            </li>
          ))}
        </ul>
      )}
      {verdict.warnings.map((w) => (
        <p key={w}>{w}</p>
      ))}
    </div>
  )
}

const RUNS_SHOWN = 20

/** The last 20 runs, newest first: the outcome, the time, and the action that failed. */
function RunHistory({ id }: { id: string }) {
  const runs = useCoreGet(`${at(id)}/runs?limit=${String(RUNS_SHOWN)}`, AutomationRuns)
  if (runs.isPending) return <p className={styles.muted}>Loading…</p>
  if (runs.error !== null) return <p className={styles.error}>{runs.error.message}</p>
  if (runs.data.runs.length === 0) return <p className={styles.muted}>No runs yet.</p>
  return (
    <ul className={own.runs} aria-label="Run history">
      {runs.data.runs.slice(0, RUNS_SHOWN).map((r, i) => {
        const o = OUTCOME[r.outcome]
        const failed = r.actions.find((x) => x.outcome !== 'done' && x.outcome !== 'ok')
        const why =
          OUTCOME_REASON[r.outcome] ??
          (r.outcome === 'failed' && failed !== undefined ? `${failed.name} ${failed.outcome}` : '')
        return (
          <li key={`${r.at}:${String(i)}`}>
            <Dot tone={o.tone} /> {o.word} · {when(r.at)}
            {why !== '' && ` · ${why}`}
          </li>
        )
      })}
    </ul>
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
  const commit = () => {
    if (text !== '' && text !== value) onSave(text)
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
