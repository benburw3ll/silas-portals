// The board's moves, planned before they are sent (#1247, #1248, #1305; ADR-0067): what the move
// action is called with, and the order the body shows at once, until the board read after the move
// lands or the move fails and the card goes back. Keys and drops all plan here, so they call the
// same two actions the same way. The Done lane gives and takes nothing (a milestone gets there by
// closing), the findings card stays first in its lane, and the cards with no lane only move among
// themselves or into a lane. The two deletes (#1309) plan here too: what leaves the board at once,
// and comes back when GitHub refuses.
import type { z } from 'zod'
import type {
  BoardCard,
  BoardIssue,
  deleteIssue,
  deleteMilestone,
  moveCard,
  moveIssue,
} from '../contract.ts'

/** The board's columns, as board.tsx makes them. */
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

/** The findings card: open bugs with no milestone, the one card that isn't a milestone. */
const findings = (card: BoardCard | undefined) => card?.milestone === null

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
 * the board's, every lane together in build order; the moved one takes the lane's id. The findings
 * card stays first in its lane: first in a lane that starts with it is right after it.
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
  const head = to.cards.find((c) => c.number !== card)
  const place = after === null && findings(head) ? (head?.number ?? null) : after
  if (place !== null && !to.cards.some((c) => c.number === place)) return null
  const sameLane = from.key === to.key
  // Nothing changes: already first, or already right after `place`.
  const at = from.cards.findIndex((c) => c.number === card)
  if (sameLane && (place === null ? at === 0 : from.cards[at - 1]?.number === place)) return null
  const rest = cards.filter((c) => c.number !== card)
  const next: BoardCard = sameLane ? moved : { ...moved, lane: to.lane?.id ?? null }
  let index: number
  if (place !== null) {
    index = rest.findIndex((c) => c.number === place) + 1
  } else {
    index = head === undefined ? rest.length : rest.findIndex((c) => c.number === head.number)
  }
  rest.splice(index, 0, next)
  const input: CardInput = { repo, card, after: place }
  // The lane's id, never its name: two options that differ only by case would match the first.
  if (!sameLane && to.lane !== null) input.lane = to.lane.id
  return { input, cards: rest, to: to.key }
}

/**
 * Shift+↑ or ↓ on a card: one place up or down in its lane, the build order; at the lane's top
 * (under the findings card, which stays first) or bottom, into the lane before it (at its end) or
 * after it (at its start). Never into or out of Done.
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
  const top = findings(g.cards[0]) ? 1 : 0
  if (dir === -1 && at > top) {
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

/**
 * Shift+← or → on a card: into the lane beside it that way, at the same row, or at that lane's
 * end when it has fewer cards. Never into or out of Done, and never past a lane that can't take it.
 */
export function sideCard(
  repo: string,
  cards: readonly BoardCard[],
  groups: readonly LaneGroup[],
  card: number,
  dir: -1 | 1,
): CardPlan | null {
  const gAt = groupWith(groups, card)
  const g = groups[gAt]
  const next = groups[gAt + dir]
  if (g === undefined || next?.lane == null) return null
  const at = g.cards.findIndex((c) => c.number === card)
  const row = Math.min(at, next.cards.length)
  const after = row <= 0 ? null : (next.cards[row - 1]?.number ?? null)
  return placeCard(repo, cards, groups, card, next.key, after)
}

/**
 * A card to the end of a lane, its own too: a drop on a column's heading, or on the room under its
 * cards. A card already last in its own lane has nowhere to go.
 */
export function cardToLane(
  repo: string,
  cards: readonly BoardCard[],
  groups: readonly LaneGroup[],
  card: number,
  toKey: string,
): CardPlan | null {
  const to = groups.find((g) => g.key === toKey)
  if (to === undefined) return null
  const others = to.cards.filter((c) => c.number !== card)
  return placeCard(repo, cards, groups, card, toKey, others[others.length - 1]?.number ?? null)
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

/** Delete issue (#1309): the action's input, and the open issues without it, as they show at once. */
export interface IssueDrop {
  input: z.input<(typeof deleteIssue)['input']>
  issues: BoardIssue[]
}

/** An open issue out of its milestone's list: what Delete issue's Yes shows at once. */
export function dropIssue(
  repo: string,
  open: readonly BoardIssue[],
  issue: number,
): IssueDrop | null {
  if (!open.some((i) => i.number === issue)) return null
  return { input: { repo, issue }, issues: open.filter((i) => i.number !== issue) }
}

/** Delete milestone (#1309): the action's input, and the board's cards without it. */
export interface CardDrop {
  input: z.input<(typeof deleteMilestone)['input']>
  cards: BoardCard[]
}

/**
 * A milestone's card off the board: what Delete milestone's Yes shows at once. Never the findings
 * card, which has no milestone, nor a card in Done.
 */
export function dropCard(
  repo: string,
  cards: readonly BoardCard[],
  groups: readonly LaneGroup[],
  card: number,
): CardDrop | null {
  const gone = cards.find((c) => c.number === card)
  if (gone === undefined || !movable(groups, gone)) return null
  return { input: { repo, card }, cards: cards.filter((c) => c.number !== card) }
}
