// The open row of the Automations page (#159; docs/design/v1-screens.md, section 3): its params
// (AutomationParams.tsx), the nudges it starts (#525), the dry run (#158), the last 20 runs and,
// for the owner's own, Delete.
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Toggle } from '@silas/ui'
import { z } from 'zod'
import {
  AutomationDryRun,
  AutomationRuns,
  type AutomationView,
  coreKey,
  NudgesView,
  useCoreGet,
} from './api.ts'
import { AutomationParams } from './AutomationParams.tsx'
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
  const remove = useMutation<unknown, CoreError>({
    mutationFn: () => client.request('DELETE', at(a.id), Ok),
    onSuccess: refresh,
  })
  const [showRuns, setShowRuns] = useState(false)
  const [asking, setAsking] = useState(false)
  const skips = Object.entries(a.skips).filter(([, n]) => n > 0)
  return (
    <div className={own.details}>
      <AutomationParams
        a={a}
        onSaved={() => {
          // A dry run from before the change no longer says what would happen.
          dry.reset()
        }}
      />
      <AutomationNudges
        a={a}
        onSaved={() => {
          dry.reset()
        }}
      />
      <WithoutAsking a={a} />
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

/** What the switch says once the OK no longer holds (ADR-0082): the spec or a value changed. */
export const LAPSED_LINE = 'Changed since: asks again'

/**
 * The owner's OK for this one automation (ADR-0082): "Runs without asking", only for one whose
 * calls ask. On gives the OK for it as it is now; off takes it away. Once its spec or a value
 * that applies changed, the OK no longer holds: the switch is off and says so.
 */
function WithoutAsking({ a }: { a: AutomationView }) {
  const client = useCore()
  const queryClient = useQueryClient()
  const flip = useMutation<unknown, CoreError, boolean>({
    mutationFn: (ok) => client.request('POST', `${at(a.id)}/ok`, Ok, { body: { ok } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(AUTOMATIONS) }),
  })
  if (a.asks.length === 0 && a.ok === 'none') return null
  return (
    <div className={styles.actions}>
      <Toggle
        checked={a.ok === 'held'}
        label="Runs without asking"
        disabled={flip.isPending || (a.ok !== 'held' && a.asks.length === 0)}
        onChange={(ok) => {
          flip.mutate(ok)
        }}
      />
      <span>Runs without asking</span>
      {a.ok === 'lapsed' && <span className={own.meta}>{LAPSED_LINE}</span>}
      {flip.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {flip.error.message}
        </p>
      )}
    </div>
  )
}

/** Core names a condition by its place in the spec ("conditions.0"); the owner counts from 1. */
const words = (text: string) =>
  // Only core's own references: not a payload path such as "weather.conditions.2".
  text.replace(
    /(?<![\w."])conditions\.(\d+)(?!\w|\.\w)/g,
    (_m, n: string) => `condition ${String(Number(n) + 1)}`,
  )
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** #158's explanation: whether it would fire now, and each condition with why. */
function DryRunResult({ result }: { result: AutomationDryRun }) {
  const { verdict } = result
  return (
    <div className={own.dry} aria-label="Dry run result">
      <p>
        {verdict.fires ? 'It would run now.' : 'It would not run now'}
        {!verdict.fires && verdict.reason !== undefined && `: ${words(verdict.reason)}`}
        {!verdict.fires && verdict.reason === undefined && '.'}
      </p>
      {result.problems.map((p) => (
        <p key={p}>{words(p)}</p>
      ))}
      {result.conditions.length > 0 && (
        <ul>
          {result.conditions.map((c) => (
            <li key={c.at}>
              {c.holds ? '✓' : '✗'} {capital(words(c.at))}
              {c.why !== undefined && `: ${words(c.why)}`}
            </li>
          ))}
        </ul>
      )}
      {verdict.warnings.map((w) => (
        <p key={w}>{words(w)}</p>
      ))}
    </div>
  )
}

const NudgeAction = z.looseObject({
  nudge: z.looseObject({ name: z.string(), key: z.string().optional() }),
})
type NudgeAction = z.output<typeof NudgeAction>

/**
 * The nudges an automation starts (#525): each `nudge` action with a choice of the nudges the
 * owner switched on (GET /v1/nudges). The owner's own saves a new choice at once with
 * PATCH { spec }; a portal's default shows the nudge its code sets. Nothing with no such action.
 */
function AutomationNudges({ a, onSaved }: { a: AutomationView; onSaved: () => void }) {
  const actions = a.spec?.actions ?? []
  const starts = actions.flatMap((x, i) => {
    const parsed = NudgeAction.safeParse(x)
    return parsed.success ? [{ i, action: parsed.data }] : []
  })
  if (starts.length === 0) return null
  return <NudgePicks a={a} actions={actions} starts={starts} onSaved={onSaved} />
}

function NudgePicks(props: {
  a: AutomationView
  actions: Record<string, unknown>[]
  starts: { i: number; action: NudgeAction }[]
  onSaved: () => void
}) {
  const { a, actions, starts } = props
  const client = useCore()
  const queryClient = useQueryClient()
  const list = useCoreGet('/v1/nudges', NudgesView)
  const save = useMutation<unknown, CoreError, Record<string, unknown>[]>({
    mutationFn: (next) =>
      client.request('PATCH', at(a.id), Ok, { body: { spec: { ...a.spec, actions: next } } }),
    onSuccess: () => {
      props.onSaved()
      return queryClient.invalidateQueries({ queryKey: coreKey(AUTOMATIONS) })
    },
  })
  const all = list.data?.nudges ?? []
  const on = all.filter((n) => n.on)
  const editable = a.source !== 'default'
  return (
    <>
      <h4 className={styles.label}>
        Nudges it starts {save.isSuccess && <span className={styles.ok}>Saved</span>}
      </h4>
      <div className={styles.form}>
        {starts.map(({ i, action }) => {
          const { name } = action.nudge
          const current = all.find((n) => n.name === name)
          return (
            <label key={`${String(i)}:${name}`} className={styles.field}>
              Starts the nudge
              <select
                value={name}
                disabled={!editable || save.isPending || list.isPending}
                onChange={(e) => {
                  const v = e.currentTarget.value
                  if (v === name) return
                  const nudge = { ...action.nudge, name: v }
                  save.mutate(actions.map((x, j) => (j === i ? { ...action, nudge } : x)))
                }}
              >
                {current?.on !== true && (
                  <option value={name}>
                    {current?.title ?? name} ({current === undefined ? 'not here' : 'off'})
                  </option>
                )}
                {on.map((n) => (
                  <option key={n.name} value={n.name}>
                    {n.title}
                  </option>
                ))}
              </select>
            </label>
          )
        })}
      </div>
      {!editable && (
        <p className={styles.muted}>Its portal&apos;s code sets the nudge it starts.</p>
      )}
      {on.length === 0 && list.isSuccess && (
        <p className={styles.muted}>No nudge is switched on: switch one on to choose it here.</p>
      )}
      {list.error !== null && <p className={styles.error}>{list.error.message}</p>}
      {save.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
    </>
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
        // A run stops at the action that failed, so it is the last (a nudge's `running` before
        // it is no failure, #525).
        const failed = r.actions.at(-1)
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
