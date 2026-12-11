// @vitest-environment jsdom
// Deleting an issue or a milestone from the board (#1309), on MockCore with two invented boards:
// each behind an in-place "Are you sure?", where only a press of Yes sends, once; No, Escape, a
// press elsewhere and six seconds put the button back, and no key deletes.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MockActionError, type MockCore } from '@silas/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { boards, deleteIssue, deleteMilestone } from '../contract.ts'
import {
  ALPHA,
  boardCore,
  lane,
  lanes,
  openPanel,
  pane,
  pickedCard,
  row,
  show,
  useBoardTest,
} from './board-fixtures.tsx'

useBoardTest()

type IssueClosed = z.output<(typeof deleteIssue)['output']>
type MilestoneDropped = z.output<(typeof deleteMilestone)['output']>

const callsOf = (mock: MockCore, name: string) =>
  mock.calls.filter((c) => c.action === name).map((c) => c.input)
const settle = () => new Promise((r) => setTimeout(r, 20))
const panelShut = () => screen.queryByRole('region', { name: 'Picked milestone' }) === null
const issueItem = (n: number): HTMLElement => {
  const li = pane().querySelector<HTMLElement>(`[data-issue="${String(n)}"]`)
  if (li === null) throw new Error(`No row for ${String(n)}`)
  return li
}
const MANY =
  'Are you sure? This closes its 3 open issues and removes the milestone from GitHub for good.'

