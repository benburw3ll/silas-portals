// Patterns: deterministic, no AI. What the blocks in todo_sessions and the tasks say about how the
// owner works: findings (stuck, drift, repeats, quiet, choppy, best hours), time per area and
// per hour. Builder 2 (smarts) owns this file; the lead wrote the signatures.
import type { PluginContext } from '@silas/sdk'
import type { Finding, Patterns, Settings } from '../contract.ts'

/** The patterns over the last `days` owner days, today included. */
export async function findPatterns(_ctx: PluginContext, _days: number): Promise<Patterns> {
  await Promise.resolve()
  throw new Error('patterns: not built yet')
}

/**
 * The one finding worth showing on the board now, the muted kinds left out, or null. The board
 * asks on every read, so keep it well under a second: one or two queries.
 */
export async function topFinding(
  _ctx: PluginContext,
  _settings: Settings,
): Promise<Finding | null> {
  await Promise.resolve()
  return null
}
