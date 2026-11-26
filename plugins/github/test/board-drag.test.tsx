// @vitest-environment jsdom
// Dragging milestones and issues on the board (#1248), on MockCore with two invented boards: the
// same two actions as the keys, a marker where a drop lands, and nothing for a drop elsewhere.
import { createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { MockCore } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { moveCard, moveIssue, type Moved } from '../contract.ts'
import { ALPHA, boardCore, pane, row, show, useBoardTest } from './board-fixtures.tsx'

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
const heading = (lane: string): HTMLElement => {
  const [head] = within(screen.getByRole('region', { name: lane })).getAllByRole('button')
  if (head === undefined) throw new Error(`No heading for ${lane}`)
  return head
}

/**
 * A drag event at a height: jsdom's drag events carry no pointer, and every box is at 0, so a
 * negative height is the top half of a row and a positive one the bottom half.
 */
function dragAt(el: HTMLElement, type: 'dragOver' | 'drop', clientY: number): boolean {
  const event = createEvent[type](el)
  Object.defineProperty(event, 'clientY', { value: clientY })
  return fireEvent(el, event)
}

/** Over a spot: whether it takes the drop (the browser's dragover was prevented). */
const takes = (el: HTMLElement, clientY = 1) => !dragAt(el, 'dragOver', clientY)
const drop = (el: HTMLElement, clientY = 1) => dragAt(el, 'drop', clientY)

const lane = (name: string) =>
  [
    ...screen
      .getByRole('navigation', { name: 'Milestones' })
      .querySelectorAll(`section[aria-label="${name}"] [data-card]`),
  ].map((e) => Number(e.getAttribute('data-card')))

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

describe('dragging a milestone', () => {
  it('drops within its lane above or below a row, with a marker where it lands', async () => {
    const { mock, answers } = waitingCore()
    show(mock)
    await ready()
    const drag = transfer()
    fireEvent.dragStart(cardItem(103), { dataTransfer: drag })
    expect(drag.getData('text/plain')).toBe('card:103')
    // Over the top half of O12: the marker is above it.
    expect(takes(cardItem(101), -1)).toBe(true)
    expect(cardItem(101).getAttribute('data-drop')).toBe('above')
    drop(cardItem(101), -1)
    expect(cardItem(101).hasAttribute('data-drop')).toBe(false)
    expect(lane('Everyday')).toEqual([900, 103, 101, 102])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([{ repo: ALPHA, card: 103, after: 900 }])
    })
    // The dragged row is dimmed while its move is out, and no row can be dragged.
    expect(row(103).hasAttribute('data-moving')).toBe(true)
    expect(cardItem(102).getAttribute('draggable')).toBe('false')
    fireEvent.dragEnd(cardItem(103))
    answers[0]?.resolve({ line: 'Moved.' })
    await waitFor(() => {
      expect(cardItem(102).getAttribute('draggable')).toBe('true')
    })
    // Below a row: it sits right after it.
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    expect(takes(cardItem(102), 1)).toBe(true)
    expect(cardItem(102).getAttribute('data-drop')).toBe('below')
    drop(cardItem(102), 1)
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)[1]).toEqual({ repo: ALPHA, card: 101, after: 102 })
    })
  })

  it('drops onto another lane’s heading at that lane’s end', async () => {
    const { mock } = waitingCore()
    show(mock)
    await ready()
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    // Its own lane's heading and Done's take no drop.
    expect(takes(heading('Everyday'))).toBe(false)
    expect(takes(heading('Done'))).toBe(false)
    expect(takes(heading('Advanced'))).toBe(true)
    expect(heading('Advanced').getAttribute('data-drop')).toBe('into')
    drop(heading('Advanced'))
    expect(lane('Advanced')).toEqual([110, 111, 101])
    await waitFor(() => {
      expect(callsOf(mock, moveCard.name)).toEqual([
        { repo: ALPHA, card: 101, lane: 'Advanced', after: 111 },
      ])
    })
  })

  it('does nothing for a drop outside a target, a row in another lane, or Escape', async () => {
    const { mock } = waitingCore()
    show(mock)
    await ready()
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    // A row in another lane is not a target: its heading is.
    expect(takes(cardItem(110))).toBe(false)
    drop(cardItem(110))
    // Escape, or a drop outside: the browser ends the drag with no drop.
    fireEvent.dragStart(cardItem(102), { dataTransfer: transfer() })
    expect(takes(cardItem(101), -1)).toBe(true)
    fireEvent.dragEnd(cardItem(102))
    expect(document.querySelector('[data-drop]')).toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    expect(mock.calls.filter((c) => c.action.startsWith('github.move'))).toEqual([])
    expect(lane('Everyday')).toEqual([900, 101, 102, 103])
  })

  it('gives and takes nothing in Done, and the findings card stays put', async () => {
    const { mock } = waitingCore()
    show(mock)
    await ready()
    fireEvent.click(heading('Done'))
    expect(cardItem(130).getAttribute('draggable')).toBe('false')
    expect(cardItem(900).getAttribute('draggable')).toBe('false')
    fireEvent.dragStart(cardItem(101), { dataTransfer: transfer() })
    expect(takes(cardItem(130))).toBe(false)
    expect(takes(heading('Done'))).toBe(false)
    expect(callsOf(mock, moveCard.name)).toEqual([])
  })
})

describe('dragging an issue', () => {
  it('drops within the list, above or below an issue', async () => {
    const { mock } = waitingCore()
    show(mock)
    await ready()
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

  it('drops onto a milestone in the rail, and not onto its own one or the findings card', async () => {
    const { mock } = waitingCore()
    show(mock)
    await ready()
    fireEvent.dragStart(issueItem(1166), { dataTransfer: transfer() })
    expect(takes(cardItem(101))).toBe(false)
    expect(takes(cardItem(900))).toBe(false)
    expect(takes(heading('Advanced'))).toBe(false)
    expect(takes(cardItem(102))).toBe(true)
    expect(cardItem(102).getAttribute('data-drop')).toBe('into')
    drop(cardItem(102))
    expect(document.querySelector('[data-issue="1166"]')).toBeNull()
    await waitFor(() => {
      expect(callsOf(mock, moveIssue.name)).toEqual([{ repo: ALPHA, issue: 1166, milestone: 13 }])
    })
    expect(callsOf(mock, moveCard.name)).toEqual([])
  })
})
