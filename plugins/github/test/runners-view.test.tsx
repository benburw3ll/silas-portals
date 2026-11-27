// @vitest-environment jsdom
// GitHub's Runners view (the owner's finding, 2026-11-27), on MockCore with invented repositories
// and runners: its tab only while a runner exists, a busy runner's job on its second line, and an
// offline runner muted, never red or amber. Synthetic data only.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runners, Snapshot, status, type RunnerList } from '../contract.ts'
import Widget from '../ui/index.tsx'

const NOW = new Date('2026-11-20T16:09:00.000Z')
const ALPHA = 'example-account/alpha'
const GAMMA = 'example-account/gamma'

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

const repo = (name: string, runners: Snapshot['repos'][number]['runners']) => ({
  name,
  url: `https://github.com/${name}`,
  runners,
  open: [],
  merged: [],
})

const snapshot = (withRunners: boolean): Snapshot =>
  Snapshot.parse({
    account: 'example-account',
    repos: [
      repo(
        ALPHA,
        withRunners ? { total: 2, online: 2, busy: 1 } : { total: 0, online: 0, busy: 0 },
      ),
      repo(GAMMA, withRunners ? { total: 1, online: 0, busy: 0 } : null),
    ],
    totals: { open: 0, failing: 0, merged: 0, runnersOnline: 2, runnersTotal: 3, runnersBusy: 1 },
    checkedAt: NOW.toISOString(),
    error: null,
    callsLeft: 4100,
    settings: { repos: [] },
  })

const LIST: RunnerList = {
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
            pull: 12,
            startedAt: new Date(NOW.getTime() - 4 * 60_000).toISOString(),
          },
        },
        { name: 'example-runner-2', state: 'idle', job: null },
      ],
    },
    { repo: GAMMA, runners: [{ name: 'example-runner-3', state: 'offline', job: null }] },
  ],
  checkedAt: NOW.toISOString(),
  error: null,
}

function show(snap: Snapshot) {
  const mock = new MockCore().handle(status, () => snap).handle(runners, () => LIST)
  client = mock.client({ plugin: 'github' })
  render(
    <CoreProvider
      client={client}
      queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Widget />
    </CoreProvider>,
  )
  return mock
}

const row = (name: string) => {
  const el = document.querySelector<HTMLElement>(`[data-runner="${name}"]`)
  if (el === null) throw new Error(`No row for ${name}`)
  return el
}

describe('the Runners view', () => {
  it('has its tab only while a watched repository has a runner', async () => {
    const mock = show(snapshot(false))
    await screen.findByText('No open pull requests.')
    expect(screen.queryByRole('tab', { name: 'Runners' })).toBeNull()
    expect(mock.calls.some((c) => c.action === runners.name)).toBe(false)
    cleanup()

    show(snapshot(true))
    await screen.findByRole('tab', { name: 'Runners' })
  })

  it('lists each runner by repository, a busy one’s job under it, and offline muted, never red', async () => {
    const mock = show(snapshot(true))
    fireEvent.click(await screen.findByRole('tab', { name: 'Runners' }))
    await screen.findByText('example-runner-1')
    expect(mock.calls.filter((c) => c.action === runners.name)).toHaveLength(1)

    // Grouped by repository, each under its short name.
    const alpha = screen.getByRole('region', { name: ALPHA })
    expect(within(alpha).getByText('alpha')).toBeTruthy()
    screen.getByRole('region', { name: GAMMA })

    const busy = row('example-runner-1')
    expect(busy.querySelector('[data-job]')?.textContent).toBe(
      'Running unit tests of Example CI for #12 · 4m',
    )
    expect(busy.querySelector<HTMLElement>('[data-state-word]')?.style.color).toBe(
      'var(--wb-tone-info)',
    )
    const idle = row('example-runner-2')
    expect(idle.querySelector('[data-job]')).toBeNull()
    expect(idle.textContent).toContain('Idle')
    const offline = row('example-runner-3')
    expect(offline.querySelector<HTMLElement>('[data-state-word]')?.textContent).toBe('Offline')
    expect(offline.querySelector<HTMLElement>('[data-state-word]')?.style.color).toBe(
      'var(--wb-text-muted)',
    )
    const view = document.querySelector<HTMLElement>('[data-gh-runners]')
    expect(view?.innerHTML).not.toMatch(/--wb-tone-(bad|warn)/)

    // How runners work: folded until asked.
    const fold = screen.getByRole('button', { name: 'How runners work' })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(fold)
    expect(view?.textContent).toContain('a missing one is parked, not broken')
  })
})
