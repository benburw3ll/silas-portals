// The portal's moves on a board (ADR-0067): a card's lane and place, an issue's milestone and
// place. Each checks what it names against what the portal last read, refuses anything else
// before any request, makes its one or two writes through writes.ts, records them in
// github_writes, and reads the board again. Only the owner's press or Silas's tool moves
// anything (ctx.startedBy). One move at a time, and never during a board read.
// Logs carry counts, kinds and statuses only: never a title.
import {
  ActionError,
  type ActionDescribe,
  type PluginContext,
  type StartedBy,
  uuidv7,
} from '@silas/sdk'
import { lt } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { z } from 'zod'
import {
  boardsUpdated,
  BOARD_SCOPE,
  ISSUE_SCOPE,
  type BoardLane,
  type moveCard,
  type moveIssue,
  type Moved,
} from '../contract.ts'
import { GitHubError, TOKEN_SECRET, type Fetch } from './api.ts'
import {
  boardRow,
  cardRows,
  issueRows,
  lanesOf,
  milestonesOfRow,
  oneAtATime,
  plainError,
  readCardIssues,
  rereadCards,
  same,
  type BoardRow,
  type CardRow,
  type IssueRow,
} from './boards.ts'
import { boards as boardsTable, writes as writesTable, type WRITE_KINDS } from './schema.ts'
import { emptyView, readStored, storeCallsLeft, type View } from './store.ts'
import { write, type Write } from './writes.ts'

/** How long the record of a move is kept. */
const KEEP_MS = 30 * 24 * 60 * 60_000

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
export type Kind = (typeof WRITE_KINDS)[number]
export type Outcome =
  { outcome: 'done' | 'refused'; status: null } | { outcome: 'failed'; status: number }

const doorOf = (by: StartedBy) => (by === 'owner' ? 'body' : by === 'silas' ? 'silas' : 'other')
const cardLabel = (c: Pick<CardRow, 'code' | 'number'>) => c.code ?? `#${String(c.number)}`

/** Drops the records past 30 days; the board's job runs it, so they go without a new move. */
export async function pruneWrites(ctx: PluginContext): Promise<void> {
  const cutoff = new Date(ctx.now().getTime() - KEEP_MS).toISOString()
  await ctx.db.delete(writesTable).where(lt(writesTable.at, cutoff))
}

/** The statements that record writes or a refusal, after pruning what is past 30 days. */
export function recordWrites(
  ctx: PluginContext,
  repo: string,
  rows: readonly ({ kind: Kind; number: number } & Outcome)[],
): Batch {
  const now = ctx.now()
  const at = now.toISOString()
  const cutoff = new Date(now.getTime() - KEEP_MS).toISOString()
  return [
    ctx.db.delete(writesTable).where(lt(writesTable.at, cutoff)),
    ...rows.map((r) =>
      ctx.db.insert(writesTable).values({
        id: uuidv7(),
        at,
        day: ctx.dayOf(now),
        door: doorOf(ctx.startedBy),
        kind: r.kind,
        repo,
        number: r.number,
        outcome: r.outcome,
        status: r.status,
        createdAt: at,
        updatedAt: at,
      }),
    ),
  ]
}

/** Records the refusal, then throws it. */
export async function refuse(
  ctx: PluginContext,
  at: { kind: Kind; repo: string; number: number },
  code: string,
  message: string,
  status: ActionError['status'],
): Promise<never> {
  await ctx.db.batch(
    recordWrites(ctx, at.repo, [
      { kind: at.kind, number: at.number, outcome: 'refused', status: null },
    ]),
  )
  ctx.log.info({ kind: at.kind, code }, 'GitHub move refused')
  throw new ActionError(code, message, status)
}

/** Why the stored token can't make this kind of write, in plain words; null when it can. */
export function scopeProblem(view: View, scope: string): string | null {
  if (view.tokenKind === 'unknown' || view.account === null) {
    return "GitHub hasn't been asked about the token yet: look again first."
  }
  if (view.tokenKind === 'fine-grained') return 'Boards need a classic token.'
  if (!view.scopes.includes(scope)) {
    return `The token can't make this move: it needs the ${scope} scope.`
  }
  return null
}

/**
 * Makes the writes in order and records each. At the first that fails it records that one too,
 * reads the board again when an earlier write went through or GitHub didn't answer (the write may
 * have landed), and throws GitHub's answer in plain words.
 */
