// @vitest-environment jsdom
// Dragging milestones and issues on the board (#1248, #1305), on MockCore with two invented
// boards: the same two actions as the keys, a line where a drop lands, a card across columns in
// one move, an issue from the panel onto another card, and nothing for a drop elsewhere.
import { createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MockActionError, type MockCore } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { moveCard, moveIssue, type Moved } from '../contract.ts'
import {
  ALPHA,
  boardCore,
  lane,
  lanes,
  openPanel,
  pane,
  row,
  show,
  useBoardTest,
} from './board-fixtures.tsx'

useBoardTest()

/** A drag's data store, as a browser carries it from dragStart to drop. */
const transfer = () => {
  const store = new Map<string, string>()
  return {
    effectAllowed: 'all',
    setData: (k: string, v: string) => store.set(k, v),
    getData: (k: string) => store.get(k) ?? '',
  }
}

/** The element a milestone is dragged by and dropped on. */
const cardItem = (n: number): HTMLElement => {
  const li = row(n).closest('li')
  if (li === null) throw new Error(`No item for card ${String(n)}`)
  return li
}
const issueItem = (n: number): HTMLElement => {
  const li = document.querySelector<HTMLElement>(`[data-issue="${String(n)}"]`)
  if (li === null) throw new Error(`No item for issue ${String(n)}`)
  return li
}
/** A lane's column, and its heading. */
const column = (name: string) =>
  within(screen.getByRole('group', { name: 'Lanes' })).getByRole('region', { name })
const heading = (name: string): HTMLElement => {
  const [head] = within(column(name)).getAllByRole('button')
  if (head === undefined) throw new Error(`No heading for ${name}`)
  return head
}

/**
 * A drag event at a height: jsdom's drag events carry no pointer, and every box is at 0, so a
 * negative height is the top half of a card and a positive one the bottom half.
 */
function dragAt(el: HTMLElement, type: 'dragOver' | 'drop', clientY: number): boolean {
  const event = createEvent[type](el)
  Object.defineProperty(event, 'clientY', { value: clientY })
  return fireEvent(el, event)
}

/** Over a spot: whether it takes the drop (the browser's dragover was prevented). */
const takes = (el: HTMLElement, clientY = 1) => !dragAt(el, 'dragOver', clientY)
const drop = (el: HTMLElement, clientY = 1) => dragAt(el, 'drop', clientY)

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

