// @vitest-environment jsdom
// The GitHub body's Board view (#1246), on MockCore with two invented boards.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MockActionError } from '@silas/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import { refreshBoards } from '../contract.ts'
import {
  ago,
  ALPHA,
  ALPHA_BOARD,
  BETA,
  BETA_BOARD,
  boardCore,
  pane,
  pickedCard,
  pickedIssue,
  row,
  show,
  useBoardTest,
} from './board-fixtures.tsx'

useBoardTest()

const key = (k: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(window, { key: k, ...init })

describe('the Board view', () => {
  it('sits beside Pulls, keeps the view shown last, and follows the rail key from another window', async () => {
    show(boardCore(), null)
    const pulls = await screen.findByRole('tab', { name: 'Pulls' })
    expect(pulls.getAttribute('aria-selected')).toBe('true')
    // Alpha waits on the owner, so the Board tab carries the amber mark.
    const boardTab = await screen.findByRole('tab', { name: 'Board, waits on you' })
    fireEvent.click(boardTab)
    expect(localStorage.getItem('silas.github.view')).toBe('board')
    await screen.findByRole('navigation', { name: 'Milestones' })
    fireEvent.click(pulls)
    expect(screen.queryByRole('navigation', { name: 'Milestones' })).toBeNull()
    // The console's rail key writes "board" from its own window, then opens the body.
    act(() => {
      localStorage.setItem('silas.github.view', 'board')
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'silas.github.view', newValue: 'board' }),
      )
    })
    await screen.findByRole('navigation', { name: 'Milestones' })
  })

  it('has a tab per repo with its key and the amber mark, and 1–9 switch repos', async () => {
    show(boardCore())
    const alpha = await screen.findByRole('tab', { name: `${ALPHA}, waits on you` })
    expect(alpha.textContent).toBe('1alpha')
    expect(alpha.querySelector('[data-tab-mark]')).not.toBeNull()
    const beta = screen.getByRole('tab', { name: BETA })
    expect(beta.textContent).toBe('2beta')
    expect(beta.querySelector('[data-tab-mark]')).toBeNull()
    key('2')
    await waitFor(() => {
      expect(beta.getAttribute('aria-selected')).toBe('true')
    })
    expect(row(201).textContent).toContain('Beta start')
    expect(localStorage.getItem('silas.github.repo')).toBe(BETA)
    // A key with no repo does nothing.
    key('7')
    expect(beta.getAttribute('aria-selected')).toBe('true')
  })

  it('opens on the repo looked at last', async () => {
    localStorage.setItem('silas.github.repo', BETA)
    show(boardCore())
    const beta = await screen.findByRole('tab', { name: BETA })
    expect(beta.getAttribute('aria-selected')).toBe('true')
  })

  it('lists the lanes in order with their counts, Later and Done folded, and No lane last', async () => {
    show(boardCore())
    const rail = await screen.findByRole('navigation', { name: 'Milestones' })
    const lanes = [...rail.querySelectorAll('section[data-lane]')].map((s) =>
      s.getAttribute('aria-label'),
    )
    expect(lanes).toEqual(['Everyday', 'Advanced', 'Later', 'Done', 'No lane'])
    const everyday = within(rail).getByRole('region', { name: 'Everyday' })
    // The findings card isn't a milestone: three milestones, then Findings with its open count.
    const head = within(everyday).getByRole('button', { expanded: true })
    expect(head.textContent).toBe('Everyday3▾')
    expect(row(900).textContent).toBe('Findings4')
    expect(row(900).getAttribute('aria-label')).toBe('Findings, 4 open')
    expect(row(101).textContent).toBe('O12Gizmo console70/75')
    expect(row(101).getAttribute('title')).toBe('Gizmo console')
    // Later and Done start folded; a click opens one.
    const later = within(rail).getByRole('region', { name: 'Later' })
    const laterHead = within(later).getByRole('button')
    expect(laterHead.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[data-card="120"]')).toBeNull()
    fireEvent.click(laterHead)
    expect(row(120).textContent).toContain('Someday widget')
    expect(document.querySelector('[data-card="130"]')).toBeNull()
    expect(row(140).textContent).toBe('Loose card1/2')
  })

  it('picks with ↑ ↓, j k, Home and End, and the pane follows at once', async () => {
    show(boardCore())
    await screen.findByRole('navigation', { name: 'Milestones' })
    // The first milestone in sight is picked.
    expect(pickedCard()).toBe('101')
    expect(within(pane()).getByRole('heading').textContent).toBe('O12Gizmo console')
    key('ArrowDown')
    expect(pickedCard()).toBe('102')
    expect(within(pane()).getByRole('heading').textContent).toContain('A prompt on the zorb')
    key('j')
    expect(pickedCard()).toBe('103')
    key('k')
    expect(pickedCard()).toBe('102')
    key('ArrowUp')
    key('ArrowUp')
    expect(pickedCard()).toBe('900')
    expect(within(pane()).getByRole('heading').textContent).toBe('Findings')
    key('End')
    // Folded lanes are skipped: the last row in sight is the card with no lane.
    expect(pickedCard()).toBe('140')
    key('Home')
    expect(pickedCard()).toBe('900')
    // A click picks too.
    fireEvent.click(row(110))
    expect(pickedCard()).toBe('110')
    expect(within(pane()).getByRole('heading').textContent).toContain('Wibble talk')
  })

  it('shows the milestone: its name, a neutral bar, its place, GitHub ↗ and its issues', async () => {
    show(boardCore())
    const p = await screen.findByRole('region', { name: 'Picked milestone' })
    expect(within(p).getByRole('link', { name: 'GitHub ↗' }).getAttribute('href')).toBe(
      `https://github.com/${ALPHA}/milestone/12`,
    )
    const meter = within(p).getByRole('meter', { name: '70 of 75 issues closed' })
    expect(meter.getAttribute('aria-valuenow')).toBe('93')
    // Neutral, whatever the share: never levelTone's colours.
    const fill = meter.firstElementChild as HTMLElement
    expect(fill.style.background).toContain('--wb-tone-neutral')
    expect(p.querySelector('[data-place]')?.textContent).toBe('Everyday 1 of 3')
    expect(p.textContent).toContain('70/75 · 5 open')
    const open = await within(p).findByRole('list', { name: 'Open issues' })
    const rows = within(open).getAllByRole('listitem')
    expect(rows.map((r) => r.getAttribute('data-issue'))).toEqual(['1172', '1166', '1140'])
    expect(rows[0]?.textContent).toBe('#1172Tiles redraw on a display change2d')
    expect(rows[1]?.textContent).toContain('5h')
    // The closed ones are folded under their count.
    const fold = within(p).getByRole('button', { name: /Closed 70/ })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(within(p).queryByRole('list', { name: 'Closed issues' })).toBeNull()
    fireEvent.click(fold)
    const closed = within(p).getByRole('list', { name: 'Closed issues' })
    expect(within(closed).getByRole('link').getAttribute('href')).toBe(
      `https://github.com/${ALPHA}/issues/1100`,
    )
    // A new milestone at 2 of 40 is not red: beta's bar is neutral too.
    key('2')
    await waitFor(() => {
      expect(pickedCard()).toBe('201')
    })
    const beta = within(pane()).getByRole('meter')
    expect((beta.firstElementChild as HTMLElement).style.background).toContain('--wb-tone-neutral')
  })

  it('reads each card’s issues by its number, the findings card’s too', async () => {
    const mock = boardCore()
    show(mock)
    await within(await screen.findByRole('region', { name: 'Picked milestone' })).findByRole(
      'list',
      { name: 'Open issues' },
    )
    fireEvent.click(row(900))
    const list = await within(pane()).findByRole('list', { name: 'Open issues' })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.getAttribute('data-issue')),
    ).toEqual(['1201', '1202'])
    const reads = mock.calls.filter((c) => c.action === 'github.board').map((c) => c.input)
    expect(reads).toContainEqual({ repo: ALPHA, card: 101, done: false })
    expect(reads).toContainEqual({ repo: ALPHA, card: 900, done: false })
    expect(reads.every((r) => typeof r === 'object' && r !== null && !('milestone' in r))).toBe(
      true,
    )
  })

  it('goes to the issues with → and back with ←, and o opens the pick on GitHub', async () => {
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    show(boardCore())
    await within(await screen.findByRole('region', { name: 'Picked milestone' })).findByRole(
      'list',
      { name: 'Open issues' },
    )
    key('o')
    expect(opened).toHaveBeenLastCalledWith(
      `https://github.com/${ALPHA}/milestone/12`,
      '_blank',
      'noopener',
    )
    key('ArrowRight')
    expect(pickedIssue()).toBe('1172')
    key('ArrowDown')
    expect(pickedIssue()).toBe('1166')
    // The rail's pick stays while the keys are on the issues.
    expect(pickedCard()).toBe('101')
    key('End')
    expect(pickedIssue()).toBe('1140')
    key('o')
    expect(opened).toHaveBeenLastCalledWith(
      `https://github.com/${ALPHA}/issues/1140`,
      '_blank',
      'noopener',
    )
    key('ArrowLeft')
    key('ArrowDown')
    expect(pickedCard()).toBe('102')
    // The findings card opens its own issue.
    key('Home')
    key('o')
    expect(opened).toHaveBeenLastCalledWith(
      `https://github.com/${ALPHA}/issues/900`,
      '_blank',
      'noopener',
    )
  })

  it('keeps its keys out of a field, and leaves Escape to the frame', async () => {
    show(boardCore(), 'board', <input aria-label="Elsewhere" />)
    await screen.findByRole('navigation', { name: 'Milestones' })
    const field = screen.getByRole('textbox', { name: 'Elsewhere' })
    fireEvent.keyDown(field, { key: 'j' })
    fireEvent.keyDown(field, { key: '2' })
    expect(pickedCard()).toBe('101')
    expect(
      screen.getByRole('tab', { name: `${ALPHA}, waits on you` }).getAttribute('aria-selected'),
    ).toBe('true')
    // Escape is not taken: the frame closes the body on it.
    expect(key('Escape')).toBe(true)
  })

  it('marks what waits on the owner in amber and a milestone past its due day in red, and nothing green or gold', async () => {
    show(boardCore())
    await screen.findByRole('navigation', { name: 'Milestones' })
    expect(row(102).getAttribute('aria-label')).toBe(
      'O13 A prompt on the zorb, 18 of 19 closed, waits on you',
    )
    expect(row(102).innerHTML).toContain('--wb-tone-warn')
    expect(row(101).innerHTML).not.toContain('--wb-tone-warn')
    expect(row(103).getAttribute('aria-label')).toContain('past due')
    expect(row(103).querySelector('[data-late]')).not.toBeNull()
    expect(row(103).innerHTML).toContain('--wb-tone-bad')
    expect(row(101).innerHTML).not.toContain('--wb-tone-bad')
    fireEvent.click(row(103))
    expect(pane().querySelector('[data-late]')?.textContent).toMatch(/^Past due /)
    expect(await within(pane()).findByText('No open issues.')).toBeTruthy()
    fireEvent.click(row(101))
    const issues = await within(pane()).findByRole('list', { name: 'Open issues' })
    expect(within(issues).getByRole('button', { name: /waits on you/ }).innerHTML).toContain(
      '--wb-tone-warn',
    )
    const board = document.querySelector('[data-gh-board]')
    expect(board?.innerHTML).not.toContain('--wb-tone-good')
    expect(board?.innerHTML).not.toContain('--wb-control-primary')
  })
})