/** Card 101's panel, issue #1166 picked, and the Delete issue on its row. */
async function rowDelete(): Promise<HTMLElement> {
  await lanes()
  await openPanel(101)
  fireEvent.click(within(pane()).getByRole('button', { name: /^#1166 / }))
  return within(issueItem(1166)).getByRole('button', { name: 'Delete issue' })
}

describe('Delete issue', () => {
  it('sits only on the picked row, and its Yes calls github.deleteIssue once while the row leaves at once', async () => {
    const answer = Promise.withResolvers<IssueClosed>()
    const mock = boardCore().handle(deleteIssue, () => answer.promise)
    show(mock)
    await lanes()
    await openPanel(101)
    expect(within(pane()).queryByRole('button', { name: 'Delete issue' })).toBeNull()
    fireEvent.click(within(pane()).getByRole('button', { name: /^#1166 / }))
    expect(within(pane()).getAllByRole('button', { name: 'Delete issue' })).toHaveLength(1)
    const del = within(issueItem(1166)).getByRole('button', { name: 'Delete issue' })
    // Quiet until pointed at: muted, then the bad tone.
    expect(del.style.color).toBe('var(--wb-text-muted)')
    fireEvent.mouseEnter(del)
    expect(del.style.color).toBe('var(--wb-tone-bad)')
    fireEvent.click(del)
    const ask = within(pane()).getByRole('group', { name: 'Are you sure?' })
    // "No" is the button itself, in its own spot, with the keyboard on it; "Yes" sits inward.
    expect(del.textContent).toBe('No')
    expect(document.activeElement).toBe(del)
    expect([...ask.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Yes', 'No'])
    const yes = within(ask).getByRole('button', { name: 'Yes' })
    expect(yes.style.color).toBe('var(--wb-tone-bad)')
    fireEvent.click(yes)
    fireEvent.click(yes)
    expect(pane().querySelector('[data-issue="1166"]')).toBeNull()
    await waitFor(() => {
      expect(callsOf(mock, deleteIssue.name)).toEqual([{ repo: ALPHA, issue: 1166 }])
    })
    answer.resolve({ closed: 1, line: '#1166 is closed as not planned.' })
    await settle()
    expect(callsOf(mock, deleteIssue.name)).toHaveLength(1)
  })

  it('goes back to its button on No, Escape, a press elsewhere or six seconds, with nothing sent', async () => {
    const mock = boardCore()
    show(mock)
    const del = await rowDelete()
    fireEvent.click(del)
    fireEvent.click(del)
    expect(del.textContent).toBe('Delete issue')
    // Escape closes only the question: the panel stays.
    fireEvent.click(del)
    expect(fireEvent.keyDown(window, { key: 'Escape' })).toBe(false)
    expect(del.textContent).toBe('Delete issue')
    expect(panelShut()).toBe(false)
    fireEvent.click(del)
    fireEvent.mouseDown(document.body)
    expect(del.textContent).toBe('Delete issue')
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    fireEvent.click(del)
    act(() => {
      vi.advanceTimersByTime(5_900)
    })
    expect(del.textContent).toBe('No')
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(del.textContent).toBe('Delete issue')
    vi.useRealTimers()
    // With no question open, Escape is the panel's again.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(panelShut()).toBe(true)
    await settle()
    expect(callsOf(mock, deleteIssue.name)).toEqual([])
  })

  it('puts the row back with GitHub’s reason in the panel’s red line when it refuses', async () => {
    const mock = boardCore().handle(deleteIssue, () => {
      throw new MockActionError('github_failed', "GitHub didn't let the token close this.", 403)
    })
    show(mock)
    fireEvent.click(await rowDelete())
    fireEvent.click(within(pane()).getByRole('button', { name: 'Yes' }))
    const line = await within(pane()).findByRole('alert')
    expect(line.textContent).toBe("#1166 wasn't deleted: GitHub didn't let the token close this.")
    expect(line.style.color).toBe('var(--wb-tone-bad)')
    expect(issueItem(1166)).toBeTruthy()
  })

  it('says in the panel’s red line when the issue closed but stays on its card (WG-11)', async () => {
    const words = '#1166 is closed as not planned, but still on its card, so it still counts.'
    const mock = boardCore().handle(deleteIssue, () => ({ closed: 1, onCard: true, line: words }))
    show(mock)
    fireEvent.click(await rowDelete())
    fireEvent.click(within(pane()).getByRole('button', { name: 'Yes' }))
    expect((await within(pane()).findByRole('alert')).textContent).toBe(words)
  })
})

describe('Delete milestone', () => {
  it('asks at the panel’s foot with the real count of open issues', async () => {
    show(boardCore())
    await lanes()
    await openPanel(101)
    const del = within(pane()).getByRole('button', { name: 'Delete milestone' })
    expect(del.closest('[data-panel-foot]')).not.toBeNull()
    fireEvent.click(del)
    const ask = within(pane()).getByRole('group', { name: MANY })
    expect(ask.textContent).toContain(MANY)
    // "No" keeps the button's spot at the line's start; "Yes" sits beside it.
    expect([...ask.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['No', 'Yes'])
    expect(document.activeElement).toBe(del)
    fireEvent.click(del)
    fireEvent.click(row(110))
    await within(pane()).findByRole('list', { name: 'Open issues' })
    fireEvent.click(within(pane()).getByRole('button', { name: 'Delete milestone' }))
    expect(
      within(pane()).getByRole('group', {
        name: 'Are you sure? This closes its 1 open issue and removes the milestone from GitHub for good.',
      }),
    ).toBeTruthy()
    fireEvent.click(row(103))
    await within(pane()).findByText('No open issues.')
    fireEvent.click(within(pane()).getByRole('button', { name: 'Delete milestone' }))
    expect(
      within(pane()).getByRole('group', {
        name: 'Are you sure? This removes the milestone from GitHub for good.',
      }),
    ).toBeTruthy()
  })

  it('calls github.deleteMilestone once on Yes, closes the panel and takes the card off the board at once', async () => {
    const answer = Promise.withResolvers<MilestoneDropped>()
    const mock = boardCore().handle(deleteMilestone, () => answer.promise)
    show(mock)
    await lanes()
    await openPanel(101)
    fireEvent.click(within(pane()).getByRole('button', { name: 'Delete milestone' }))
    const yes = within(within(pane()).getByRole('group', { name: MANY })).getByRole('button', {
      name: 'Yes',
    })
    fireEvent.click(yes)
    fireEvent.click(yes)
    expect(panelShut()).toBe(true)
    expect(lane('Everyday')).toEqual([900, 102, 103])
    await waitFor(() => {
      expect(callsOf(mock, deleteMilestone.name)).toEqual([{ repo: ALPHA, card: 101 }])
    })
    answer.resolve({
      closed: 3,
      open: 0,
      milestoneGone: true,
      cardClosed: true,
      finished: true,
      line: 'O12 is deleted.',
    })
    await settle()
    expect(callsOf(mock, deleteMilestone.name)).toHaveLength(1)
  })

  it('brings the card back with its panel and GitHub’s reason when it stops part way, and reads the board again', async () => {
    const line = 'Closed 2 of its 3 open issues; GitHub would not let the token close #1140.'
    const mock = boardCore().handle(deleteMilestone, () => ({
      closed: 2,
      open: 1,
      milestoneGone: false,
      cardClosed: false,
      finished: false,
      line,
    }))
    show(mock)
    await lanes()
    await openPanel(101)
    const reads = callsOf(mock, boards.name).length
    fireEvent.click(within(pane()).getByRole('button', { name: 'Delete milestone' }))
    fireEvent.click(within(pane()).getByRole('button', { name: 'Yes' }))
    await waitFor(() => {
      expect(within(pane()).getByRole('alert').textContent).toBe(line)
    })
    expect(row(101)).toBeTruthy()
    expect(pickedCard()).toBe('101')
    expect(callsOf(mock, boards.name).length).toBeGreaterThan(reads)
    // The button stays, for the press that finishes it.
    expect(within(pane()).getByRole('button', { name: 'Delete milestone' })).toBeTruthy()
  })

  it('is not there for the findings card or a card in Done', async () => {
    show(boardCore())
    await lanes()
    await openPanel(900)
    expect(within(pane()).queryByRole('button', { name: 'Delete milestone' })).toBeNull()
    fireEvent.click(within(screen.getByRole('region', { name: 'Done' })).getByRole('button'))
    fireEvent.click(row(130))
    await within(pane()).findByText('No open issues.')
    expect(within(pane()).queryByRole('button', { name: 'Delete milestone' })).toBeNull()
  })
})

describe('nothing deletes but Yes', () => {
  it('binds no key: Delete, Backspace and Enter on a picked row, on a card and on the question send nothing', async () => {
    const mock = boardCore()
    show(mock)
    const del = await rowDelete()
    const number = within(issueItem(1166)).getByRole('button', { name: /^#1166 / })
    for (const key of ['Delete', 'Backspace', 'Enter']) {
      fireEvent.keyDown(number, { key })
      fireEvent.keyDown(row(101), { key })
      fireEvent.keyDown(window, { key })
    }
    fireEvent.click(del)
    for (const key of ['Delete', 'Backspace', 'Enter']) fireEvent.keyDown(del, { key })
    await settle()
    expect(callsOf(mock, deleteIssue.name)).toEqual([])
    expect(callsOf(mock, deleteMilestone.name)).toEqual([])
  })

  it('sends nothing for a double click on either button: its second press lands on No', async () => {
    const mock = boardCore()
    show(mock)
    const del = await rowDelete()
    fireEvent.click(del)
    fireEvent.click(del)
    fireEvent.dblClick(del)
    expect(del.textContent).toBe('Delete issue')
    const foot = within(pane()).getByRole('button', { name: 'Delete milestone' })
    fireEvent.click(foot)
    fireEvent.click(foot)
    fireEvent.dblClick(foot)
    expect(foot.textContent).toBe('Delete milestone')
    await settle()
    expect(callsOf(mock, deleteIssue.name)).toEqual([])
    expect(callsOf(mock, deleteMilestone.name)).toEqual([])
  })
})
