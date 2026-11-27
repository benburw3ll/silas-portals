// The board's deletes (ADR-0072, #1309). Delete issue closes an open issue as not planned and
// clears its milestone. Delete milestone closes its open issues as not planned, deletes the
// milestone for good, then closes the card's own issue as not planned, in that order, stopping at
// the first step GitHub refuses; a second press does only what is left. The owner's press in the
// body alone (ctx.startedBy), one at a time with the moves and the board reads. Each names only
// what the portal read and checks it against GitHub's own answer for that repository first: never
// another repository's issue, a closed issue or another milestone's. The writes go through
// writes.ts by kind, a github_writes row a step, and the stored board is brought in step after.
// Nothing deletes an issue for good, and no file of a repository is touched.
// Logs carry kinds, counts and statuses only: never a title.
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { z } from 'zod'
import {
  ISSUE_SCOPE,
  type deleteIssue,
  type deleteMilestone,
  type IssueDeleted,
  type MilestoneDeleted,
} from '../contract.ts'
import { BOARD_CACHE, cut, GitHubError, gitHubClient, TOKEN_SECRET, type Fetch } from './api.ts'
import { inRepo, issuesAtOf, MILESTONE_PAGE, milestoneThere, openIssuesOf } from './board-api.ts'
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
  type BoardRow,
  type CardRow,
} from './boards.ts'
import { afterMove, recordWrites, refuse, scopeProblem, type Kind } from './moves.ts'
import { boardIssues, boards as boardsTable, summaries } from './schema.ts'
import { emptyView, readStored, storeCallsLeft } from './store.ts'
import { forbidden, write, type Write } from './writes.ts'

const OWNER_ONLY = "Only the owner's press in the board deletes anything."
const LINE_CHARS = 300

/** A card or milestone by its code ("O12"), else its number. */
const labelOf = (c: Pick<CardRow, 'code' | 'number'>): string => c.code ?? `#${String(c.number)}`

/** A GitHub client for one delete's reads: no cache, and nothing it gets is stored. */
async function freshClient(ctx: PluginContext, http: Fetch) {
  const token = (await ctx.secrets.get(TOKEN_SECRET))?.trim() ?? ''
  return gitHubClient(ctx, http, token, new Map(), BOARD_CACHE)
}

/** A read before any write, its failure in GitHub's plain words. */
async function readNow<T>(ctx: PluginContext, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (err) {
    if (ctx.signal.aborted) throw err
    const status = err instanceof GitHubError ? err.status : 0
    throw new ActionError('github_failed', plainError(err), status === 429 ? 429 : 503)
  }
}

/** Why a write stopped, in plain words: a 403 says the token may not do this on the repository. */
const stoppedBy = (err: unknown, repo: string): string =>
  forbidden(err) ? `The token may not do this on ${repo}.` : plainError(err)

interface Step {
  write: Write
  /** The issue's number, or the card's for the milestone itself. */
  number: number
}

/**
 * Makes the steps in order, each recorded as it lands, with what goes with it (`also`). At the
 * first GitHub refuses, records that one and stops: answers how many landed and why it stopped.
 */
async function runSteps(
  ctx: PluginContext,
  http: Fetch,
  repo: string,
  steps: readonly Step[],
  also: (step: Step) => BatchItem<'sqlite'>[] = () => [],
): Promise<{ done: number; stopped: string | null }> {
  const token = (await ctx.secrets.get(TOKEN_SECRET))?.trim() ?? ''
  let left: number | null = null
  for (const [done, step] of steps.entries()) {
    try {
      left = (await write(ctx, http, token, step.write)) ?? left
    } catch (err) {
      const status = err instanceof GitHubError ? err.status : 0
      // Recorded before anything else: the write under way must leave its row (ADR-0067 decision 5).
      await ctx.db.batch([
        storeCallsLeft(ctx, left),
        ...recordWrites(ctx, repo, [
          { kind: step.write.kind, number: step.number, outcome: 'failed', status },
        ]),
      ])
      if (ctx.signal.aborted) throw err
      ctx.log.warn({ kind: step.write.kind, http: status, done }, 'GitHub delete stopped')
      return { done, stopped: stoppedBy(err, repo) }
    }
    await ctx.db.batch([
      ...recordWrites(ctx, repo, [
        { kind: step.write.kind, number: step.number, outcome: 'done', status: null },
      ]),
      ...also(step),
    ])
  }
  await ctx.db.batch([storeCallsLeft(ctx, left)])
  return { done: steps.length, stopped: null }
}

