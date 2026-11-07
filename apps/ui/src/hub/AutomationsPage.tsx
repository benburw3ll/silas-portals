// The hub's Automations page (#159; docs/design/v1-screens.md, section 3): every automation by
// cluster and portal, then the owner's own, each with its switch, params, dry run and run log.
// Changes save at once. Making and editing one stays in the API and `cli` (#293).
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Chip, Slider, Toggle } from '@silas/ui'
import type { Tone } from '@silas/ui'
import { z } from 'zod'
import {
  AutomationDryRun,
  type AutomationParamDef,
  AutomationRuns,
  AutomationsView,
  type AutomationView,
  ChoicesOutput,
  type Cluster,
  CLUSTERS,
  coreKey,
  Layout,
  Plugins,
  Profile,
  type RunOutcome,
  useCoreGet,
} from './api.ts'
import own from './AutomationsPage.module.css'
import styles from './Hub.module.css'

const AUTOMATIONS = '/v1/automations'
const at = (id: string) => `${AUTOMATIONS}/${encodeURIComponent(id)}`
const when = (iso: string) => new Date(iso).toLocaleString()

/** The column headings: the widgets' clusters (section 2), then the owner's own. */
const CLUSTER_TITLE: Record<Cluster, string> = { home: 'Home', body: 'Body', mind: 'Mind & tools' }

const OUTCOME: Record<RunOutcome, { word: string; tone: Tone }> = {
  done: { word: 'Success', tone: 'good' },
  failed: { word: 'Failed', tone: 'bad' },
  loop: { word: 'Failed', tone: 'bad' },
  timeout: { word: 'Failed', tone: 'bad' },
}
const OUTCOME_REASON: Partial<Record<RunOutcome, string>> = {
  loop: 'it kept triggering itself',
  timeout: 'it took too long',
}

/** Core's skip reasons (apps/core/src/automations/store.ts), in words. */
const SKIP_TEXT: Record<string, string> = {
  condition: 'a condition did not hold',
  cooldown: 'still cooling down',
  hourly: 'its hourly limit',
  global: 'the global limit',
  running: 'already running',
}
const skipText = (r: string) => SKIP_TEXT[r] ?? r

/** Made by the owner (or approved from a proposal): listed under Yours, and can be deleted. */
const ownerMade = (a: AutomationView) => a.source !== 'default' || a.owner === 'core'

const usesSun = (a: AutomationView) =>
  a.spec !== null && ('sun' in a.spec.trigger || (a.spec.conditions ?? []).some((c) => 'sun' in c))

const Ok = z.unknown()

export function AutomationsPage() {
  const list = useCoreGet(AUTOMATIONS, AutomationsView)
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const layout = useCoreGet('/v1/layout', Layout)
  const profile = useCoreGet('/v1/profile', Profile)
  const [open, setOpen] = useState<string | null>(null)
  const names = new Map((plugins.data?.plugins ?? []).map((p) => [p.id, p.name]))
  // The same cluster a portal's widget sits in on the Widgets page.
  const saved = new Map((layout.data?.widgets ?? []).map((w) => [w.widget, w.cluster]))
  const clusterOf = (id: string): Cluster =>
    saved.get(id) ?? layout.data?.defaultClusters[id] ?? 'body'
  const all = list.data?.automations ?? []
  const portals = all.filter((a) => !ownerMade(a))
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
      groups: [{ key: 'yours', name: null, items: all.filter(ownerMade) }],
    },
  ].filter((col) => col.groups.some((g) => g.items.length > 0))
  const needsLocation = profile.data?.profile.location === null && all.some(usesSun)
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
        <p className={styles.muted}>To add one, ask the assistant.</p>
      </div>
      {list.isPending && <p className={styles.muted}>Loading…</p>}
      {list.error !== null && <p className={styles.error}>{list.error.message}</p>}
      {needsLocation && (
        <p className={own.warn} role="status">
          A sun automation needs a location. Set it in <a href="#/settings">Settings</a>.
        </p>
      )}
      {list.data !== undefined && all.length === 0 && (
        <div>
          <p>No contraptions running yet.</p>
          <p className={styles.muted}>
            Portals ship their automations switched off. The ones that can run appear here as the
            portals are set up.
          </p>
        </div>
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
      <a href="#/settings">Settings</a>
      {text.slice(i + 'Settings'.length)}
    </>
  )
}

const DOT: Record<Tone, string | undefined> = {
  good: own.good,
  warn: own.warnTone,
  bad: own.bad,
  info: own.info,
  neutral: own.neutral,
}

function Dot({ tone }: { tone: Tone }) {
  return <span className={`${own.dot ?? ''} ${DOT[tone] ?? ''}`} aria-hidden />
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

function AutomationRow({
  a,
  open,
  onToggle,
}: {
  a: AutomationView
  open: boolean
  onToggle: () => void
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
            {!a.available && <Chip tone="warn">Unavailable</Chip>}
          </span>
          <span className={own.summary}>{a.summary}</span>
          {a.available || a.reason === null ? (
            <LastRun a={a} />
          ) : (
            <p className={own.warn}>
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
      {open && <Details a={a} />}
    </li>
  )
}

/** The open row: params, the dry run, the run history and, for the owner's own, Delete. */
function Details({ a }: { a: AutomationView }) {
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
