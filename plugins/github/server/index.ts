// GitHub on the server. github.poll looks at GitHub's REST API every minute (every five while
// fewer than 300 calls are left this hour) with the owner's token: the watched repositories'
// open pull requests and their checks, the ones merged in the last day, and the self-hosted
// runners. The snapshot lives in the database only (ADR-0013); github.status reads it back
// without the network. Logs carry counts, statuses and durations, never the token.
import { defineJob, definePlugin, implement, NotSetUpError, type PluginContext } from '@silas/sdk'
import {
  board,
  boards,
  boardsUpdated,
  checksFailed,
  deleteIssue,
  deleteMilestone,
  issueSummaries,
  moveCard,
  moveIssue,
  pullMerged,
  refresh,
  refreshBoards,
  runners,
  runnersChanged,
  setSettings,
  status,
  summarizeIssues,
  updated,
  type Snapshot,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { TOKEN_SECRET, type Fetch } from './api.ts'
import { boardTerms, readBoard, readBoards, readBoardsNow, rereadBoards } from './boards.ts'
import { runIssueDelete, runMilestoneDelete } from './deletes.ts'
import { dailyLine, githubStatus, glance, SETUP_STEP } from './knows.ts'
import { look } from './look.ts'
import {
  describeCardMove,
  describeIssueMove,
  pruneWrites,
  runCardMove,
  runIssueMove,
} from './moves.ts'
import { readRunners } from './runners.ts'
import {
  boardAccess,
  emptyView,
  readBoardsState,
  readSettings,
  readStored,
  saveSettings,
  type Stored,
} from './store.ts'
import { readSummaries, summarizeCard } from './summaries.ts'

/** Below this many calls left this hour, the poll looks only every PACED_MS. */
const FEW_CALLS = 300
const PACED_MS = 5 * 60_000
/** A minute's poll may come a little early: a look this close to PACED_MS ago counts as due. */
const EARLY_MS = 30_000

/** Whether the poll should leave GitHub alone this minute, to spare the hourly limit. */
export function paced(stored: Stored | null, now: Date): boolean {
  const left = stored?.view.callsLeft ?? null
  const at = stored?.lookedAt ?? null
  if (left === null || left >= FEW_CALLS || at === null) return false
  return now.getTime() - Date.parse(at) < PACED_MS - EARLY_MS
}

/** The stored snapshot with the settings. */
async function view(ctx: PluginContext): Promise<Snapshot> {
  const stored = await readStored(ctx)
  return { ...(stored?.view ?? emptyView()), settings: await readSettings(ctx) }
}

/** Without a token every action asks for one: the body shows it as its needs-setup line (#206). */
async function needToken(ctx: PluginContext): Promise<void> {
  if (!(await ctx.secrets.has(TOKEN_SECRET))) throw new NotSetUpError(SETUP_STEP)
}

/** The repositories as chosen, each once (GitHub's names ignore case), in the owner's order. */
function distinct(repos: readonly string[]): string[] {
  const seen = new Set<string>()
  return repos.filter((r) => {
    const key = r.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function githubPlugin(opts: { fetch?: Fetch } = {}) {
  const http: Fetch = opts.fetch ?? ((input, init) => fetch(input, init))
  /** One look at a time: a refresh during the poll's look waits for that look. */
  let inflight: Promise<void> | null = null

  const lookNow = (ctx: PluginContext, opts: { recheckToken?: boolean } = {}): Promise<void> => {
    inflight ??= look(ctx, http, opts).finally(() => {
      inflight = null
    })
    return inflight
  }

  /** A look that starts after any running one, so it sees what was just saved. */
  const lookAfresh = async (
    ctx: PluginContext,
    opts: { recheckToken?: boolean } = {},
  ): Promise<void> => {
    if (inflight !== null) await inflight.catch(() => undefined)
    await lookNow(ctx, opts)
  }

  /**
   * "Look again now": while the stored token can't read boards, it asks for the token afresh
   * (no ETag), so a scope the owner just added shows at once.
   */
  const lookAgain = async (ctx: PluginContext): Promise<void> => {
    const access = boardAccess((await readStored(ctx))?.view ?? emptyView())
    if (access === 'ready') await lookNow(ctx)
    else await lookAfresh(ctx, { recheckToken: true })
  }

  return definePlugin({
    manifest,
    knows: { dailyLine },
    status: githubStatus,
    glance,
    terms: boardTerms,
    actions: [
      implement(status, async (_input, ctx) => {
        await needToken(ctx)
        return await view(ctx)
      }),

      implement(refresh, async (_input, ctx) => {
        await needToken(ctx)
        await lookAgain(ctx)
        return await view(ctx)
      }),

      // The runners one by one: names and states as the look kept them, and a busy one's job
      // read from GitHub now (runners.ts). Never on the poll.
      implement(runners, async (_input, ctx) => {
        await needToken(ctx)
        return await readRunners(ctx, http)
      }),

      implement(setSettings, async (input, ctx) => {
        await needToken(ctx)
        const before = await readSettings(ctx)
        // A board word left out stays as it is.
        const next = {
          repos: distinct(input.repos),
          cardLabel: input.cardLabel ?? before.cardLabel,
          laneField: input.laneField ?? before.laneField,
          waitingStatus: input.waitingStatus ?? before.waitingStatus,
        }
        await saveSettings(ctx, next)
        await lookAfresh(ctx)
        const words = (s: typeof next) => [s.cardLabel, s.laneField, s.waitingStatus].join('\n')
        if (words(next) !== words(before)) await rereadBoards(ctx, http)
        return await view(ctx)
      }),

      // The board (O38). The reads answer from the portal's tables; only refreshBoards and the
      // job ask GitHub. The moves are the portal's only writes to GitHub (ADR-0067).
      implement(boards, async (input, ctx) => {
        await needToken(ctx)
        return await readBoards(ctx, input)
      }),

      implement(board, async (input, ctx) => {
        await needToken(ctx)
        return await readBoard(ctx, http, input)
      }),

      implement(refreshBoards, async (_input, ctx) => {
        await needToken(ctx)
        // "Check again" after a set-up step: a token that couldn't read boards is asked afresh.
        if (boardAccess((await readStored(ctx))?.view ?? emptyView()) !== 'ready') {
          await lookAgain(ctx)
        }
        await readBoardsNow(ctx, http)
        return await readBoards(ctx, { done: true })
      }),

      implement(
        moveCard,
        async (input, ctx) => {
          await needToken(ctx)
          return await runCardMove(ctx, http, input)
        },
        { describe: describeCardMove },
      ),

      implement(
        moveIssue,
        async (input, ctx) => {
          await needToken(ctx)
          return await runIssueMove(ctx, http, input)
        },
        { describe: describeIssueMove },
      ),

      // The deletes (#1309, ADR-0072): the owner's press in the body alone.
      implement(deleteIssue, async (input, ctx) => {
        await needToken(ctx)
        return await runIssueDelete(ctx, http, input)
      }),

      implement(deleteMilestone, async (input, ctx) => {
        await needToken(ctx)
        return await runMilestoneDelete(ctx, http, input)
      }),

      // The issues' summaries (#1308): the panel's alone. Only the owner's press asks AI.
      implement(issueSummaries, async (input, ctx) => {
        await needToken(ctx)
        return await readSummaries(ctx, input)
      }),

      implement(summarizeIssues, async (input, ctx) => {
        await needToken(ctx)
        return await summarizeCard(ctx, http, input)
      }),
    ],
    events: [updated, checksFailed, pullMerged, runnersChanged, boardsUpdated],
    jobs: [
      defineJob({
        name: 'github.poll',
        description:
          'Looks at GitHub: the watched repositories’ pull requests, their checks and the runners. Every minute, or every five while fewer than 300 calls are left this hour.',
        schedule: '* * * * *',
        catchUp: false,
        quiet: true,
        run: async (ctx) => {
          if (!(await ctx.secrets.has(TOKEN_SECRET))) return
          const stored = await readStored(ctx)
          if (paced(stored, ctx.now())) {
            ctx.log.debug({ callsLeft: stored?.view.callsLeft ?? null }, 'GitHub look paced')
            return
          }
          await lookNow(ctx)
          // The first board read comes once the token can read boards, not a quarter hour later.
          const now = await readStored(ctx)
          if (now !== null && boardAccess(now.view) === 'ready') {
            const boards = await readBoardsState(ctx)
            if (boards.at === null && boards.error === null) await readBoardsNow(ctx, http)
          }
        },
      }),
      defineJob({
        name: 'github.boards',
        description:
          'Reads every repository’s board from the owner’s GitHub Projects: lanes, milestone cards and their order. Every 15 minutes; it leaves GitHub alone while few calls are left this hour.',
        schedule: '*/15 * * * *',
        catchUp: false,
        quiet: true,
        run: async (ctx) => {
          if (!(await ctx.secrets.has(TOKEN_SECRET))) return
          await pruneWrites(ctx)
          if (paced(await readStored(ctx), ctx.now())) return
          await readBoardsNow(ctx, http)
        },
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default githubPlugin()
