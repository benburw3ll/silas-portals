// github.runners (the owner's finding, 2026-11-27), against the fake GitHub: each runner named
// with its state from the look's own read, a busy one's job read only when asked, and GitHub
// refusing that read still answers the runners. Synthetic data only.
import { describe, expect, it } from 'vitest'
import type { RunnerList } from '../contract.ts'
import { ALPHA, fakeGitHub, harness, later, NOW, TOKEN, world } from './fake-github.ts'

function setup() {
  const w = {
    ...world(),
    runners: [
      { id: 1, name: 'example-runner-1', status: 'online', busy: true },
      { id: 2, name: 'example-runner-2', status: 'online', busy: false },
      { id: 3, name: 'example-runner-3', status: 'offline', busy: false },
    ],
    runs: [
      { id: 501, name: 'Example CI', head_branch: 'feat/example', pull_requests: [{ number: 7 }] },
    ] as unknown[] | number,
    jobs: [
      {
        id: 9001,
        name: 'unit tests',
        status: 'in_progress',
        runner_name: 'example-runner-1',
        workflow_name: 'Example CI',
        started_at: '2026-03-10T14:56:00Z',
      },
      { id: 9002, name: 'lint', status: 'queued', runner_name: null, started_at: null },
    ],
  }
  const route = (path: string, x: typeof w): unknown => {
    if (path.startsWith(`/repos/${ALPHA}/actions/runners`)) {
      return { total_count: x.runners.length, runners: x.runners }
    }
    if (path.startsWith(`/repos/${ALPHA}/actions/runs?status=in_progress`)) {
      return typeof x.runs === 'number' ? x.runs : { total_count: 1, workflow_runs: x.runs }
    }
    if (path.startsWith(`/repos/${ALPHA}/actions/runs/501/jobs`)) {
      return { total_count: x.jobs.length, jobs: x.jobs }
    }
    return undefined
  }
  return harness(fakeGitHub(w, { route }), w)
}

const runsRead = (path: string) => path.includes('/actions/runs')

describe('github.runners', () => {
  it('names each runner with its state, and reads a busy one’s job only when asked', async () => {
    const t = setup()
    await t.job('github.poll')
    // The poll never asks about runs or jobs.
    expect(t.gh.calls.some((c) => runsRead(c.path))).toBe(false)
    const lists = () => t.gh.calls.filter((c) => c.path.includes('/actions/runners')).length
    const before = lists()

    const list = (await t.call('github.runners')) as RunnerList
    expect(list).toEqual({
      repos: [
        {
          repo: ALPHA,
          runners: [
            {
              name: 'example-runner-1',
              state: 'busy',
              job: {
                name: 'unit tests',
                workflow: 'Example CI',
                branch: 'feat/example',
                pull: 7,
                startedAt: '2026-03-10T14:56:00.000Z',
              },
            },
            { name: 'example-runner-2', state: 'idle', job: null },
            { name: 'example-runner-3', state: 'offline', job: null },
          ],
        },
      ],
      checkedAt: NOW.toISOString(),
      error: null,
    })
    // The names and states were the look's: the runners weren't asked for again.
    expect(lists()).toBe(before)
    // Asked again with nothing changed, GitHub answers 304s, which cost nothing of the limit.
    const asked = t.gh.calls.length
    await t.call('github.runners')
    expect(t.gh.calls.slice(asked).map((c) => c.status)).toEqual([304, 304])

    // With no runner busy, no call at all.
    t.w.runners = t.w.runners.map((r) => ({ ...r, busy: false }))
    await t.call('github.refresh', {}, { now: later(1) })
    const idle = t.gh.calls.length
    const after = (await t.call('github.runners', {}, { now: later(1) })) as RunnerList
    expect(after.repos[0]?.runners.map((r) => r.state)).toEqual(['idle', 'idle', 'offline'])
    expect(t.gh.calls.length).toBe(idle)
  })

  it('answers the runners as last read when GitHub refuses the jobs, and never logs the token', async () => {
    const t = setup()
    await t.job('github.poll')
    t.w.runs = 403

    const list = (await t.call('github.runners')) as RunnerList
    expect(list.repos[0]?.runners.map((r) => [r.name, r.state, r.job])).toEqual([
      ['example-runner-1', 'busy', null],
      ['example-runner-2', 'idle', null],
      ['example-runner-3', 'offline', null],
    ])
    expect(list.error).toBe("GitHub didn't let the token read this.")
    for (const line of t.lines) expect(line).not.toContain(TOKEN)
  })
})
