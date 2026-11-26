// The boards on the server (O38, ADR-0067): every repository that has a board on one of the
// owner's GitHub Projects, read into the portal's own tables, and read back from them. Only
// readBoardsNow and a milestone's issues in readBoard ask GitHub; everything else answers from
// the tables. Nothing here writes to GitHub: the moves are in moves.ts.
import { ActionError, type PluginContext, type PortalTerms } from '@silas/sdk'
import type { z } from 'zod'
import type { board, boards, Boards, BoardView } from '../contract.ts'
import type { Fetch } from './api.ts'

const notBuilt = (): never => {
  throw new ActionError('not_built', 'The boards are not read yet.', 503)
}

/** Every board as last read, from the tables; `done` adds the Done lane's cards. */
export const readBoards: (
  ctx: PluginContext,
  input: z.output<typeof boards.input>,
) => Promise<Boards> = () => Promise.resolve(notBuilt())

/**
 * One repository's board from the tables. With a milestone, its card alone and its issues, which
 * are read from GitHub (one page) and kept as the issues a move may name.
 */
export const readBoard: (
  ctx: PluginContext,
  http: Fetch,
  input: z.output<typeof board.input>,
) => Promise<BoardView> = () => Promise.resolve(notBuilt())

/** Reads every board from GitHub into the tables and sends github.boardsUpdated. */
export const readBoardsNow: (ctx: PluginContext, http: Fetch) => Promise<void> = () =>
  Promise.resolve()

/** The boards' repository short names, as hints for routing a message (ADR-0063 decision 2). */
export const boardTerms: PortalTerms = () => []
