// @vitest-environment jsdom
// The GitHub body's Board view (#1246, #1305), on MockCore with two invented boards: a column per
// lane, a card per milestone, and a card's issues in a panel over the board's right side.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MockActionError } from '@silas/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import { refreshBoards, type BoardIssue } from '../contract.ts'
import {
  ago,
  ALPHA,
  ALPHA_BOARD,
  BETA,
  BETA_BOARD,
  boardCore,
  ISSUES_12,
  lane,
  lanes,
  openPanel,
  pane,
  pickedCard,
  pickedIssue,
  row,
  show,
  useBoardTest,
} from './board-fixtures.tsx'
import { dueWords, pastDue } from '../ui/board.tsx'

useBoardTest()

const key = (k: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(window, { key: k, ...init })

const panelShut = () => screen.queryByRole('region', { name: 'Picked milestone' }) === null

describe('the Board view', () => {
  it("sits beside Pulls, keeps the view shown last, and follows another window's change", async () => {
    show(boardCore(), null)
    const pulls = await screen.findByRole('tab', { name: 'Pulls' })
    expect(pulls.getAttribute('aria-selected')).toBe('true')
    // Alpha waits on the owner, so the Board tab carries the amber mark.
    const boardTab = await screen.findByRole('tab', { name: 'Board, waits on you' })
    fireEvent.click(boardTab)
    expect(localStorage.getItem('silas.github.view')).toBe('board')
    await lanes()
    fireEvent.click(pulls)
    expect(screen.queryByRole('group', { name: 'Lanes' })).toBeNull()
    // Another window's body (kept open beside the console) writes "board" from its own window.
    act(() => {
      localStorage.setItem('silas.github.view', 'board')
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'silas.github.view', newValue: 'board' }),
      )
    })
    await lanes()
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

  it('shows a column per lane in the board’s order and a card per milestone, Later and Done thin, No lane last', async () => {
    show(boardCore())
    const board = await lanes()
    const columns = [...board.querySelectorAll('section[data-lane]')]
    expect(columns.map((s) => s.getAttribute('aria-label'))).toEqual([
      'Everyday',
      'Advanced',
      'Later',
      'Done',
      'No lane',
    ])
    // Each column's heading: its name and its milestones' count (the findings card isn't one).
    const everyday = within(board).getByRole('region', { name: 'Everyday' })
    const head = within(everyday).getAllByRole('button')[0]
    expect(head?.getAttribute('aria-expanded')).toBe('true')
    expect(head?.textContent).toBe('Everyday3')
    // The cards in build order, the findings card first.
    expect(lane('Everyday')).toEqual([900, 101, 102, 103])
    expect(lane('Advanced')).toEqual([110, 111])
    expect(row(900).getAttribute('aria-label')).toBe('Findings, 4 open')
    expect(row(900).textContent).toBe('Findings4 open, no milestone')
    // A card: its code, its name (whole on hover), and its bar with closed of all.
    expect(row(101).textContent).toBe('O12Gizmo console70/75')
    expect(row(101).getAttribute('title')).toBe('Gizmo console')
    const bar = within(row(101)).getByRole('meter', { name: '70 of 75 closed' })
    expect(bar.getAttribute('aria-valuenow')).toBe('93')
    // Later and Done are thin columns, their cards out of sight; a press opens one.
    const later = within(board).getByRole('region', { name: 'Later' })
    expect(later.hasAttribute('data-folded')).toBe(true)
    const laterHead = within(later).getByRole('button')
    expect(laterHead.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[data-card="120"]')).toBeNull()
    fireEvent.click(laterHead)
    expect(lane('Later')).toEqual([120])
    expect(document.querySelector('[data-card="130"]')).toBeNull()
    expect(lane('No lane')).toEqual([140])
    expect(row(140).textContent).toBe('Loose card1/2')
    // Opened, a lane folds again on a press on its heading.
    const [opened] = within(later).getAllByRole('button')
    if (opened === undefined) throw new Error('No heading for Later')
    fireEvent.click(opened)
    expect(document.querySelector('[data-card="120"]')).toBeNull()
  })

  it('picks with ↑ ↓ (j k) in a column, ← → across columns, Home and End, and the panel follows once open', async () => {
    show(boardCore())
    await lanes()
    // The first milestone in sight is picked, and no panel is open.
    expect(pickedCard()).toBe('101')
    expect(panelShut()).toBe(true)
    key('ArrowDown')
    expect(pickedCard()).toBe('102')
    key('j')
    expect(pickedCard()).toBe('103')
    // A column's end stays its end.
    key('ArrowDown')
    expect(pickedCard()).toBe('103')
    key('k')
    expect(pickedCard()).toBe('102')
    key('ArrowUp')
    key('ArrowUp')
    expect(pickedCard()).toBe('900')
    key('End')
    expect(pickedCard()).toBe('103')
    key('Home')
    expect(pickedCard()).toBe('900')
    // → takes the next column in sight at the same row, or its last card.
    key('End')
    key('ArrowRight')
    expect(pickedCard()).toBe('111')
    // Later and Done are folded: the next in sight is No lane; past it, nothing.
    key('ArrowRight')
    expect(pickedCard()).toBe('140')
    key('ArrowRight')
    expect(pickedCard()).toBe('140')
    key('ArrowLeft')
    expect(pickedCard()).toBe('110')
    expect(panelShut()).toBe(true)
    // A press picks and opens the panel; the keys then carry it along.
    fireEvent.click(row(102))
    expect(pickedCard()).toBe('102')
    expect(within(pane()).getByRole('heading').textContent).toContain('A prompt on the zorb')
    key('ArrowRight')
    expect(pickedCard()).toBe('111')
    expect(within(pane()).getByRole('heading').textContent).toBe('Quux portal')
  })

  it('folds an issue closed as not planned apart, under Dropped, after the closed ones (#1317)', async () => {
    const dropped: BoardIssue = {
      number: 1098,
      title: 'A made-up dropped thing',
      open: false,
      openedAt: ago(96),
      waitsOnOwner: false,
      dropped: true,
    }
    show(boardCore({}, [], { 101: [...ISSUES_12, dropped] }))
    await lanes()
    const p = await openPanel(101)
    fireEvent.click(within(p).getByRole('button', { name: /Closed 70/ }))
    const closed = within(p).getByRole('list', { name: 'Closed issues' })
    expect(closed.querySelector('[data-closed-issue="1098"]')).toBeNull()
    const fold = within(p).getByRole('button', { name: /Dropped 1/ })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(fold)
    const list = within(p).getByRole('list', { name: 'Dropped issues' })
    expect(list.querySelector('[data-closed-issue="1098"]')).not.toBeNull()
  })

  it('opens a card’s panel over the board’s right side: its code, name, place, a bar in its state, GitHub ↗ and its issues', async () => {
    show(boardCore())
    await lanes()
    const p = await openPanel(101)
    // It shares the board's cell, at its right side, about 420 px wide, and as tall as the cell.
    expect(p.style.gridArea).toBe('1 / 1')
    expect(p.style.justifySelf).toBe('end')
    expect(p.style.alignSelf).toBe('stretch')
    expect(p.style.width).toContain('420px')
    expect(p.style.background).toBe('var(--wb-menu-bg)')
    expect(p.querySelector('[data-code-chip]')?.textContent).toBe('O12')
    expect(within(p).getByRole('heading').textContent).toBe('Gizmo console')
    expect(within(p).getByRole('link', { name: 'GitHub ↗' }).getAttribute('href')).toBe(
      `https://github.com/${ALPHA}/milestone/12`,
    )
    const meter = within(p).getByRole('meter', { name: '70 of 75 issues closed' })
    expect(meter.getAttribute('aria-valuenow')).toBe('93')
    // The card's state, as on its card: started is info, never levelTone's colours.
    const fill = meter.firstElementChild as HTMLElement
    expect(fill.style.background).toContain('--wb-tone-info')
    expect(p.querySelector('[data-place]')?.textContent).toBe('Everyday · 1 of 3')
    expect(p.textContent).toContain('70/75 · 5 open')
    const open = within(p).getByRole('list', { name: 'Open issues' })
    const rows = within(open).getAllByRole('listitem')
    expect(rows.map((r) => r.getAttribute('data-issue'))).toEqual(['1172', '1166', '1140'])
    expect(rows[0]?.textContent).toBe('#1172Tiles redraw on a display change↗2d')
    expect(rows[1]?.textContent).toContain('5h')
    // No tool row above the list: the tools come with a picked row.
    expect(within(p).queryByRole('group', { name: 'Move the issue' })).toBeNull()
    // The closed ones are folded under their count.
    const fold = within(p).getByRole('button', { name: /Closed 70/ })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(within(p).queryByRole('list', { name: 'Closed issues' })).toBeNull()
    fireEvent.click(fold)
    const closed = within(p).getByRole('list', { name: 'Closed issues' })
    expect(within(closed).getByRole('link').getAttribute('href')).toBe(
      `https://github.com/${ALPHA}/issues/1100`,
    )
    // Under the panel the other cards are dimmed; the picked one is not.
    expect(row(102).style.opacity).toBe('0.55')
    expect(row(101).style.opacity).toBe('1')
    // A new milestone at 2 of 40 is not red: beta's bar says started.
    key('2')
    await waitFor(() => {
      expect(pickedCard()).toBe('201')
    })
    fireEvent.click(row(201))
    const beta = within(pane()).getByRole('meter')
    expect((beta.firstElementChild as HTMLElement).style.background).toContain('--wb-tone-info')
  })

  it('reads a card past due only once its due day is over in the owner’s day', () => {
    // GitHub keeps "due Mar 20" as the start of that day in its own zone.
    const [first] = ALPHA_BOARD.cards
    if (first === undefined) throw new Error('no card')
    const card = { ...first, dueOn: '2026-03-20T07:00:00.000Z' }
    expect(pastDue(card, undefined, '2026-03-20')).toBe(false)
    expect(pastDue(card, undefined, '2026-03-21')).toBe(true)
    expect(dueWords(card.dueOn)).toBe(
      new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(
        new Date(2026, 2, 20, 12),
      ),
    )
  })

  it('colours a card’s bar and edge by its state: complete good, started info, untouched neutral, past due bad', async () => {
    // O21 is complete and past its due day too: complete wins.
    const cards = ALPHA_BOARD.cards.map((c) => (c.number === 111 ? { ...c, dueOn: ago(48) } : c))
    show(boardCore({ boards: [{ ...ALPHA_BOARD, cards }, BETA_BOARD] }))
    const board = await lanes()
    fireEvent.click(
      within(within(board).getByRole('region', { name: 'Later' })).getByRole('button'),
    )
    const states: [number, string][] = [
      [111, 'good'],
      [101, 'info'],
      [120, 'neutral'],
      [103, 'bad'],
    ]
    for (const [n, tone] of states) {
      const bar = within(row(n)).getByRole('meter').firstElementChild as HTMLElement
      expect(bar.style.background, String(n)).toContain(`--wb-tone-${tone}`)
      expect(row(n).style.boxShadow, String(n)).toBe(`inset 3px 0 0 var(--wb-tone-${tone})`)
    }
    // The count takes the good tone once complete, and only then.
    expect(row(111).querySelector<HTMLElement>('[data-count]')?.style.color).toBe(
      'var(--wb-tone-good)',
    )
    expect(row(101).querySelector<HTMLElement>('[data-count]')?.style.color).toBe('')
    expect(row(111).querySelector('[data-late]')).toBeNull()
    // The panel's bar says the same as its card.
    fireEvent.click(row(103))
    const meter = within(pane()).getByRole('meter')
    expect((meter.firstElementChild as HTMLElement).style.background).toContain('--wb-tone-bad')
  })

  it('gives each lane its own colour on its heading’s square and its cards’ codes, Done the good tone', async () => {
    show(boardCore())
    const board = await lanes()
    const mark = (lane: string) =>
      within(board)
        .getByRole('region', { name: lane })
        .querySelector<HTMLElement>('[data-lane-mark]')?.style.background
    expect(mark('Everyday')).toBe('var(--wb-chart-series-1)')
    expect(mark('Advanced')).toBe('var(--wb-chart-series-2)')
    expect(mark('Later')).toBe('var(--wb-chart-series-3)')
    expect(mark('Done')).toBe('var(--wb-tone-good)')
    const code = (n: number) => row(n).querySelector<HTMLElement>('[data-code]')?.style.color
    expect(code(101)).toBe('var(--wb-chart-series-1)')
    expect(code(110)).toBe('var(--wb-chart-series-2)')
    fireEvent.click(within(within(board).getByRole('region', { name: 'Done' })).getByRole('button'))
    expect(code(130)).toBe('var(--wb-tone-good)')
    // The panel's code chip is in its lane's colour too.
    fireEvent.click(row(110))
    const chip = pane().querySelector('[data-code-chip]')
    expect(chip?.innerHTML).toContain('var(--wb-chart-series-2)')
  })

  it('shows each issue row’s state mark, a bug chip when it is one, and its age, warn past 30 days', async () => {
    show(boardCore())
    await lanes()
    const p = await openPanel(101)
    const item = (n: number) => {
      const li = p.querySelector<HTMLElement>(`[data-issue="${String(n)}"]`)
      if (li === null) throw new Error(`No row for ${String(n)}`)
      return li
    }
    const mark = (n: number) => item(n).querySelector<HTMLElement>('[data-mark]')
    // Open: an info ring; waiting on the owner: a warn dot.
    expect(mark(1172)?.getAttribute('data-mark')).toBe('open')
    expect(mark(1172)?.innerHTML).toContain('--wb-tone-info')
    expect(mark(1140)?.getAttribute('aria-label')).toBe('Waits on you')
    expect(mark(1140)?.innerHTML).toContain('--wb-tone-warn')
    // A bug carries its chip in the bad tone; the others none.
    expect(item(1166).querySelector('[data-bug]')?.textContent).toBe('bug')
    expect(item(1166).querySelector('[data-bug]')?.innerHTML).toContain('--wb-tone-bad')
    expect(item(1172).querySelector('[data-bug]')).toBeNull()
    // The age, warn once it is past 30 days.
    const ageOf = (n: number) => item(n).querySelector<HTMLElement>('[data-age]')
    expect(ageOf(1140)?.textContent).toBe('40d')
    expect(ageOf(1140)?.style.color).toBe('var(--wb-tone-warn)')
    expect(ageOf(1172)?.textContent).toBe('2d')
    expect(ageOf(1172)?.style.color).toBe('var(--wb-text-muted)')
    // A closed one: a good tick, its title muted.
    fireEvent.click(within(p).getByRole('button', { name: /Closed 70/ }))
    const closed = p.querySelector<HTMLElement>('[data-closed-issue="1100"]')
    expect(closed?.querySelector('[data-mark]')?.getAttribute('data-mark')).toBe('closed')
    expect(closed?.querySelector('[data-mark]')?.innerHTML).toContain('--wb-tone-good')
    expect(closed?.querySelector<HTMLElement>('a')?.style.color).toBe('var(--wb-text-muted)')
  })

  it('opens an issue’s page from its title without picking its row; a click elsewhere on the row picks it', async () => {
    // jsdom has no browser to open the page in: the test stops the link's own navigation.
    const stay = (e: Event) => {
      e.preventDefault()
    }
    document.addEventListener('click', stay)
    try {
      show(boardCore())
      await lanes()
      const p = await openPanel(101)
      const li = p.querySelector<HTMLElement>('[data-issue="1166"]')
      if (li === null) throw new Error('No row for 1166')
      const title = within(li).getByRole('link', { name: 'A rail value cut mid-word' })
      expect(title.getAttribute('href')).toBe(`https://github.com/${ALPHA}/issues/1166`)
      expect(title.getAttribute('target')).toBe('_blank')
      // ↗ shows while it is pointed at, and while it has the keyboard.
      const arrow = li.querySelector<HTMLElement>('[data-out]')
      expect(arrow?.style.visibility).toBe('hidden')
      fireEvent.mouseEnter(title)
      expect(arrow?.style.visibility).toBe('visible')
      fireEvent.mouseLeave(title)
      fireEvent.focus(title)
      expect(arrow?.style.visibility).toBe('visible')
      fireEvent.click(title)
      expect(pickedIssue()).toBeNull()
      // Dragging from the title moves nothing.
      expect(fireEvent.dragStart(title)).toBe(false)
      // Anywhere else on the row picks it, and its tools come under its title.
      const ageCell = li.querySelector<HTMLElement>('[data-age]')
      if (ageCell === null) throw new Error('No age')
      fireEvent.click(ageCell)
      expect(pickedIssue()).toBe('1166')
      expect(within(li).getByRole('group', { name: 'Move the issue' })).toBeTruthy()
    } finally {
      document.removeEventListener('click', stay)
    }
  })

  it('reads a card’s issues by its number once its panel opens, the findings card’s too', async () => {
    const mock = boardCore()
    show(mock)
    await lanes()
    const reads = () =>
      mock.calls.filter((c) => c.action === 'github.board').map((c) => c.input as object)
    // Nothing is read from GitHub for a card while no panel is open.
    key('ArrowDown')
    await new Promise((r) => setTimeout(r, 20))
    expect(reads().filter((r) => 'card' in r)).toEqual([])
    await openPanel(101)
    // A press on another card shows its issues in the same panel.
    fireEvent.click(row(900))
    const list = await within(pane()).findByRole('list', { name: 'Open issues' })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.getAttribute('data-issue')),
    ).toEqual(['1201', '1202'])
    expect(reads()).toContainEqual({ repo: ALPHA, card: 101, done: false })
    expect(reads()).toContainEqual({ repo: ALPHA, card: 900, done: false })
    expect(reads().every((r) => !('milestone' in r))).toBe(true)
  })

  it('opens the panel with Enter and its keys on the issues, goes back with ←, and o opens the pick on GitHub', async () => {
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    show(boardCore())
    await lanes()
    key('o')
    expect(opened).toHaveBeenLastCalledWith(
      `https://github.com/${ALPHA}/milestone/12`,
      '_blank',
      'noopener',
    )
    key('Enter')
    await within(pane()).findByRole('list', { name: 'Open issues' })
    expect(pickedIssue()).toBe('1172')
    key('ArrowDown')
    expect(pickedIssue()).toBe('1166')
    // The board's pick stays while the keys are on the issues.
    expect(pickedCard()).toBe('101')
    key('End')
    expect(pickedIssue()).toBe('1140')
    key('o')
    expect(opened).toHaveBeenLastCalledWith(
      `https://github.com/${ALPHA}/issues/1140`,
      '_blank',
      'noopener',
    )
    // ← gives the keys back to the board; the panel stays and follows the pick.
    key('ArrowLeft')
    key('ArrowDown')
    expect(pickedCard()).toBe('102')
    expect(within(pane()).getByRole('heading').textContent).toContain('A prompt on the zorb')
    // The findings card opens its own issue.
    key('Home')
    key('o')
    expect(opened).toHaveBeenLastCalledWith(
      `https://github.com/${ALPHA}/issues/900`,
      '_blank',
      'noopener',
    )
  })

  it('shuts the panel on Escape, its close control, a click on the board, or a second press on its card', async () => {
    show(boardCore())
    await lanes()
    await openPanel(101)
    // Escape is the panel's while it is open: the frame never hears it.
    expect(key('Escape')).toBe(false)
    expect(panelShut()).toBe(true)
    expect(pickedCard()).toBe('101')
    await openPanel(101)
    fireEvent.click(within(pane()).getByRole('button', { name: 'Close the panel' }))
    expect(panelShut()).toBe(true)
    await openPanel(101)
    fireEvent.click(screen.getByRole('group', { name: 'Lanes' }))
    expect(panelShut()).toBe(true)
    await openPanel(101)
    fireEvent.click(row(101))
    expect(panelShut()).toBe(true)
  })

  it('keeps its keys out of a field, and leaves Escape to the frame while the panel is shut', async () => {
    show(boardCore(), 'board', <input aria-label="Elsewhere" />)
    await lanes()
    const field = screen.getByRole('textbox', { name: 'Elsewhere' })
    fireEvent.keyDown(field, { key: 'j' })
    fireEvent.keyDown(field, { key: '2' })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(pickedCard()).toBe('101')
    expect(panelShut()).toBe(true)
    expect(
      screen.getByRole('tab', { name: `${ALPHA}, waits on you` }).getAttribute('aria-selected'),
    ).toBe('true')
    // Escape is not taken: the frame closes the body on it.
    expect(key('Escape')).toBe(true)
  })

  it('marks what waits on the owner in amber and a milestone past its due day in red, green only when complete, and no primary glass', async () => {
    show(boardCore())
    await lanes()
    expect(row(102).getAttribute('aria-label')).toBe(
      'O13 A prompt on the zorb, 18 of 19 closed, waits on you',
    )
    expect(row(102).innerHTML).toContain('--wb-tone-warn')
    expect(row(101).innerHTML).not.toContain('--wb-tone-warn')
    expect(row(103).getAttribute('aria-label')).toContain('past due')
    expect(row(103).querySelector('[data-late]')?.textContent).toMatch(/^Due /)
    expect(row(103).innerHTML).toContain('--wb-tone-bad')
    expect(row(101).innerHTML).not.toContain('--wb-tone-bad')
    fireEvent.click(row(103))
    expect(pane().querySelector('[data-late]')?.textContent).toMatch(/^Past due /)
    expect(await within(pane()).findByText('No open issues.')).toBeTruthy()
    fireEvent.click(row(101))
    const issues = await within(pane()).findByRole('list', { name: 'Open issues' })
    const waiting = within(issues)
      .getByRole('button', { name: /waits on you/ })
      .closest('li')
    expect(waiting?.querySelector('[data-mark]')?.innerHTML).toContain('--wb-tone-warn')
    // Green says complete: O21's 25 of 25, and nothing on a card still under way.
    expect(row(111).innerHTML).toContain('--wb-tone-good')
    for (const n of [101, 102, 103, 110]) expect(row(n).innerHTML).not.toContain('--wb-tone-good')
    const board = document.querySelector('[data-gh-board]')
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
    await lanes()
    expect(document.querySelector('header')?.textContent).toContain('Stale')
  })
})
