// The board's move plans (ui/moves.ts, #1305) on invented cards: the findings card stays first in
// its lane, Shift+← → keeps a card's row, and a drop on a column lands at its lane's end.
import { describe, expect, it } from 'vitest'
import type { BoardCard } from '../contract.ts'
import { cardToLane, placeCard, sideCard, type LaneGroup } from '../ui/moves.ts'

const REPO = 'example-account/alpha'

const card = (number: number, lane: string, milestone: number | null = number): BoardCard => ({
  number,
  code: milestone === null ? null : `O${String(number)}`,
  title: `Card ${String(number)}`,
  milestone,
  lane,
  closed: 0,
  total: 1,
  waitsOnOwner: false,
  dueOn: null,
})

const CARDS = [
  card(9, 'L1', null),
  card(1, 'L1'),
  card(2, 'L1'),
  card(3, 'L1'),
  card(4, 'L2'),
  card(5, 'L3'),
]
const LANES = [
  { id: 'L1', name: 'Everyday', done: false },
  { id: 'L2', name: 'Advanced', done: false },
  { id: 'L3', name: 'Done', done: true },
]
const groups = (cards: readonly BoardCard[]): LaneGroup[] =>
  LANES.map((lane) => ({ key: lane.id, lane, cards: cards.filter((c) => c.lane === lane.id) }))

const order = (cards: readonly BoardCard[] | undefined) =>
  cards?.map((c) => `${c.lane ?? '-'}:${String(c.number)}`)

describe('the board’s plans', () => {
  it('keeps the findings card first: first in its lane is right after it', () => {
    const g = groups(CARDS)
    const top = placeCard(REPO, CARDS, g, 4, 'L1', null)
    expect(top?.input).toEqual({ repo: REPO, card: 4, lane: 'Everyday', after: 9 })
    expect(order(top?.cards)).toEqual(['L1:9', 'L1:4', 'L1:1', 'L1:2', 'L1:3', 'L3:5'])
    // Already right under it: nothing to move.
    expect(placeCard(REPO, CARDS, g, 1, 'L1', null)).toBeNull()
  })

  it('moves a card beside at its row, or its lane’s end, and never into Done', () => {
    const g = groups(CARDS)
    // O2 is on the third row; Advanced has one card, so it lands last there.
    expect(sideCard(REPO, CARDS, g, 2, 1)?.input).toEqual({
      repo: REPO,
      card: 2,
      lane: 'Advanced',
      after: 4,
    })
    // O4 on the first row goes under the findings card.
    expect(sideCard(REPO, CARDS, g, 4, -1)?.input).toEqual({
      repo: REPO,
      card: 4,
      lane: 'Everyday',
      after: 9,
    })
    expect(sideCard(REPO, CARDS, g, 4, 1)).toBeNull()
    expect(sideCard(REPO, CARDS, g, 1, -1)).toBeNull()
  })

  it('takes a card to a lane’s end, its own too, and nowhere when it is already last', () => {
    const g = groups(CARDS)
    expect(cardToLane(REPO, CARDS, g, 1, 'L1')?.input).toEqual({ repo: REPO, card: 1, after: 3 })
    expect(cardToLane(REPO, CARDS, g, 3, 'L1')).toBeNull()
    expect(cardToLane(REPO, CARDS, g, 1, 'L2')?.input).toEqual({
      repo: REPO,
      card: 1,
      lane: 'Advanced',
      after: 4,
    })
    expect(cardToLane(REPO, CARDS, g, 1, 'L3')).toBeNull()
  })
})