describe('the Board view’s states', () => {
  it('says there are no boards, and a board with no milestone cards', async () => {
    show(boardCore({ boards: [] }))
    expect(await screen.findByText('No boards yet.')).toBeTruthy()
    expect(screen.queryByRole('tablist', { name: 'Repos' })).toBeNull()
  })

  it('says when a board has no milestone cards yet', async () => {
    show(boardCore({ boards: [{ ...ALPHA_BOARD, cards: [] }] }))
    expect(await screen.findByText('This board has no milestone cards yet')).toBeTruthy()
  })

  it('reads quietly until the first read, and says what the token lacks in amber', async () => {
    show(boardCore({ access: 'unknown', boards: [] }))
    const quiet = await screen.findByText('Reading the boards…')
    expect(quiet.getAttribute('role')).toBeNull()
    cleanup()
    show(boardCore({ access: 'needs-classic', boards: [] }))
    const classic = await screen.findByText('Boards need a classic token')
    expect(classic.style.color).toBe('var(--wb-tone-warn)')
    cleanup()
    show(boardCore({ access: 'needs-project', boards: [] }))
    const scope = await screen.findByText("The token can't read boards: it needs the project scope")
    expect(scope.style.color).toBe('var(--wb-tone-warn)')
  })

  it('shows a failed read as one red line with Look again, which reads the boards again', async () => {
    const mock = boardCore({ error: 'GitHub answered 502.', checkedAt: ago(1) }).handle(
      refreshBoards,
      () => {
        throw new MockActionError('github_failed', 'GitHub is not answering.', 502)
      },
    )
    show(mock)
    const line = await screen.findByRole('alert')
    expect(line.textContent).toBe('GitHub answered 502.')
    expect(line.style.color).toBe('var(--wb-tone-bad)')
    // The boards it holds still show under the line.
    expect(row(101)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Look again' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('GitHub is not answering.')
    })
    expect(mock.calls.filter((c) => c.action === refreshBoards.name)).toHaveLength(1)
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('shows one board’s failed read in its tab', async () => {
    show(
      boardCore({
        boards: [{ ...ALPHA_BOARD, error: 'The board could not be read.' }, BETA_BOARD],
      }),
    )
    const line = await screen.findByRole('alert')
    expect(line.textContent).toBe('The board could not be read.')
    expect(screen.getByRole('button', { name: 'Look again' })).toBeTruthy()
  })

  it('says the boards are stale when the last read is old', async () => {
    show(boardCore({ checkedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() }))
    await screen.findByRole('navigation', { name: 'Milestones' })
    expect(document.querySelector('header')?.textContent).toContain('Stale')
  })
})
