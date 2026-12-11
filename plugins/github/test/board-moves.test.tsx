// @vitest-environment jsdom
// Moving milestones and issues on the board with keys and buttons (#1247, #1305), on MockCore with
// two invented boards: Shift with an arrow moves the picked card (↑ ↓ in the build order, ← → into
// the lane beside it) or issue, and the panel's issue buttons call the same actions the same way.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MockActionError, type MockCore } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { moveCard, moveIssue, type BoardIssue, type Moved } from '../contract.ts'
import {
  ALPHA,
  boardCore,
  lane,
  lanes,
  NOW,
  openPanel,
  pane,
  pickedCard,
  pickedIssue,
  row,
  show,
  useBoardTest,
} from './board-fixtures.tsx'

useBoardTest()

const shift = (k: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight') =>
  fireEvent.keyDown(window, { key: k, shiftKey: true })
const key = (k: string) => fireEvent.keyDown(window, { key: k })

/** A core whose moves wait for the test to answer them. */
function waitingCore() {
  const answers: PromiseWithResolvers<Moved>[] = []
  const answer = () => {
    const a = Promise.withResolvers<Moved>()
    answers.push(a)
    return a.promise
  }
  const mock = boardCore().handle(moveCard, answer).handle(moveIssue, answer)
  return { mock, answers }
}

const callsOf = (mock: MockCore, name: string) =>
  mock.calls.filter((c) => c.action === name).map((c) => c.input)

const settle = () => new Promise((r) => setTimeout(r, 20))

/** A lane's thin column, opened. */
const unfold = (name: string) => {
  const [head] = within(screen.getByRole('region', { name })).getAllByRole('button')
  if (head === undefined) throw new Error(`No heading for ${name}`)
  fireEvent.click(head)
}

describe('moving a milestone', () => {
  it('moves the picked one down its lane at once, dims it, and takes no other move until it lands', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await lanes()
    expect(lane('Everyday')).toEqual([900, 101, 102, 103])
    shift('ArrowDown')
    expect(lane('Everyday')).toEqual([900, 102, 101, 103])
    expect(row(101).hasAttribute('data-moving')).toBe(true)
    // The pick stays on the card that moved.
    expect(pickedCard()).toBe('101')
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([{ repo: ALPHA, card: 101, after: 102 }])
    })
    // One move at a time: the keys wait.
    shift('ArrowDown')
    shift('ArrowRight')
    await settle()
    expect(callsOf(mock, moveCard.name)).toHaveLength(1)
    answers[0]?.resolve({ line: 'Moved O12 below O13.' })
    await waitFor(() => {
      expect(row(101).hasAttribute('data-moving')).toBe(false)
    })
    expect(callsOf(mock, moveCard.name)).toHaveLength(1)
  })

  it('moves into the lane before it at its end, and into the lane after it at its start', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await lanes()
    fireEvent.click(row(110))
    shift('ArrowUp')
    expect(lane('Everyday')).toEqual([900, 101, 102, 103, 110])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([
        { repo: ALPHA, card: 110, lane: 'Everyday', after: 103 },
      ])
    })
    answers[0]?.resolve({ line: 'Moved.' })
    await waitFor(() => {
      expect(row(110).hasAttribute('data-moving')).toBe(false)
    })
    // The board read after the move still has the old order here: the last card of Advanced
    // moves into Later, which opens to show it.
    fireEvent.click(row(111))
    shift('ArrowDown')
    expect(lane('Later')).toEqual([111, 120])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)[1]).toEqual({
        repo: ALPHA,
        card: 111,
        lane: 'Later',
        after: null,
      })
    })
  })

  it('moves the picked card into the lane beside it with Shift+← →, at its row, under the findings card', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await lanes()
    key('ArrowDown')
    expect(pickedCard()).toBe('102')
    shift('ArrowRight')
    // Its row is the third; Advanced has two, so it goes last there.
    expect(lane('Advanced')).toEqual([110, 111, 102])
    expect(lane('Everyday')).toEqual([900, 101, 103])
    expect(pickedCard()).toBe('102')
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([
        { repo: ALPHA, card: 102, lane: 'Advanced', after: 111 },
      ])
    })
    answers[0]?.resolve({ line: 'Moved.' })
    await waitFor(() => {
      expect(row(102).hasAttribute('data-moving')).toBe(false)
    })
    // The first row of Advanced goes to the first row of Everyday's milestones: the findings
    // card stays first.
    fireEvent.click(row(110))
    shift('ArrowLeft')
    expect(lane('Everyday')).toEqual([900, 110, 101, 102, 103])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)[1]).toEqual({
        repo: ALPHA,
        card: 110,
        lane: 'Everyday',
        after: 900,
      })
    })
  })

  it('never moves into or out of Done, never above the findings card, and leaves the findings card where it is', async () => {
    const { mock } = waitingCore()
    show(mock)
    await lanes()
    // Later's last card: below it, and beside it, is Done.
    unfold('Later')
    fireEvent.click(row(120))
    shift('ArrowDown')
    shift('ArrowRight')
    // A card in Done: read-only.
    unfold('Done')
    fireEvent.click(row(130))
    shift('ArrowUp')
    shift('ArrowLeft')
    expect(pane().textContent).toContain('Done is read-only')
    // The findings card has no moves.
    fireEvent.click(row(900))
    shift('ArrowDown')
    shift('ArrowRight')
    // The first milestone under the findings card, with no lane before Everyday.
    fireEvent.click(row(101))
    shift('ArrowUp')
    shift('ArrowLeft')
    await settle()
    expect(callsOf(mock, moveCard.name)).toEqual([])
    expect(lane('Everyday')).toEqual([900, 101, 102, 103])
    expect(lane('Done')).toEqual([130])
  })

  it('offers no move for an open issue under a card in Done, where it stays (WG-17)', async () => {
    const still: BoardIssue = {
      number: 1001,
      title: 'Still open under a done card',
      open: true,
      openedAt: NOW.toISOString(),
      waitsOnOwner: false,
      updatedAt: NOW.toISOString(),
    }
    const mock = boardCore({}, [], { 130: [still] })
    show(mock)
    await lanes()
    unfold('Done')
    fireEvent.click(row(130))
    fireEvent.click(await within(pane()).findByRole('button', { name: /^#1001 / }))
    for (const name of ['Move the issue up', 'Move the issue down']) {
      expect(within(pane()).getByRole('button', { name })).toHaveProperty('disabled', true)
    }
    expect(within(pane()).queryByRole('combobox', { name: 'Move to' })).toBeNull()
    expect(pane().querySelector('[data-issue="1001"]')?.getAttribute('draggable')).toBe('false')
    shift('ArrowUp')
    await settle()
    expect(callsOf(mock, moveIssue.name)).toEqual([])
  })

  it('puts the card back and shows what GitHub answered in one red line when a move fails', async () => {
    const mock = boardCore()
      .handle(moveCard, () => {
        throw new MockActionError('github_refused', 'GitHub answered 422: the card was moved.', 422)
      })
      .handle(moveIssue, () => {
        throw new MockActionError('github_refused', 'GitHub answered 422: the issue moved.', 422)
      })
    show(mock)
    await lanes()
    shift('ArrowDown')
    // The line starts with what did not move: the milestone's code.
    const line = await screen.findByRole('alert')
    expect(line.textContent).toBe("O12 didn't move: GitHub answered 422: the card was moved.")
    expect(line.style.color).toBe('var(--wb-tone-bad)')
    expect(lane('Everyday')).toEqual([900, 101, 102, 103])
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    // An issue by its number.
    key('Enter')
    await within(pane()).findByRole('list', { name: 'Open issues' })
    shift('ArrowDown')
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        "#1172 didn't move: GitHub answered 422: the issue moved.",
      )
    })
  })
})

