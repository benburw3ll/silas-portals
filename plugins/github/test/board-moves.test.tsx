// @vitest-environment jsdom
// Moving milestones and issues on the board with keys and buttons (#1247), on MockCore with two
// invented boards: Shift+↑ ↓ and the pane's buttons call the same two actions the same way.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MockActionError, type MockCore } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { moveCard, moveIssue, type Moved } from '../contract.ts'
import {
  ALPHA,
  boardCore,
  pane,
  pickedCard,
  pickedIssue,
  row,
  show,
  useBoardTest,
} from './board-fixtures.tsx'

useBoardTest()

const shift = (k: 'ArrowUp' | 'ArrowDown') => fireEvent.keyDown(window, { key: k, shiftKey: true })
const key = (k: string) => fireEvent.keyDown(window, { key: k })

/** The cards of a lane in the rail, top to bottom. */
const lane = (name: string) =>
  [
    ...screen
      .getByRole('navigation', { name: 'Milestones' })
      .querySelectorAll(`section[aria-label="${name}"] [data-card]`),
  ].map((e) => Number(e.getAttribute('data-card')))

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

async function ready() {
  await screen.findByRole('navigation', { name: 'Milestones' })
  await within(pane()).findByRole('list', { name: 'Open issues' })
}

describe('moving a milestone', () => {
  it('moves the picked one down its lane at once, dims it, and takes no other move until it lands', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await ready()
    expect(lane('Everyday')).toEqual([900, 101, 102, 103])
    shift('ArrowDown')
    expect(lane('Everyday')).toEqual([900, 102, 101, 103])
    expect(row(101).hasAttribute('data-moving')).toBe(true)
    // The pick stays on the row that moved.
    expect(pickedCard()).toBe('101')
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([{ repo: ALPHA, card: 101, after: 102 }])
    })
    // One move at a time: the keys and the buttons wait.
    shift('ArrowDown')
    expect(within(pane()).getByRole('button', { name: 'Move the milestone down' })).toHaveProperty(
      'disabled',
      true,
    )
    answers[0]?.resolve({ line: 'Moved O12 below O13.' })
    await waitFor(() => {
      expect(row(101).hasAttribute('data-moving')).toBe(false)
    })
    expect(callsOf(mock, moveCard.name)).toHaveLength(1)
  })

  it('moves into the lane above at its end, and into the lane below at its start', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await ready()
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

  it('never moves into or out of Done, and leaves the findings card where it is', async () => {
    const { mock } = waitingCore()
    show(mock)
    await ready()
    // Later's last card: below it is Done.
    fireEvent.click(within(screen.getByRole('region', { name: 'Later' })).getByRole('button'))
    fireEvent.click(row(120))
    shift('ArrowDown')
    expect(within(pane()).getByRole('button', { name: 'Move the milestone down' })).toHaveProperty(
      'disabled',
      true,
    )
    // A card in Done: read-only.
    fireEvent.click(within(screen.getByRole('region', { name: 'Done' })).getByRole('button'))
    fireEvent.click(row(130))
    shift('ArrowUp')
    expect(within(pane()).queryByRole('group', { name: 'Move the milestone' })).toBeNull()
    expect(pane().textContent).toContain('Done is read-only')
    // The findings card has no moves.
    fireEvent.click(row(900))
    shift('ArrowDown')
    expect(within(pane()).queryByRole('group', { name: 'Move the milestone' })).toBeNull()
    // No lane button for Done.
    fireEvent.click(row(101))
    const tools = within(pane()).getByRole('group', { name: 'Move the milestone' })
    expect(within(tools).queryByRole('button', { name: 'Done' })).toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    expect(callsOf(mock, moveCard.name)).toEqual([])
  })

  it('does with the pane’s buttons what the keys do, through the same action', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await ready()
    key('ArrowDown')
    expect(pickedCard()).toBe('102')
    shift('ArrowUp')
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toHaveLength(1)
    })
    answers[0]?.resolve({ line: 'Moved.' })
    const up = await within(pane()).findByRole('button', { name: 'Move the milestone up' })
    await waitFor(() => {
      expect(up).toHaveProperty('disabled', false)
    })
    fireEvent.click(up)
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toHaveLength(2)
    })
    const [byKey, byButton] = callsOf(mock, moveCard.name)
    expect(byButton).toEqual(byKey)
    expect(byKey).toEqual({ repo: ALPHA, card: 102, after: 900 })
    answers[1]?.resolve({ line: 'Moved.' })
    // A lane button sends it to the end of that lane; its own lane's is pressed.
    const tools = within(pane()).getByRole('group', { name: 'Move the milestone' })
    const everyday = within(tools).getByRole('button', { name: 'Everyday' })
    expect(everyday.getAttribute('aria-pressed')).toBe('true')
    // It reads as the current lane, bright with the selection's edge, not switched off; a press
    // moves nothing.
    expect(everyday).toHaveProperty('disabled', false)
    expect(everyday.style.color).toBe('var(--wb-text)')
    expect(everyday.style.boxShadow).toContain('--wb-tone-info')
    fireEvent.click(everyday)
    expect(callsOf(mock, moveCard.name)).toHaveLength(2)
    const advanced = within(tools).getByRole('button', { name: 'Advanced' })
    await waitFor(() => {
      expect(advanced).toHaveProperty('disabled', false)
    })
    fireEvent.click(advanced)
    expect(lane('Advanced')).toEqual([110, 111, 102])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)[2]).toEqual({
        repo: ALPHA,
        card: 102,
        lane: 'Advanced',
        after: 111,
      })
    })
  })

  it('puts the row back and shows what GitHub answered in one red line when a move fails', async () => {
    const mock = boardCore()
      .handle(moveCard, () => {
        throw new MockActionError('github_refused', 'GitHub answered 422: the card was moved.', 422)
      })
      .handle(moveIssue, () => {
        throw new MockActionError('github_refused', 'GitHub answered 422: the issue moved.', 422)
      })
    show(mock)
    await ready()
    shift('ArrowDown')
    // The line starts with what did not move: the milestone's code.
    const line = await screen.findByRole('alert')
    expect(line.textContent).toBe("O12 didn't move: GitHub answered 422: the card was moved.")
    expect(line.style.color).toBe('var(--wb-tone-bad)')
    expect(lane('Everyday')).toEqual([900, 101, 102, 103])
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    // An issue by its number.
    key('ArrowRight')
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
    await ready()
    // From the rail to the pane's issues: →.
    key('ArrowRight')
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
    await ready()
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
    await ready()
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
