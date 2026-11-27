// GitHub's Runners view (the owner's finding, 2026-11-27): each runner of the watched repositories
// with a dot and a word for its state, and under a busy one the job it runs now, grouped by
// repository when more than one has runners; at the foot, a fold on how runners work. It reads
// github.runners when the view opens and on the body's refresh. Colour carries state and none of it
// is a failure: busy in the info tone, idle plain, offline muted. Never red or amber: a runner
// that isn't started is parked, not broken.
import type { CoreError } from '@silas/sdk/client'
import { Button } from '@silas/ui'
import { useState } from 'react'
import type { RunnerJob, RunnerList, RunnerRow, RunnerState } from '../contract.ts'
import {
  age,
  cap,
  ellipsis,
  ErrorLine,
  hairline,
  list,
  muted,
  number,
  PICK,
  quiet,
} from './shared.tsx'

const STATES: Record<RunnerState, { word: string; color: string }> = {
  busy: { word: 'Busy', color: PICK },
  idle: { word: 'Idle', color: 'var(--wb-text)' },
  offline: { word: 'Offline', color: 'var(--wb-text-muted)' },
}

/** "Running build of CI for #12 · 4m": what a busy runner runs, and for how long. */
export function jobLine(job: RunnerJob, now: number): string {
  const what = job.workflow === '' ? job.name : `${job.name} of ${job.workflow}`
  const target = job.pull !== null ? `#${String(job.pull)}` : job.branch
  const since = job.startedAt === null ? '' : ` · ${age(job.startedAt, now)}`
  return `Running ${what}${target === null ? '' : ` for ${target}`}${since}`
}

export function RunnersBody({
  data,
  error,
  account,
  now,
}: {
  data: RunnerList | undefined
  error: CoreError | null
  /** The token's account: its repositories show by their short name. */
  account: string | null
  now: number
}) {
  const label = (repo: string) =>
    account !== null && repo.startsWith(`${account}/`) ? repo.slice(account.length + 1) : repo
  const grouped = (data?.repos.length ?? 0) > 1
  return (
    <div data-gh-runners="" style={{ display: 'grid', gap: 16, minWidth: 0 }}>
      {error !== null && <ErrorLine error={error} />}
      {data?.error != null && (
        <p style={muted} data-jobs-error="">
          Jobs not read: {data.error}
        </p>
      )}
      {data?.repos.length === 0 && (
        <p style={muted} data-empty="">
          No self-hosted runners.
        </p>
      )}
      {data?.repos.map((repo) => (
        <section
          key={repo.repo}
          aria-label={repo.repo}
          data-runners-repo={repo.repo}
          style={{ display: 'grid', gap: 4, minWidth: 0 }}
        >
          {grouped && (
            <p style={{ ...cap, ...ellipsis }} title={repo.repo}>
              {label(repo.repo)}
            </p>
          )}
          <ul style={list}>
            {repo.runners.map((runner, i) => (
              <RunnerItem key={runner.name} runner={runner} first={i === 0} now={now} />
            ))}
          </ul>
        </section>
      ))}
      {data !== undefined && <HowRunnersWork />}
    </div>
  )
}

/** One runner: a dot, its name and its state's word; a busy one's job on a second line. */
function RunnerItem({ runner, first, now }: { runner: RunnerRow; first: boolean; now: number }) {
  const state = STATES[runner.state]
  const line = runner.job === null ? null : jobLine(runner.job, now)
  return (
    <li
      data-runner={runner.name}
      data-state={runner.state}
      style={{
        display: 'grid',
        gridTemplateColumns: '10px minmax(0, 1fr) auto',
        alignItems: 'center',
        columnGap: 8,
        rowGap: 2,
        padding: '6px 0',
        borderTop: first ? undefined : hairline,
        minWidth: 0,
      }}
    >
      <span
        aria-hidden
        data-dot=""
        style={{
          width: 8,
          height: 8,
          boxSizing: 'border-box',
          borderRadius: '50%',
          border: `1.5px solid ${state.color}`,
          // Offline is a ring: not started, nothing lit.
          background: runner.state === 'offline' ? 'transparent' : state.color,
        }}
      />
      <span
        title={runner.name}
        style={{ ...ellipsis, ...number, fontSize: 13, color: 'var(--wb-text)' }}
      >
        {runner.name}
      </span>
      <span data-state-word="" style={{ fontSize: 12, color: state.color }}>
        {state.word}
      </span>
      {line !== null && (
        <p data-job="" title={line} style={{ ...muted, ...ellipsis, gridColumn: '2 / 4' }}>
          {line}
        </p>
      )}
    </li>
  )
}

/** The fold at the foot: how runners work, in three plain sentences. */
function HowRunnersWork() {
  const [open, setOpen] = useState(false)
  return (
    <section aria-label="How runners work" style={{ borderTop: hairline, paddingTop: 6 }}>
      <Button
        style={quiet}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
        }}
      >
        <span aria-hidden>{open ? '▾' : '▸'}</span> How runners work
      </Button>
      {open && (
        <div data-how="" style={{ display: 'grid', gap: 4, marginTop: 6, maxWidth: 560 }}>
          <p style={muted}>A runner is a program on this PC that runs a repository’s checks.</p>
          <p style={muted}>
            Idle means it is waiting for work, busy means it is running a job, and offline means it
            is not started.
          </p>
          <p style={muted}>
            Extra runners that are started only for busy stretches are taken off the list when
            stopped, so a missing one is parked, not broken.
          </p>
        </div>
      )}
    </section>
  )
}