describe('dragging a milestone', () => {
  it('drops within its column above or below a card, with a line where it lands, at once', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await lanes()
    const drag = transfer()
    fireEvent.dragStart(cardItem(103), { dataTransfer: drag })
    expect(drag.getData('text/plain')).toBe('card:103')
    // The dragged card is faint where it was.
    expect(row(103).style.opacity).toBe('0.4')
    // Over the top half of O12: the line is above it.
    expect(takes(cardItem(101), -1)).toBe(true)
    expect(cardItem(101).getAttribute('data-drop')).toBe('above')
    expect(cardItem(101).querySelector('[data-drop-line]')).not.toBeNull()
    drop(cardItem(101), -1)
    expect(cardItem(101).hasAttribute('data-drop')).toBe(false)
    expect(lane('Everyday')).toEqual([900, 103, 101, 102])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([{ repo: ALPHA, card: 103, after: 900 }])
    })
    // The dragged card is dimmed while its move is out, and no card can be dragged.
    expect(row(103).hasAttribute('data-moving')).toBe(true)
    expect(cardItem(102).getAttribute('draggable')).toBe('false')
    fireEvent.dragEnd(cardItem(103))
    answers[0]?.resolve({ line: 'Moved.' })
    await waitFor(() => {
      expect(cardItem(102).getAttribute('draggable')).toBe('true')
    })
    // Below a card: it sits right after it.
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    expect(takes(cardItem(102), 1)).toBe(true)
    expect(cardItem(102).getAttribute('data-drop')).toBe('below')
    drop(cardItem(102), 1)
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)[1]).toEqual({ repo: ALPHA, card: 101, after: 102 })
    })
  })

  it('drops onto a card in another column at its line: the lane and the place in one move', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await lanes()
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    expect(takes(cardItem(110), -1)).toBe(true)
    expect(cardItem(110).getAttribute('data-drop')).toBe('above')
    drop(cardItem(110), -1)
    // It shows there at once.
    expect(lane('Advanced')).toEqual([101, 110, 111])
    expect(lane('Everyday')).toEqual([900, 102, 103])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([
        { repo: ALPHA, card: 101, lane: 'Advanced', after: null },
      ])
    })
    answers[0]?.resolve({ line: 'Moved.' })
    await waitFor(() => {
      expect(cardItem(102).getAttribute('draggable')).toBe('true')
    })
    fireEvent.dragStart(cardItem(102), { dataTransfer: transfer() })
    expect(takes(cardItem(110), 1)).toBe(true)
    drop(cardItem(110), 1)
    expect(lane('Advanced')).toEqual([110, 102, 111])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)[1]).toEqual({
        repo: ALPHA,
        card: 102,
        lane: 'Advanced',
        after: 110,
      })
    })
  })

  it('drops onto a column’s heading or the room under its cards at that lane’s end', async () => {
    const { mock } = waitingCore()
    show(mock)
    await lanes()
    fireEvent.dragStart(cardItem(103), { dataTransfer: transfer() })
    // Already last in its own lane, and Done takes nothing.
    expect(takes(heading('Everyday'))).toBe(false)
    expect(takes(column('Everyday'))).toBe(false)
    expect(takes(heading('Done'))).toBe(false)
    fireEvent.dragEnd(cardItem(103))
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    // Its own column takes it to its end; another column's heading to that lane's end.
    expect(takes(column('Everyday'))).toBe(true)
    expect(takes(heading('Advanced'))).toBe(true)
    expect(column('Advanced').getAttribute('data-drop')).toBe('end')
    expect(column('Everyday').hasAttribute('data-drop')).toBe(false)
    drop(heading('Advanced'))
    expect(lane('Advanced')).toEqual([110, 111, 101])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([
        { repo: ALPHA, card: 101, lane: 'Advanced', after: 111 },
      ])
    })
  })

  it('does nothing for a drop on itself or where it already sits, or Escape', async () => {
    const { mock } = waitingCore()
    show(mock)
    await lanes()
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    expect(takes(cardItem(101), -1)).toBe(false)
    expect(takes(cardItem(101), 1)).toBe(false)
    // Above the card under it is where it already is.
    expect(takes(cardItem(102), -1)).toBe(false)
    drop(cardItem(102), -1)
    // Escape, or a drop outside: the browser ends the drag with no drop.
    fireEvent.dragStart(cardItem(102), { dataTransfer: transfer() })
    expect(takes(cardItem(101), -1)).toBe(true)
    fireEvent.dragEnd(cardItem(102))
    expect(document.querySelector('[data-drop]')).toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    expect(mock.calls.filter((c) => c.action.startsWith('github.move'))).toEqual([])
    expect(lane('Everyday')).toEqual([900, 101, 102, 103])
  })

  it('gives and takes nothing in Done, and the findings card stays first in its lane', async () => {
    const { mock } = waitingCore()
    show(mock)
    await lanes()
    fireEvent.click(heading('Done'))
    expect(cardItem(130).getAttribute('draggable')).toBe('false')
    expect(cardItem(900).getAttribute('draggable')).toBe('false')
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    expect(takes(cardItem(130))).toBe(false)
    expect(takes(heading('Done'))).toBe(false)
    fireEvent.dragEnd(cardItem(101))
    expect(callsOf(mock, moveCard.name)).toEqual([])
    // A card dropped on the findings card's top half lands under it, never above it.
    fireEvent.dragStart(cardItem(103), { dataTransfer: transfer() })
    expect(takes(cardItem(900), -1)).toBe(true)
    expect(cardItem(900).getAttribute('data-drop')).toBe('below')
    drop(cardItem(900), -1)
    expect(lane('Everyday')).toEqual([900, 103, 101, 102])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([{ repo: ALPHA, card: 103, after: 900 }])
    })
  })

  it('puts a dropped card back and says so in one red line when GitHub refuses the move', async () => {
    const mock = boardCore().handle(moveCard, () => {
      throw new MockActionError('github_refused', 'GitHub answered 422: the card was moved.', 422)
    })
    show(mock)
    await lanes()
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    expect(takes(cardItem(111), 1)).toBe(true)
    drop(cardItem(111), 1)
    const line = await screen.findByRole('alert')
    expect(line.textContent).toBe("O12 didn't move: GitHub answered 422: the card was moved.")
    expect(lane('Everyday')).toEqual([900, 101, 102, 103])
    expect(lane('Advanced')).toEqual([110, 111])
    expect(callsOf(mock, moveCard.name)).toEqual([
      { repo: ALPHA, card: 101, lane: 'Advanced', after: 111 },
    ])
  })
})

describe('dragging an issue', () => {
  it('drops within the panel’s list, above or below an issue', async () => {
    const { mock } = waitingCore()
    show(mock)
    await lanes()
    await openPanel(101)
    fireEvent.dragStart(issueItem(1140), { dataTransfer: transfer() })
    expect(takes(issueItem(1172), -1)).toBe(true)
    expect(issueItem(1172).getAttribute('data-drop')).toBe('above')
    drop(issueItem(1172), -1)
    const order = within(within(pane()).getByRole('list', { name: 'Open issues' }))
      .getAllByRole('listitem')
      .map((li) => li.getAttribute('data-issue'))
    expect(order).toEqual(['1140', '1172', '1166'])
    await waitFor(() => {
      expect(callsOf(mock, moveIssue.name)).toEqual([{ repo: ALPHA, issue: 1140, after: null }])
    })
    expect(issueItem(1140).hasAttribute('data-moving')).toBe(true)
  })

  it('drops from the panel onto another milestone’s card, and not onto its own or the findings card', async () => {
    const { mock } = waitingCore()
    show(mock)
    await lanes()
    await openPanel(101)
    fireEvent.dragStart(issueItem(1166), { dataTransfer: transfer() })
    expect(takes(cardItem(101))).toBe(false)
    expect(takes(cardItem(900))).toBe(false)
    expect(takes(heading('Advanced'))).toBe(false)
    // The board under the panel is dimmed, and still takes the drop.
    expect(row(102).style.opacity).toBe('0.55')
    expect(takes(cardItem(102))).toBe(true)
    expect(cardItem(102).getAttribute('data-drop')).toBe('into')
    expect(row(102).style.opacity).toBe('1')
    drop(cardItem(102))
    expect(document.querySelector('[data-issue="1166"]')).toBeNull()
    await waitFor(() => {
      expect(callsOf(mock, moveIssue.name)).toEqual([{ repo: ALPHA, issue: 1166, milestone: 13 }])
    })
    expect(callsOf(mock, moveCard.name)).toEqual([])
  })
})
