// @vitest-environment jsdom
// GitHub's body (#948), on MockCore with invented repositories and pull requests.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSettings, Snapshot, status, type Pull, type Repo } from '../contract.ts'
import Widget from '../ui/index.tsx'

const NOW = new Date('2026-11-20T16:09:00.000Z')
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

const EMPTY: Snapshot = Snapshot.parse({
  account: 'example-account',
  repos: [],
  totals: { open: 0, failing: 0, merged: 0, runnersOnline: 0, runnersTotal: 0, runnersBusy: 0 },
  checkedAt: NOW.toISOString(),
  error: null,
  callsLeft: 4210,
  settings: { repos: [] },
})

const pull = (repo: string, number: number, over: Partial<Pull> = {}): Pull => ({
  number,
  title: `Change number ${String(number)}`,
  url: `https://github.com/example-account/${repo}/pull/${String(number)}`,
  branch: `feat/change-${String(number)}`,
  draft: false,
  author: 'example-bot',
  summary: 'Plinks the zorb.',
  checks: 'passing',
  openedAt: ago(2),
  updatedAt: ago(1),
  mergedAt: null,
  ...over,
})

const repo = (name: string, over: Partial<Repo> = {}): Repo => ({
  name: `example-account/${name}`,
  url: `https://github.com/example-account/${name}`,
  runners: null,
  open: [],
  merged: [],
  ...over,
})

const FULL: Snapshot = {
  ...EMPTY,
  repos: [
    repo('alpha', {
      runners: { total: 6, online: 6, busy: 2 },
      open: [
        pull('alpha', 12, { checks: 'failing' }),
        pull('alpha', 11, { title: 'Tidy the gadget' }),
      ],
      merged: [pull('alpha', 9, { title: 'Merged gadget', mergedAt: ago(3) })],
    }),
    repo('beta', {
      open: [pull('beta', 7, { draft: true, checks: 'running', openedAt: ago(72) })],
    }),
    repo('gamma', { runners: { total: 2, online: 0, busy: 0 } }),
  ],
  totals: { open: 3, failing: 1, merged: 1, runnersOnline: 6, runnersTotal: 8, runnersBusy: 2 },
}

function show(snapshot: Snapshot | (() => Snapshot), queryClient?: QueryClient) {
  const mock = new MockCore().handle(
    status,
    typeof snapshot === 'function' ? snapshot : () => snapshot,
  )
  client = mock.client({ plugin: 'github' })
  render(
    <CoreProvider client={client} {...(queryClient === undefined ? {} : { queryClient })}>
      <Widget />
    </CoreProvider>,
  )
  return mock
}

/** A pull request's row in a repository's section. */
function rowOf(scope: HTMLElement, number: number): HTMLElement {
  const row = scope.querySelector<HTMLElement>(`[data-pull="${String(number)}"]`)
  if (row === null) throw new Error(`No row for #${String(number)}`)
  return row
}

describe('the GitHub body', () => {
  it('lists each repository’s pull requests under its name, with their links and checks', async () => {
    show(FULL)
    const alpha = await screen.findByRole('region', { name: 'example-account/alpha' })
    expect(within(alpha).getByRole('link', { name: 'alpha' }).getAttribute('href')).toBe(
      'https://github.com/example-account/alpha',
    )
    const link = within(alpha).getByRole('link', { name: 'Change number 12' })
    expect(link.getAttribute('href')).toBe('https://github.com/example-account/alpha/pull/12')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(alpha.textContent).toContain('2 open · 1 merged today · 1 failing')

    // The failing one carries the red mark; the passing one has no red at all.
    const failing = rowOf(alpha, 12)
    expect(within(failing).getByRole('img', { name: 'Checks failing' }).style.color).toBe(
      'var(--wb-tone-bad)',
    )
    const passing = rowOf(alpha, 11)
    within(passing).getByRole('img', { name: 'Checks passing' })
    expect(passing.innerHTML).not.toContain('--wb-tone-bad')
    expect(passing.textContent).toContain('feat/change-11 · Plinks the zorb.')

    const beta = screen.getByRole('region', { name: 'example-account/beta' })
    expect(within(beta).getByRole('link', { name: 'Change number 7' }).getAttribute('href')).toBe(
      'https://github.com/example-account/beta/pull/7',
    )
    expect(beta.textContent).toContain('Draft')
    expect(beta.textContent).toContain('3d')
    within(beta).getByRole('img', { name: 'Checks running' })

    // The runners have their own view (runners-view.test.tsx): Pulls neither counts them nor reads red
    // for gamma's, none of which is online.
    expect(screen.queryByRole('region', { name: 'Runners' })).toBeNull()
    expect(screen.getByText('No pull requests: gamma')).toBeTruthy()
    // The header: when GitHub last answered, in the owner's clock, and the calls left.
    expect(document.querySelector('header')?.textContent).toMatch(/Updated .+ · 4.?210 calls left/)
  })

  it('keeps the merged ones folded until asked', async () => {
    show(FULL)
    const fold = await screen.findByRole('button', { name: 'Merged today (1)' })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('link', { name: 'Merged gadget' })).toBeNull()
    fireEvent.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('link', { name: 'Merged gadget' }).getAttribute('href')).toBe(
      'https://github.com/example-account/alpha/pull/9',
    )
  })

  it('says when there is nothing open, when the look failed and when it needs setup', async () => {
    show(EMPTY)
    await screen.findByText('No open pull requests.')
    cleanup()

    show({ ...EMPTY, error: 'GitHub refused the token.' })
    const failed = await screen.findByRole('alert')
    expect(failed.textContent).toBe('GitHub refused the token.')
    expect(failed.style.color).toBe('var(--wb-tone-bad)')
    cleanup()

    const step = 'Store a token with `cli secrets set github.token`.'
    show(
      () => {
        throw new MockActionError('not_set_up', step, 503)
      },
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    )
    // One set-up state (#1496): the steps, no line of core's words over them, and no data
    // controls (the views, ↻, the badge) while no token is stored.
    await screen.findByRole('region', { name: 'Set-up' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(step)).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Look again now' })).toBeNull()
    expect(screen.queryByText(/no data yet/i)).toBeNull()
    expect(screen.getByText('Not connected')).toBeTruthy()
  })

  it('saves the repositories to watch and shows a refusal in one line', async () => {
    const mock = show(FULL).handle(setSettings, () => {
      throw new MockActionError('no_access', 'No access to example-account/delta.')
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Repositories' }))
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'not a repo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert').textContent).toBe('Not a repository: not a repo')
    expect(mock.calls.some((c) => c.action === setSettings.name)).toBe(false)

    fireEvent.change(box, { target: { value: 'https://github.com/example-account/delta\n' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('No access to example-account/delta.')
    })
    expect(mock.calls.find((c) => c.action === setSettings.name)?.input).toEqual({
      repos: ['example-account/delta'],
    })
  })
})
