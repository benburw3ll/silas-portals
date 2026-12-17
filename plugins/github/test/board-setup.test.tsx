// @vitest-environment jsdom
// The token's set-up in the GitHub body (#1244): three steps with one button each, wherever no
// token is stored or the stored one can't read boards, on MockCore.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MockActionError, type MockCore } from '@silas/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import { boards, NEW_TOKEN_URL, refresh, refreshBoards, status, type Boards } from '../contract.ts'
import { STORE_LINE } from '../ui/setup.tsx'
import { BOARDS, boardCore, show, SNAPSHOT, unshow, useBoardTest } from './board-fixtures.tsx'

useBoardTest()

const STEP = 'Store a GitHub token: cli secrets set github.token'
const notSetUp = () => {
  throw new MockActionError('not_set_up', STEP, 503)
}

/** A core with no token stored: every read asks for one. */
const noToken = (): MockCore => boardCore().handle(status, notSetUp).handle(boards, notSetUp)

const steps = () => screen.getByRole('region', { name: 'Set-up' })
const stateOf = (n: number) =>
  steps()
    .querySelector(`[data-step="${String(n)}"]`)
    ?.getAttribute('data-state')

describe('the token’s set-up', () => {
  it('shows the three steps alone on either view while no token is stored (#1496)', async () => {
    show(noToken(), 'pulls')
    await screen.findByRole('region', { name: 'Set-up' })
    // No line of core's words over the steps, and no data controls: the views, ↻, the badge.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(STEP)).toBeNull()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Look again now' })).toBeNull()
    expect(screen.queryByText(/no data yet/i)).toBeNull()
    const titles = within(steps())
      .getAllByRole('listitem')
      .map((li) => li.querySelector('p')?.textContent)
    expect(titles).toEqual(['Make a classic token', 'Store it', 'Check again'])
    // One button a step, and Check again the one blue one.
    const buttons = within(steps()).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Open GitHub',
      'Copy the line',
      'Check again',
    ])
    expect(
      buttons.filter((b) => b.className.includes('primary')).map((b) => b.textContent),
    ).toEqual(['Check again'])
    // Kept on the Board view from before: the same steps, still with no views to switch.
    unshow()
    show(noToken(), 'board')
    expect(await screen.findByRole('region', { name: 'Set-up' })).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it('opens GitHub’s new-token page, then offers the line that stores it, with Copy', async () => {
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    show(noToken())
    await screen.findByRole('region', { name: 'Set-up' })
    expect([stateOf(1), stateOf(2), stateOf(3)]).toEqual(['now', 'later', 'later'])
    fireEvent.click(screen.getByRole('button', { name: 'Open GitHub' }))
    expect(opened).toHaveBeenCalledWith(NEW_TOKEN_URL, '_blank', 'noopener')
    expect(NEW_TOKEN_URL).toContain('scopes=project,repo')
    expect([stateOf(1), stateOf(2), stateOf(3)]).toEqual(['done', 'now', 'later'])
    // The line asks for the token without showing it, and passes it on stdin, never as an argument.
    const line = screen.getByLabelText('The line that stores the token')
    expect(line.textContent).toBe(STORE_LINE)
    expect(STORE_LINE).toContain("Read-Host 'Paste the token' -AsSecureString")
    expect(STORE_LINE).toMatch(
      /\| & "\$app\\node\.exe" "\$app\\core\\cli\.mjs" secrets set github\.token$/,
    )
    // Copy replaces the clipboard: the step says so, and to copy the token after it.
    expect(steps().textContent).toContain(
      'Copying the line takes the place of what you copied last',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Copy the line' }))
    expect(writeText).toHaveBeenCalledWith(STORE_LINE)
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
    expect([stateOf(1), stateOf(2), stateOf(3)]).toEqual(['done', 'done', 'now'])
  })

  it('checks again: asks GitHub, reads the boards, and the steps clear once the token has both scopes', async () => {
    let stored = false
    const mock = boardCore()
      .handle(status, () => {
        if (!stored) notSetUp()
        return SNAPSHOT
      })
      .handle(boards, () => {
        if (!stored) notSetUp()
        return BOARDS
      })
      .handle(refresh, () => {
        if (!stored) notSetUp()
        return SNAPSHOT
      })
      .handle(refreshBoards, () => BOARDS)
    show(mock)
    const check = await screen.findByRole('button', { name: 'Check again' })
    // Before the token is stored: an amber line saying so, and the boards not read.
    fireEvent.click(check)
    const waiting = await within(steps()).findByText(
      'No token is stored yet: run the line in step 2.',
    )
    expect(waiting.style.color).toBe('var(--wb-tone-warn)')
    expect(mock.calls.some((c) => c.action === refreshBoards.name)).toBe(false)
    stored = true
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Set-up' })).toBeNull()
    })
    expect(mock.calls.map((c) => c.action).filter((a) => a.startsWith('github.refresh'))).toEqual([
      refresh.name,
      refresh.name,
      refreshBoards.name,
    ])
    expect(await screen.findByRole('group', { name: 'Lanes' })).toBeTruthy()
  })

  it('says what the stored token lacks, in amber, above the same steps', async () => {
    const cases: [Boards['access'], string][] = [
      ['needs-classic', 'Boards need a classic token'],
      ['needs-project', "The token can't read boards: it needs the project scope"],
    ]
    for (const [access, words] of cases) {
      show(boardCore({ access, boards: [] }))
      const line = await screen.findByText(words)
      expect(line.style.color).toBe('var(--wb-tone-warn)')
      expect(within(steps()).getAllByRole('listitem')).toHaveLength(3)
      unshow()
    }
  })

  it('shows the first look’s refusal and the steps on the Board, not "Reading the boards…" for good (WG-12)', async () => {
    const refused = 'GitHub refused the token.'
    const mock = boardCore({ access: 'unknown', boards: [], checkedAt: null }).handle(
      status,
      () => ({ ...SNAPSHOT, account: null, checkedAt: null, error: refused }),
    )
    show(mock)
    expect((await screen.findByRole('alert')).textContent).toBe(refused)
    expect(within(steps()).getByRole('button', { name: 'Check again' })).toBeTruthy()
    expect(screen.queryByText('Reading the boards…')).toBeNull()
  })

  it('shows a failed check as one red line', async () => {
    const mock = boardCore({ access: 'needs-project', boards: [] }).handle(refresh, () => {
      throw new MockActionError('github_failed', 'GitHub refused the stored token.', 502)
    })
    show(mock)
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    const failed = await within(steps()).findByText('GitHub refused the stored token.')
    expect(failed.style.color).toBe('var(--wb-tone-bad)')
  })
})