/** The statement that drops an issue's kept summary: it goes with the issue (ADR-0072). */
const dropSummary = (ctx: PluginContext, repo: string, number: number) =>
  ctx.db.delete(summaries).where(and(eq(summaries.repo, repo), eq(summaries.number, number)))

// --- An issue --------------------------------------------------------------------------------

/** Delete issue: one open issue the board listed, of this repository, closed as not planned. */
export function runIssueDelete(
  ctx: PluginContext,
  http: Fetch,
  input: z.output<typeof deleteIssue.input>,
): Promise<IssueDeleted> {
  return oneAtATime(http, async () => {
    const at = { kind: 'issue-close' as Kind, repo: input.repo, number: input.issue }
    if (ctx.startedBy !== 'owner') return await refuse(ctx, at, 'not_allowed', OWNER_ONLY, 409)
    const scope = scopeProblem((await readStored(ctx))?.view ?? emptyView(), ISSUE_SCOPE)
    if (scope !== null) return await refuse(ctx, at, 'needs_scope', scope, 409)
    const row = await boardRow(ctx, input.repo)
    if (row === null) {
      return await refuse(
        ctx,
        at,
        'unknown_repo',
        'That repository has no board as last read.',
        404,
      )
    }
    const listed = (await issueRows(ctx, row.repo)).find((i) => i.number === input.issue)
    const card = (await cardRows(ctx, row.repo)).find((c) => c.number === listed?.card)
    const unknown = "That issue isn't one of this repository's the board listed under a card."
    if (listed === undefined || card === undefined) {
      return await refuse(ctx, at, 'unknown_issue', unknown, 404)
    }
    // GitHub's own answer for the card now: the same issue, in this repository, and open.
    const client = await freshClient(ctx, http)
    const now = await readNow(ctx, () => issuesAtOf(client, row.repo, card.number))
    const issue = now.find(
      (i) =>
        i.number === listed.number && i.id === listed.issueId && inRepo(i.repositoryUrl, row.repo),
    )
    if (issue === undefined) return await refuse(ctx, at, 'unknown_issue', unknown, 404)
    if (!issue.open) {
      return await refuse(ctx, at, 'already_closed', 'That issue is closed already.', 409)
    }

    const step: Step = {
      write: { kind: 'issue-close', repo: row.repo, issue: issue.number },
      number: issue.number,
    }
    const got = await runSteps(ctx, http, row.repo, [step], () => [
      dropSummary(ctx, row.repo, issue.number),
    ])
    if (got.stopped !== null) {
      throw new ActionError('github_failed', `The issue wasn't deleted: ${got.stopped}`, 503)
    }
    await afterMove(ctx, async () => {
      await rereadCards(ctx, http, row)
      await readCardIssues(ctx, http, row.repo, card.number)
    })
    ctx.log.info({ kind: 'issue-close', card: card.number }, 'GitHub issue deleted')
    const from = milestonesOfRow(row).find((m) => m.number === issue.milestone)
    const out = from === undefined ? '' : ` and out of ${from.code ?? from.title}`
    return {
      closed: 1,
      line: cut(`#${String(issue.number)} is closed as not planned${out}.`, LINE_CHARS),
    }
  })
}

// --- A milestone -----------------------------------------------------------------------------

/** Brings the stored board in step after a milestone's steps: what is gone leaves the tables. */
async function afterMilestone(
  ctx: PluginContext,
  http: Fetch,
  row: BoardRow,
  card: CardRow,
  gone: { milestone: boolean; card: boolean },
): Promise<void> {
  const writes: BatchItem<'sqlite'>[] = []
  if (gone.milestone) {
    const left = milestonesOfRow(row).filter((m) => m.number !== card.milestone)
    writes.push(
      ctx.db
        .update(boardsTable)
        .set({ milestones: JSON.stringify(left), updatedAt: ctx.now().toISOString() })
        .where(eq(boardsTable.repo, row.repo)),
    )
  }
  if (gone.card) {
    writes.push(
      ctx.db
        .delete(boardIssues)
        .where(and(eq(boardIssues.repo, row.repo), eq(boardIssues.card, card.number))),
    )
  }
  const [first, ...rest] = writes
  if (first !== undefined) await ctx.db.batch([first, ...rest])
  await afterMove(ctx, async () => {
    // A card closed as not planned is off the board at this read; one that stays, its issues too.
    await rereadCards(ctx, http, row)
    if (!gone.card) await readCardIssues(ctx, http, row.repo, card.number)
  })
}