async function makeWrites(
  ctx: PluginContext,
  http: Fetch,
  at: { repo: string; number: number },
  plan: readonly Write[],
  again: () => Promise<void>,
): Promise<void> {
  const token = (await ctx.secrets.get(TOKEN_SECRET))?.trim() ?? ''
  const done: ({ kind: Kind; number: number } & Outcome)[] = []
  let left: number | null = null
  try {
    for (const w of plan) {
      left = (await write(ctx, http, token, w)) ?? left
      done.push({ kind: w.kind, number: at.number, outcome: 'done', status: null })
    }
  } catch (err) {
    const failed = plan[done.length]
    const status = err instanceof GitHubError ? err.status : 0
    // Recorded before anything else, for a call that was cut off too: a write that landed, and
    // the one that was under way, must leave their rows (ADR-0067 decision 5).
    await ctx.db.batch([
      storeCallsLeft(ctx, left),
      ...recordWrites(ctx, at.repo, [
        ...done,
        ...(failed === undefined
          ? []
          : [{ kind: failed.kind, number: at.number, outcome: 'failed' as const, status }]),
      ]),
    ])
    if (ctx.signal.aborted) throw err
    ctx.log.warn(
      { kind: failed?.kind ?? null, http: status, done: done.length },
      'GitHub move failed',
    )
    // No answer (status 0) can still mean the write landed: the board read again shows which.
    const unanswered = status === 0
    if (done.length > 0 || unanswered) await afterMove(ctx, again)
    throw new ActionError(
      'github_failed',
      unanswered
        ? `The move may not have gone through: ${plainError(err)} The board was read again to show where it stands.`
        : `The move didn't go through: ${plainError(err)}`,
      status === 429 ? 429 : 503,
    )
  }
  await ctx.db.batch([storeCallsLeft(ctx, left), ...recordWrites(ctx, at.repo, done)])
  await afterMove(ctx, again)
}

/** After the writes: the board read again (its failure leaves the move done), and the event. */
export async function afterMove(ctx: PluginContext, again: () => Promise<void>): Promise<void> {
  try {
    await again()
  } catch (err) {
    if (ctx.signal.aborted) throw err
    ctx.log.warn(
      { kind: err instanceof Error ? err.name : typeof err },
      'GitHub board re-read failed',
    )
  }
  const boards = (await ctx.db.select({ repo: boardsTable.repo }).from(boardsTable)).length
  ctx.emit(boardsUpdated, { boards, at: ctx.now().toISOString() })
}

// --- A card ----------------------------------------------------------------------------------

interface CardPlan {
  row: BoardRow
  card: CardRow
  lanes: BoardLane[]
  /** The lane it ends up in (an option id), and whether that is a change. */
  target: string | null
  laneChanges: boolean
  /** The card it sits after (null: first in the lane); undefined leaves its place. */
  after: CardRow | null | undefined
  plan: Write[]
}

type Checked<T> = T | { refused: string; message: string; status: ActionError['status'] }
const refusedWith = (
  refused: string,
  message: string,
  status: ActionError['status'],
): { refused: string; message: string; status: ActionError['status'] } => ({
  refused,
  message,
  status,
})

