// The AI budget for hunts (finance lane): what each plan costs at most, and whether it fits in
// what the home's caps leave today. Read only: the caps are the owner's (AGENTS.md rule 3).
import type { AiUsageStatus } from '@silas/sdk'
import type { Budget, Depth } from '../contract.ts'

const todo = (what: string): never => {
  throw new Error(`deals: ${what} is not built yet`)
}

/** The most a hunt of this depth can cost, in US dollars, search fees included. */
export const huntCeilingUsd = (_depth: Depth, _generics: boolean): number => todo('huntCeilingUsd')

/** The most reading one receipt or one product photo can cost. */
export const RECEIPT_CEILING_USD = 0.02
export const IDENTIFY_CEILING_USD = 0.01

/** What Deals spent today and has left, from ctx.ai.usage(). */
export const budgetOf = (_usage: AiUsageStatus): Budget => todo('budgetOf')

/**
 * Whether a call of `usd` fits now. A hunt the portal starts by itself (the sweep) keeps half of
 * what is left for the owner's own asks.
 */
export const fits = (
  _usage: AiUsageStatus,
  _usd: number,
  _opts: { sweep: boolean },
): { ok: true } | { ok: false; reason: string } => todo('fits')
