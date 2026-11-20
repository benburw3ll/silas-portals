// Claude's weekly read of body change (#942): a week's newest check-in photos against
// earlier check-ins' photos, with the weeks in numbers, through ctx.ai like "Judge me".
import type { PluginContext } from '@silas/sdk'
import type { ProgressReadT, ProgressT } from '../contract.ts'

export interface BodyReadArgs {
  /** The Monday that starts the week read. */
  weekOf: string
  /** The check-in whose photos are "now": the week's newest with photos, by index. */
  now: number
  /** Earlier check-ins with photos to compare against, by index, newest first (at most 2). */
  earlier: number[]
  /** The numbers up to that week. */
  progress: ProgressT
}

export interface BodyReadResult {
  read: ProgressReadT
  usd: number
}

/** Reads what changed. Built by the AI lane; until then it refuses. */
export function readBodyChange(_ctx: PluginContext, _args: BodyReadArgs): Promise<BodyReadResult> {
  return Promise.reject(new Error('physique: the body-change read is not built yet'))
}