/** A card move checked against the stored board, and the writes it takes; or why not. */
async function planCard(
  ctx: PluginContext,
  view: View,
  input: z.output<typeof moveCard.input>,
): Promise<Checked<CardPlan>> {
  const row = await boardRow(ctx, input.repo)
  if (row === null) {
    return refusedWith('unknown_repo', 'That repository has no board as last read.', 404)
  }
  const cards = await cardRows(ctx, row.repo)
  const card = cards.find((c) => c.number === input.card)
  if (card === undefined) {
    return refusedWith('unknown_card', 'That card is not on this board as last read.', 404)
  }
  const lanes = lanesOf(row)
  const done = new Set(lanes.flatMap((l) => (l.done ? [l.id] : [])))
  if (card.lane !== null && done.has(card.lane)) {
    return refusedWith('done_lane', 'A card in Done stays there: it gets there by closing.', 409)
  }
  let target = card.lane
  if (input.lane !== undefined) {
    const named = input.lane
    const lane = lanes.find((l) => l.id === named || same(l.name.trim(), named.trim()))
    if (lane === undefined)
      return refusedWith('unknown_lane', 'That lane is not on this board.', 404)
    if (lane.done) {
      return refusedWith(
        'done_lane',
        'Nothing moves to Done: a milestone gets there by closing.',
        409,
      )
    }
    target = lane.id
  }
  const laneChanges = target !== card.lane
  const others = cards.filter((c) => c.number !== card.number)
  const inLane = others.filter((c) => c.lane === target)
  let after: CardRow | null | undefined
  if (input.after !== undefined) {
    if (input.after === card.number) {
      return refusedWith('bad_after', "A card can't sit after itself.", 422)
    }
    after =
      input.after === null ? null : (inLane.find((c) => c.number === input.after) ?? undefined)
    if (after === undefined) {
      return refusedWith(
        'bad_after',
        'The card to sit after must be in the lane this card ends up in.',
        422,
      )
    }
  }
  if (!laneChanges) {
    const lane = cards.filter((c) => c.lane === target)
    const before = lane[lane.indexOf(card) - 1] ?? null
    if (after === undefined || (before?.number ?? null) === (after?.number ?? null)) {
      return refusedWith('nothing_to_change', 'That card already sits there.', 422)
    }
  }

  const plan: Write[] = []
  if (laneChanges && target !== null && row.laneField !== null) {
    plan.push({
      kind: 'card-lane',
      account: view.account ?? '',
      project: row.project,
      item: card.item,
      field: row.laneField,
      option: target,
    })
  }
  if (after !== undefined) {
    // A place is in the whole Project's order; a lane only groups it. First in a lane: right
    // after the card before the lane's first one, or first of all (ADR-0067's facts).
    // A card alone in its lane is first there already: only its lane changes.
    const first = inLane[0]
    const before = first === undefined ? undefined : (others[others.indexOf(first) - 1] ?? null)
    const anchor = after ?? before
    if (anchor !== undefined) {
      plan.push({
        kind: 'card-place',
        project: row.projectNode,
        item: card.itemNode,
        after: anchor === null ? null : anchor.itemNode,
      })
    }
  }
  return { row, card, lanes, target, laneChanges, after, plan }
}

function cardLine(p: CardPlan): string {
  const lane = p.lanes.find((l) => l.id === p.target)?.name ?? 'no lane'
  const label = cardLabel(p.card)
  if (p.after === undefined) return `${label} now sits in ${lane}.`
  if (p.after === null) return `${label} now sits first in ${lane}.`
  return `${label} now sits after ${cardLabel(p.after)} in ${lane}.`
}

/** Moves one milestone card: its lane, its place, or both. */
export function runCardMove(
  ctx: PluginContext,
  http: Fetch,
  input: z.output<typeof moveCard.input>,
): Promise<Moved> {
  return oneAtATime(http, async () => {
    const at = {
      kind: (input.lane === undefined ? 'card-place' : 'card-lane') as Kind,
      repo: input.repo,
      number: input.card,
    }
    if (ctx.startedBy !== 'owner' && ctx.startedBy !== 'silas') {
      return await refuse(ctx, at, 'not_allowed', 'Only the owner or Silas moves a board.', 409)
    }
    const view = (await readStored(ctx))?.view ?? emptyView()
    const scope = scopeProblem(view, BOARD_SCOPE)
    if (scope !== null) return await refuse(ctx, at, 'needs_scope', scope, 409)
    const p = await planCard(ctx, view, input)
    if ('refused' in p) return await refuse(ctx, at, p.refused, p.message, p.status)

    await makeWrites(ctx, http, { repo: p.row.repo, number: p.card.number }, p.plan, () =>
      rereadCards(ctx, http, p.row),
    )
    ctx.log.info({ writes: p.plan.length, kinds: p.plan.map((w) => w.kind) }, 'GitHub card moved')
    return { line: cardLine(p) }
  })
}

// --- An issue --------------------------------------------------------------------------------

interface IssuePlan {
  row: BoardRow
  issue: IssueRow
  card: CardRow
  /** The milestone it moves to, or the issue it sits after (null: first). */
  milestone: { number: number; label: string } | null
  after: IssueRow | null | undefined
  plan: Write[]
}