describe('moving an issue', () => {
  it('moves the picked issue within its milestone with Shift+↑ ↓ and the buttons', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await lanes()
    // From the board to the panel's issues: Enter.
    key('Enter')
    await within(pane()).findByRole('list', { name: 'Open issues' })
    expect(pickedIssue()).toBe('1172')
    shift('ArrowDown')
    const order = () =>
      within(within(pane()).getByRole('list', { name: 'Open issues' }))
        .getAllByRole('listitem')
        .map((li) => li.getAttribute('data-issue'))
    expect(order()).toEqual(['1166', '1172', '1140'])
    await waitFor(() => {
      expect(callsOf(mock, moveIssue.name)).toEqual([{ repo: ALPHA, issue: 1172, after: 1166 }])
    })
    // The milestone stays where it is: Shift moved the issue.
    expect(callsOf(mock, moveCard.name)).toEqual([])
    answers[0]?.resolve({ line: 'Moved.' })
    const down = await within(pane()).findByRole('button', { name: 'Move the issue down' })
    // The tools are the picked row's own, on its second line.
    expect(down.closest('[data-issue]')?.getAttribute('data-issue')).toBe('1172')
    expect(within(pane()).getAllByRole('group', { name: 'Move the issue' })).toHaveLength(1)
    await waitFor(() => {
      expect(down).toHaveProperty('disabled', false)
    })
    fireEvent.click(down)
    await waitFor(() => {
      expect(callsOf(mock, moveIssue.name)[1]).toEqual({ repo: ALPHA, issue: 1172, after: 1166 })
    })
  })

  it('moves a finding into a milestone, and gives the findings no order of their own', async () => {
    const { mock } = waitingCore()
    show(mock)
    await lanes()
    fireEvent.click(row(900))
    fireEvent.click(await within(pane()).findByRole('button', { name: /^#1202 / }))
    for (const name of ['Move the issue up', 'Move the issue down']) {
      expect(within(pane()).getByRole('button', { name })).toHaveProperty('disabled', true)
    }
    const to = within(pane()).getByRole('combobox', { name: 'Move to' })
    expect(within(to).getAllByRole('option')).toHaveLength(4)
    fireEvent.change(to, { target: { value: '12' } })
    await waitFor(() => {
      expect(callsOf(mock, moveIssue.name)).toEqual([{ repo: ALPHA, issue: 1202, milestone: 12 }])
    })
  })

  it('moves the picked issue to another open milestone with Move to', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await lanes()
    await openPanel(101)
    fireEvent.click(within(pane()).getByRole('button', { name: /^#1166 / }))
    const to = within(pane()).getByRole('combobox', { name: 'Move to' })
    const options = within(to)
      .getAllByRole('option')
      .map((o) => o.textContent)
    // The repo's open milestones, but not its own.
    expect(options).toEqual(['Move to…', 'O13 A prompt on the zorb', 'O20 Wibble talk'])
    fireEvent.change(to, { target: { value: '13' } })
    expect(document.querySelector('[data-issue="1166"]')).toBeNull()
    await waitFor(() => {
      expect(callsOf(mock, moveIssue.name)).toEqual([{ repo: ALPHA, issue: 1166, milestone: 13 }])
    })
    answers[0]?.resolve({ line: 'Moved #1166 to O13.' })
  })
})
