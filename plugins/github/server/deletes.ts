// The board's deletes (ADR-0072, #1309). Delete issue closes an open issue as not planned, clears
// its milestone, then takes it off its card, so GitHub's own count of the card's issues no longer
// holds it. Delete milestone closes its open issues as not planned, deletes the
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
import {
  inRepo,
  issueAtOf,
  issuesAtOf,
  MILESTONE_PAGE,
  milestoneThere,
  openIssuesOf,
  type IssueAt,
} from './board-api.ts'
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
import { boardIssues, boards as boardsTable, summaries, writes as writesTable } from './schema.ts'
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

/** Whether a Delete issue press closed this issue: a done `issue-close` row, kept 30 days. */
async function deletedHere(ctx: PluginContext, repo: string, number: number): Promise<boolean> {
  const rows = await ctx.db
    .select({ id: writesTable.id })
    .from(writesTable)
    .where(
      and(
        eq(writesTable.repo, repo),
        eq(writesTable.number, number),
        eq(writesTable.kind, 'issue-close'),
        eq(writesTable.outcome, 'done'),
      ),
    )
    .limit(1)
  return rows.length > 0
}

/** "a", "a and b", "a, b and c". */
const listed = (parts: readonly string[]): string =>
  parts.length <= 1
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1] ?? ''}`

/**
 * Delete issue: one issue the board listed, of this repository. Open: closed as not planned with
 * its milestone cleared, then taken off its card when GitHub still shows it under the card the
 * board names (that link alone, the parent and the issue both this repository's). Already off its
 * card on GitHub: closed alone. Closed as not planned by an earlier press whose second step GitHub
 * refused, and still under the card: taken off it, so a second press finishes.
 */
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
    const stored = (await issueRows(ctx, row.repo)).find((i) => i.number === input.issue)
    const card = (await cardRows(ctx, row.repo)).find((c) => c.number === stored?.card)
    const unknown = "That issue isn't one of this repository's the board listed under a card."
    if (stored === undefined || card === undefined) {
      return await refuse(ctx, at, 'unknown_issue', unknown, 404)
    }
    // GitHub's own answer now: the same issue, in this repository, under the card or on its own.
    const same = (i: IssueAt) =>
      i.number === stored.number && i.id === stored.issueId && inRepo(i.repositoryUrl, row.repo)
    const client = await freshClient(ctx, http)
    const under = (await readNow(ctx, () => issuesAtOf(client, row.repo, card.number))).find(same)
    const alone =
      under === undefined
        ? await readNow(ctx, () => issueAtOf(client, row.repo, stored.number))
        : null
    const issue = under ?? (alone !== null && same(alone) ? alone : undefined)
    if (issue === undefined) return await refuse(ctx, at, 'unknown_issue', unknown, 404)

    const close: Step = {
      write: { kind: 'issue-close', repo: row.repo, issue: issue.number },
      number: issue.number,
    }
    const unlink: Step = {
      write: { kind: 'issue-unlink', repo: row.repo, card: card.number, issue: issue.id },
      number: issue.number,
    }
    let steps: Step[]
    if (issue.open) steps = under === undefined ? [close] : [close, unlink]
    else if (
      under !== undefined &&
      issue.stateReason === 'not_planned' &&
      (await deletedHere(ctx, row.repo, issue.number))
    ) {
      steps = [unlink]
    } else {
      return await refuse(ctx, at, 'already_closed', 'That issue is closed already.', 409)
    }

    const got = await runSteps(ctx, http, row.repo, steps, (step) =>
      step.write.kind === 'issue-close' ? [dropSummary(ctx, row.repo, issue.number)] : [],
    )
    const label = `#${String(issue.number)}`
    const closed = steps[0] === close && got.done > 0 ? 1 : 0
    const onCard = steps.includes(unlink) && got.done < steps.length
    if (got.done === 0) {
      const why = got.stopped ?? ''
      throw new ActionError(
        'github_failed',
        steps[0] === close
          ? `The issue wasn't deleted: ${why}`
          : `${label} is closed as not planned but still on its card, so it still counts: ${why} Press Delete issue again, or take it off the card on GitHub.`,
        503,
      )
    }
    // Still on its card: its card's issues aren't read again here. The panel's next read stores it
    // as dropped (closed as not planned), which no delete names, so the line points at GitHub.
    await afterMove(ctx, async () => {
      await rereadCards(ctx, http, row)
      if (!onCard) await readCardIssues(ctx, http, row.repo, card.number)
    })
    ctx.log.info(
      { kinds: steps.slice(0, got.done).map((s) => s.write.kind), card: card.number, onCard },
      'GitHub issue deleted',
    )
    const from = milestonesOfRow(row).find((m) => m.number === issue.milestone)
    const done = [
      ...(closed === 1 ? ['closed as not planned'] : []),
      ...(closed === 1 && from !== undefined ? [`out of ${from.code ?? from.title}`] : []),
      ...(steps.includes(unlink) && !onCard ? ['off its card'] : []),
    ]
    const line = onCard
      ? `${label} is ${listed(done)}, but still on its card, so it still counts: ${got.stopped ?? ''} Take it off the card on GitHub.`
      : `${label} is ${listed(done)}.`
    return { closed, onCard, line: cut(line, LINE_CHARS) }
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