async function planIssue(
  ctx: PluginContext,
  input: z.output<typeof moveIssue.input>,
): Promise<Checked<IssuePlan>> {
  const row = await boardRow(ctx, input.repo)
  if (row === null) {
    return refusedWith('unknown_repo', 'That repository has no board as last read.', 404)
  }
  const issues = await issueRows(ctx, row.repo)
  const issue = issues.find((i) => i.number === input.issue)
  const cards = await cardRows(ctx, row.repo)
  const card = cards.find((c) => c.number === issue?.card)
  if (issue === undefined || card === undefined) {
    return refusedWith(
      'unknown_issue',
      "That issue isn't one github_board listed: read its milestone first.",
      404,
    )
  }
  if (input.milestone !== undefined && input.after !== undefined) {
    return refusedWith('one_at_a_time', 'Give a milestone or a place, not both.', 422)
  }
  const lanes = lanesOf(row)
  const isDone = (c: CardRow | undefined) =>
    c !== undefined && lanes.some((l) => l.done && l.id === c.lane)
  if (isDone(card)) {
    return refusedWith('done_lane', "An issue under a card in Done stays: it's finished.", 409)
  }
  const plan: Write[] = []
  if (input.milestone !== undefined) {
    const to = milestonesOfRow(row).find((m) => m.number === input.milestone)
    if (to === undefined) {
      return refusedWith(
        'unknown_milestone',
        "That isn't an open milestone of this repository as last read.",
        404,
      )
    }
    if (isDone(cards.find((c) => c.milestone === to.number))) {
      return refusedWith(
        'done_lane',
        'Nothing moves to Done: a milestone gets there by closing.',
        409,
      )
    }
    if (issue.milestone === to.number) {
      return refusedWith('nothing_to_change', 'That issue is in that milestone already.', 422)
    }
    plan.push({
      kind: 'issue-milestone',
      repo: row.repo,
      issue: issue.number,
      milestone: to.number,
    })
    return {
      row,
      issue,
      card,
      milestone: { number: to.number, label: to.code ?? to.title },
      after: undefined,
      plan,
    }
  }
  if (input.after === undefined) {
    return refusedWith('nothing_to_change', 'Give a milestone or a place to move it to.', 422)
  }
  if (input.after === issue.number) {
    return refusedWith('bad_after', "An issue can't sit after itself.", 422)
  }
  const siblings = issues.filter((i) => i.card === issue.card)
  const others = siblings.filter((i) => i.number !== issue.number)
  const after = input.after === null ? null : others.find((i) => i.number === input.after)
  if (after === undefined) {
    return refusedWith('bad_after', 'The issue to sit after must be under the same milestone.', 422)
  }
  const before = siblings[siblings.indexOf(issue) - 1] ?? null
  const first = others[0]
  if ((before?.number ?? null) === (after?.number ?? null) || first === undefined) {
    return refusedWith('nothing_to_change', 'That issue already sits there.', 422)
  }
  plan.push({
    kind: 'issue-place',
    repo: row.repo,
    card: card.number,
    issue: issue.issueId,
    place: after === null ? { before: first.issueId } : { after: after.issueId },
  })
  return { row, issue, card, milestone: null, after, plan }
}

function issueLine(p: IssuePlan): string {
  const label = `#${String(p.issue.number)}`
  if (p.milestone !== null) return `${label} now sits in ${p.milestone.label}.`
  const under = p.card.code ?? p.card.title
  if (p.after === null || p.after === undefined) return `${label} now sits first in ${under}.`
  return `${label} now sits after #${String(p.after.number)} in ${under}.`
}

/** Moves one issue: to another open milestone, or to another place under its card. */
export function runIssueMove(
  ctx: PluginContext,
  http: Fetch,
  input: z.output<typeof moveIssue.input>,
): Promise<Moved> {
  return oneAtATime(http, async () => {
    const at = {
      kind: (input.milestone === undefined ? 'issue-place' : 'issue-milestone') as Kind,
      repo: input.repo,
      number: input.issue,
    }
    if (ctx.startedBy !== 'owner' && ctx.startedBy !== 'silas') {
      return await refuse(ctx, at, 'not_allowed', 'Only the owner or Silas moves a board.', 409)
    }
    const view = (await readStored(ctx))?.view ?? emptyView()
    const scope = scopeProblem(view, ISSUE_SCOPE)
    if (scope !== null) return await refuse(ctx, at, 'needs_scope', scope, 409)
    const p = await planIssue(ctx, input)
    if ('refused' in p) return await refuse(ctx, at, p.refused, p.message, p.status)

    await makeWrites(ctx, http, { repo: p.row.repo, number: p.issue.number }, p.plan, async () => {
      await rereadCards(ctx, http, p.row)
      await readCardIssues(ctx, http, p.row.repo, p.card.number)
    })
    ctx.log.info({ writes: p.plan.length, kinds: p.plan.map((w) => w.kind) }, 'GitHub issue moved')
    return { line: issueLine(p) }
  })
}

