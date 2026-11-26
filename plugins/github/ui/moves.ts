// The board's moves, planned before they are sent (#1247, #1248; ADR-0067): what the move action
// is called with, and the order the body shows at once, until the board read after the move lands
// or the move fails and the row goes back. Keys, buttons and drops all plan here, so they call the
// same two actions the same way. The Done lane gives and takes nothing (a milestone gets there by
// closing), the findings card stays where the board puts it, and the cards with no lane only move
// among themselves or into a lane.
import type { z } from 'zod'
import type { BoardCard, BoardIssue, moveCard, moveIssue } from '../contract.ts'

/** The groups of the rail, as board.tsx makes them. */
export interface LaneGroup {
  key: string
  lane: { id: string; name: string; done: boolean } | null
  cards: readonly BoardCard[]
}

export type CardInput = z.input<(typeof moveCard)['input']>
export type IssueInput = z.input<(typeof moveIssue)['input']>

/** A card's move: the action's input, the cards in their new order, and the group it lands in. */
export interface CardPlan {
  input: CardInput
  cards: BoardCard[]
  to: string
}

/** An issue's move: the action's input, and the open issues as they show at once. */
export interface IssuePlan {
  input: IssueInput
  issues: BoardIssue[]
}

const groupWith = (groups: readonly LaneGroup[], card: number) =>
  groups.findIndex((g) => g.cards.some((c) => c.number === card))

/** Whether a card can move at all: not the findings card, not in the Done lane. */
export function movable(groups: readonly LaneGroup[], card: BoardCard): boolean {
  if (card.milestone === null) return false
  const g = groups[groupWith(groups, card.number)]
  return g !== undefined && g.lane?.done !== true
}

/** Whether a group takes a card: a lane that isn't Done, or "No lane" for one already there. */
const takes = (target: LaneGroup, from: LaneGroup) =>
  target.lane === null ? from.lane === null : !target.lane.done

/**
 * The card `card` placed in group `toKey`, right after card `after` (null: first). The cards are
 * the board's, every lane together in build order; the moved one takes the lane's id.
 */
export function placeCard(
  repo: string,
  cards: readonly BoardCard[],
  groups: readonly LaneGroup[],
  card: number,
  toKey: string,
  after: number | null,
): CardPlan | null {
  const fromAt = groupWith(groups, card)
  const from = groups[fromAt]
  const to = groups.find((g) => g.key === toKey)
  const moved = cards.find((c) => c.number === card)
  if (from === undefined || to === undefined || moved === undefined) return null
  if (!movable(groups, moved) || !takes(to, from) || after === card) return null
  if (after !== null && !to.cards.some((c) => c.number === after)) return null
  const sameLane = from.key === to.key
  // Nothing changes: already first, or already right after `after`.
  const at = from.cards.findIndex((c) => c.number === card)
  if (sameLane && (after === null ? at === 0 : from.cards[at - 1]?.number === after)) return null
  const rest = cards.filter((c) => c.number !== card)
  const next: BoardCard = sameLane ? moved : { ...moved, lane: to.lane?.id ?? null }
  let index: number
  if (after !== null) {
    index = rest.findIndex((c) => c.number === after) + 1
  } else {
    const first = to.cards.find((c) => c.number !== card)
    index = first === undefined ? rest.length : rest.findIndex((c) => c.number === first.number)
  }
  rest.splice(index, 0, next)
  const input: CardInput = { repo, card, after }
  if (!sameLane && to.lane !== null) input.lane = to.lane.name
  return { input, cards: rest, to: to.key }
}

/**
 * Shift+↑ or ↓ on a card: one place up or down in its lane; at the lane's top or bottom, into the
 * lane above (at its end) or below (at its start). Never into or out of Done.
 */
export function stepCard(
  repo: string,
  cards: readonly BoardCard[],
  groups: readonly LaneGroup[],
  card: number,
  dir: -1 | 1,
): CardPlan | null {
  const gAt = groupWith(groups, card)
  const g = groups[gAt]
  if (g === undefined) return null
  const at = g.cards.findIndex((c) => c.number === card)
  if (dir === -1 && at > 0) {
    return placeCard(repo, cards, groups, card, g.key, g.cards[at - 2]?.number ?? null)
  }
  if (dir === 1 && at < g.cards.length - 1) {
    return placeCard(repo, cards, groups, card, g.key, g.cards[at + 1]?.number ?? null)
  }
  const next = groups[gAt + dir]
  if (next?.lane == null) return null
  const after = dir === -1 ? (next.cards[next.cards.length - 1]?.number ?? null) : null
  return placeCard(repo, cards, groups, card, next.key, after)
}

/** A card to the end of another lane: a lane button, or a drop on the lane's heading. */
export function cardToLane(
  repo: string,
  cards: readonly BoardCard[],
  groups: readonly LaneGroup[],
  card: number,
  toKey: string,
): CardPlan | null {
  const to = groups.find((g) => g.key === toKey)
  const from = groups[groupWith(groups, card)]
  if (to === undefined || to.lane === null || from?.key === to.key) return null
  const last = to.cards[to.cards.length - 1]?.number ?? null
  return placeCard(repo, cards, groups, card, toKey, last)
}

/** An issue placed right after another among its milestone's open issues (null: first). */
export function placeIssue(
  repo: string,
  open: readonly BoardIssue[],
  issue: number,
  after: number | null,
): IssuePlan | null {
  const moved = open.find((i) => i.number === issue)
  if (moved === undefined || after === issue) return null
  if (after !== null && !open.some((i) => i.number === after)) return null
  const at = open.findIndex((i) => i.number === issue)
  if (after === null ? at === 0 : open[at - 1]?.number === after) return null
  const rest = open.filter((i) => i.number !== issue)
  const index = after === null ? 0 : rest.findIndex((i) => i.number === after) + 1
  rest.splice(index, 0, moved)
  return { input: { repo, issue, after }, issues: rest }
}

/** Shift+↑ or ↓ on an issue: one place up or down among its milestone's open issues. */
export function stepIssue(
  repo: string,
  open: readonly BoardIssue[],
  issue: number,
  dir: -1 | 1,
): IssuePlan | null {
  const at = open.findIndex((i) => i.number === issue)
  if (at < 0) return null
  if (dir === -1)
    return at === 0 ? null : placeIssue(repo, open, issue, open[at - 2]?.number ?? null)
  const below = open[at + 1]
  return below === undefined ? null : placeIssue(repo, open, issue, below.number)
}

/** An issue to another open milestone: it leaves this milestone's list at once. */
export function issueToMilestone(
  repo: string,
  open: readonly BoardIssue[],
  issue: number,
  milestone: number,
  current: number | null,
): IssuePlan | null {
  if (milestone === current || !open.some((i) => i.number === issue)) return null
  return { input: { repo, issue, milestone }, issues: open.filter((i) => i.number !== issue) }
}
