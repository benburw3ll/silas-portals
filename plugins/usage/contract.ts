// The usage plugin's public contract. The widget, the assistant and HTTP callers all see the
// same status: plan limits left for Codex and Claude, and Claude API spend against the caps.
import { defineAction, defineEvent } from '@silas/sdk'
import { z } from 'zod'

const Window = z.object({
  /** Percent of the window left, rounded as v0.1 rounds it. */
  leftPct: z.int().min(0).max(100),
  resetsAt: z.iso.datetime(),
})

const PlanLimits = z.object({
  /** The rolling 5-hour window. */
  fiveHour: Window.nullable(),
  weekly: Window.nullable(),
})

export const UsageStatus = z.object({
  at: z.iso.datetime(),
  /** From the newest Codex session logs. */
  codex: PlanLimits,
  /** From claude-limits.json in the data home, which Claude Code and the desktop app keep current. */
  claude: PlanLimits.extend({
    updatedAt: z.iso.datetime().nullable(),
    /** The file is more than 6 hours old. */
    stale: z.boolean(),
  }),
  api: z.object({
    /** What is left of the tightest cap (daily, monthly, total if set), to one decimal. */
    leftPct: z.number().min(0).max(100),
    today: z.number().nonnegative(),
    month: z.number().nonnegative(),
    total: z.number().nonnegative(),
    todayCalls: z.int().nonnegative(),
    caps: z.object({
      dailyUsd: z.number(),
      monthlyUsd: z.number(),
      /** null: no total cap. */
      totalUsd: z.number().nullable(),
      warnPct: z.number(),
    }),
    /** Which cap stops AI calls, when one does. */
    blockedBy: z.enum(['daily', 'monthly', 'total']).nullable(),
    /** Which cap the spend has passed the warning share of, when no cap blocks yet. */
    near: z.enum(['daily', 'monthly']).nullable(),
  }),
})
export type UsageStatus = z.output<typeof UsageStatus>
export type PlanWindow = z.output<typeof Window>

export const status = defineAction({
  name: 'usage.status',
  description:
    'How much is left of the Claude and Codex plan limits (5-hour and weekly windows, with reset times) and of the Claude API budget (daily and monthly caps, and the total cap if one is set).',
  input: z.object({}),
  output: UsageStatus,
})

export const updated = defineEvent({
  topic: 'usage.updated',
  description: 'The latest usage status, sent every minute.',
  payload: UsageStatus,
})

export const windowReset = defineEvent({
  topic: 'usage.windowReset',
  description:
    'Sent once when a Claude or Codex plan window resets, a minute or so after its reset time, so the full window is free again.',
  payload: z.object({
    tool: z.enum(['claude', 'codex']),
    window: z.enum(['fiveHour', 'weekly']),
    /** The reset time the window had. */
    at: z.iso.datetime(),
  }),
  retain: false,
})