// --- The Run prompt's lines ------------------------------------------------------------------
// What a held move would do, in the board's words ("Move O12 above O9 on alpha's board"), from
// the stored board only: one line, no markup, null when the input names something not read.

/** The longest a Run line is: one line, well inside core's limit for a portal's line. */
const RUN_LINE_CHARS = 160
/** A name from GitHub or the owner in a line: no control characters, markup or line breaks. */
const plain = (s: string): string =>
  s
    .replace(/[\p{Cc}<>`*]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
const runLine = (s: string): string => {
  const one = plain(s)
  return one.length <= RUN_LINE_CHARS ? one : `${one.slice(0, RUN_LINE_CHARS - 1)}…`
}
/** A card or milestone by its code ("O12"), else its name cut short. */
const nameOf = (c: { code: string | null; title: string }): string => {
  const title = plain(c.title).slice(0, 40)
  return c.code ?? (title === '' ? 'a milestone' : title)
}
const shortName = (repo: string): string => repo.split('/')[1] ?? repo

/** The Run prompt's line for a card move, from the stored board; null when it names nothing read. */
export const describeCardMove: ActionDescribe<typeof moveCard.input> = async (input, ctx) => {
  const row = await boardRow(ctx, input.repo)
  if (row === null) return null
  const cards = await cardRows(ctx, row.repo)
  const card = cards.find((c) => c.number === input.card)
  if (card === undefined) return null
  const lanes = lanesOf(row)
  let target = card.lane
  let toLane: string | null = null
  if (input.lane !== undefined) {
    const named = input.lane
    const lane = lanes.find((l) => l.id === named || same(l.name.trim(), named.trim()))
    if (lane === undefined) return null
    target = lane.id
    if (lane.id !== card.lane) toLane = lane.name
  }
  const laneName = lanes.find((l) => l.id === target)?.name ?? 'its lane'
  const inLane = cards.filter((c) => c.lane === target && c.number !== card.number)
  const parts: string[] = []
  if (input.after === null) {
    parts.push(`to the top of ${laneName}`)
  } else {
    if (toLane !== null) parts.push(`to ${toLane}`)
    if (input.after !== undefined) {
      const at = inLane.findIndex((c) => c.number === input.after)
      const after = inLane[at]
      if (after === undefined) return null
      const next = inLane[at + 1]
      parts.push(next === undefined ? `below ${nameOf(after)}` : `above ${nameOf(next)}`)
    }
  }
  if (parts.length === 0) return null
  return runLine(`Move ${nameOf(card)} ${parts.join(', ')} on ${shortName(row.repo)}'s board`)
}

/** The Run prompt's line for an issue move, from the stored board; null when it names nothing read. */
export const describeIssueMove: ActionDescribe<typeof moveIssue.input> = async (input, ctx) => {
  const row = await boardRow(ctx, input.repo)
  if (row === null) return null
  const issues = await issueRows(ctx, row.repo)
  const issue = issues.find((i) => i.number === input.issue)
  if (issue === undefined) return null
  const label = `#${String(issue.number)}`
  if (input.milestone !== undefined) {
    const to = milestonesOfRow(row).find((m) => m.number === input.milestone)
    return to === undefined ? null : runLine(`Move ${label} to ${nameOf(to)}`)
  }
  const card = (await cardRows(ctx, row.repo)).find((c) => c.number === issue.card)
  if (card === undefined || input.after === undefined) return null
  const under = nameOf(card)
  if (input.after === null) return runLine(`Move ${label} to the top of ${under}`)
  const others = issues.filter((i) => i.card === issue.card && i.number !== issue.number)
  const at = others.findIndex((i) => i.number === input.after)
  if (at < 0) return null
  const next = others[at + 1]
  return runLine(
    next === undefined
      ? `Move ${label} below #${String(input.after)} in ${under}`
      : `Move ${label} above #${String(next.number)} in ${under}`,
  )
}
