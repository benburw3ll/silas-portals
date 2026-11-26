// The portal's moves on a board (ADR-0067): a card's lane and place, an issue's milestone and
// place. Each checks what it names against what the portal last read, refuses anything else
// before any request, makes its one or two writes through writes.ts, records them in
// github_writes, and reads the board again. Only the owner's press or Silas's tool moves
// anything (ctx.startedBy).
import { ActionError, type ActionDescribe, type PluginContext } from '@silas/sdk'
import type { z } from 'zod'
import type { moveCard, moveIssue, Moved } from '../contract.ts'
import type { Fetch } from './api.ts'

const notBuilt = (): never => {
  throw new ActionError('not_built', 'The board takes no moves yet.', 503)
}

/** Moves one milestone card: its lane, its place, or both. */
export const runCardMove: (
  ctx: PluginContext,
  http: Fetch,
  input: z.output<typeof moveCard.input>,
) => Promise<Moved> = () => Promise.resolve(notBuilt())

/** Moves one issue: to another open milestone, or to another place under its card. */
export const runIssueMove: (
  ctx: PluginContext,
  http: Fetch,
  input: z.output<typeof moveIssue.input>,
) => Promise<Moved> = () => Promise.resolve(notBuilt())

/** The Run prompt's line for a card move, from the stored board; null when it names nothing read. */
export const describeCardMove: ActionDescribe<typeof moveCard.input> = () => null

/** The Run prompt's line for an issue move, from the stored board; null when it names nothing read. */
export const describeIssueMove: ActionDescribe<typeof moveIssue.input> = () => null
