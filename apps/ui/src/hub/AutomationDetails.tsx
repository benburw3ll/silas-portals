// The open row of the Automations page (#159; docs/design/v1-screens.md, section 3): its params
// (AutomationParams.tsx), the dry run (#158), the last 20 runs and, for the owner's own, Delete.
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import {
  AutomationDryRun,
  AutomationRuns,
  type AutomationView,
  coreKey,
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
