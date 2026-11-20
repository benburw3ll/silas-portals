// The widget's on-demand AI: "What am I missing?" over the patterns and notes, and "Shrink it"
// for a stuck task. Each is one capped Claude call (Haiku), only on the owner's press, never on a
// schedule. Builder 2 (smarts) owns this file; the lead wrote the signatures.
import type { PluginContext } from '@silas/sdk'
import type { Insights, Task } from '../contract.ts'

export async function latestInsights(_ctx: PluginContext): Promise<Insights | null> {
  await Promise.resolve()
  return null
}

/** Asks Claude, stores the answer in todo_insights and returns it. */
export async function askForInsights(_ctx: PluginContext): Promise<Insights> {
  await Promise.resolve()
  throw new Error('insights: not built yet')
}

/** Up to three small steps (ten minutes or less each) for a stuck task. AI only: no writes. */
export async function shrinkSteps(
  _ctx: PluginContext,
  _task: Task,
  _areaName: string | null,
): Promise<{ title: string; minutes: number }[]> {
  await Promise.resolve()
  throw new Error('shrink: not built yet')
}