/** Delete milestone: its open issues, the milestone, then its card, stopping at a refusal. */
export function runMilestoneDelete(
  ctx: PluginContext,
  http: Fetch,
  input: z.output<typeof deleteMilestone.input>,
): Promise<MilestoneDeleted> {
  return oneAtATime(http, async () => {
    const at = { kind: 'milestone-delete' as Kind, repo: input.repo, number: input.card }
    if (ctx.startedBy !== 'owner') return await refuse(ctx, at, 'not_allowed', OWNER_ONLY, 409)
    const scope = scopeProblem((await readStored(ctx))?.view ?? emptyView(), ISSUE_SCOPE)
    if (scope !== null) return await refuse(ctx, at, 'needs_scope', scope, 409)
    const row = await boardRow(ctx, input.repo)
    if (row === null) {
      return await refuse(
        ctx,
        at,
        'unknown_repo',
        'That repository has no board as last read.',
        404,
      )
    }
    const card = (await cardRows(ctx, row.repo)).find((c) => c.number === input.card)
    if (card === undefined) {
      return await refuse(
        ctx,
        at,
        'unknown_card',
        'That card is not on this board as last read.',
        404,
      )
    }
    const milestone = card.milestone
    if (milestone === null) {
      return await refuse(
        ctx,
        at,
        'findings_card',
        'The findings card has no milestone to delete.',
        409,
      )
    }
    if (lanesOf(row).some((l) => l.done && l.id === card.lane)) {
      return await refuse(ctx, at, 'done_lane', "A card in Done stays: it's finished.", 409)
    }

    // GitHub's own answer now: is the milestone there, and which of its issues are open.
    const client = await freshClient(ctx, http)
    const there = await readNow(ctx, () => milestoneThere(client, row.repo, milestone))
    const listed = there ? await readNow(ctx, () => openIssuesOf(client, row.repo, milestone)) : []
    const open = listed.filter(
      (i) =>
        i.open &&
        !i.pull &&
        i.milestone === milestone &&
        i.number !== card.number &&
        inRepo(i.repositoryUrl, row.repo),
    )
    // More than one read holds: close these, and leave the milestone for the next press.
    const more = listed.length >= MILESTONE_PAGE
    const steps: Step[] = [
      ...open.map((i) => ({
        write: { kind: 'issue-drop' as const, repo: row.repo, issue: i.number },
        number: i.number,
      })),
      ...(more || !there
        ? []
        : [
            {
              write: { kind: 'milestone-delete' as const, repo: row.repo, milestone },
              number: card.number,
            },
          ]),
      ...(more
        ? []
        : [
            {
              write: { kind: 'issue-drop' as const, repo: row.repo, issue: card.number },
              number: card.number,
            },
          ]),
    ]
    const got = await runSteps(ctx, http, row.repo, steps, (step) =>
      step.write.kind === 'issue-drop' && step.number !== card.number
        ? [dropSummary(ctx, row.repo, step.number)]
        : [],
    )
    const landed = steps.slice(0, got.done)
    const closed = landed.filter((s) => s.number !== card.number).length
    const milestoneGone = !there || landed.some((s) => s.write.kind === 'milestone-delete')
    const cardClosed = landed.some((s) => s.write.kind === 'issue-drop' && s.number === card.number)
    if (got.done > 0 || !there) {
      await afterMilestone(ctx, http, row, card, { milestone: milestoneGone, card: cardClosed })
    }
    const finished = got.stopped === null && !more
    ctx.log.info(
      {
        card: card.number,
        closed,
        open: open.length - closed,
        milestoneGone,
        cardClosed,
        finished,
      },
      'GitHub milestone delete',
    )
    const label = labelOf(card)
    const issues = `${String(closed)} of ${String(open.length)} open issues closed as not planned`
    const line = finished
      ? `${label} is gone: ${issues}, ${there ? 'the milestone deleted' : 'the milestone was gone already'} and its card closed.`
      : got.stopped === null
        ? `${label}: ${issues}. It has more open issues than one press takes: press Delete milestone again to go on.`
        : `${label} stopped part way: ${issues}${milestoneGone ? ', the milestone deleted' : ''}. ${got.stopped} Press Delete milestone again to finish.`
    return {
      closed,
      open: open.length - closed,
      milestoneGone,
      cardClosed,
      finished,
      line: cut(line, LINE_CHARS),
    }
  })
}
