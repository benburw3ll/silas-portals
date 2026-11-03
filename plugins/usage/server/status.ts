import type { AiUsageStatus, PluginContext } from '@widgetbutler/sdk'
import { join } from 'node:path'
import type { UsageStatus } from '../contract.ts'
import { readClaudeLimits, readCodexLimits, roundHalfEven } from './limits.ts'

export interface UsageSources {
  /** Codex's session logs: $CODEX_HOME\sessions, by default ~\.codex\sessions. */
  codexSessions: string
}

/** The Claude limits file lives in v0.1's data folder until its writer moves to core. */
const claudeLimitsFile = (legacyRoot: string) => join(legacyRoot, 'data', 'claude-limits.json')

/** As v0.1 shows it: what is left of the tightest cap, and which cap blocks calls at zero. */
export function apiBudget(u: AiUsageStatus): UsageStatus['api'] {
  const { dailyUsd, monthlyUsd, totalUsd } = u.caps
  const left = (spent: number, cap: number) => (100 * (cap - spent)) / cap
  const leftPct = roundHalfEven(
    Math.max(
      0,
      Math.min(left(u.today, dailyUsd), left(u.month, monthlyUsd), left(u.total, totalUsd)),
    ),
    1,
  )
  const blockedBy =
    leftPct >= 1
      ? null
      : u.total >= totalUsd
        ? 'total'
        : u.month >= monthlyUsd
          ? 'monthly'
          : 'daily'
  return {
    leftPct: Math.min(100, leftPct),
    today: u.today,
    month: u.month,
    total: u.total,
    todayCalls: u.todayCalls,
    caps: { dailyUsd, monthlyUsd, totalUsd },
    blockedBy,
  }
}

export async function usageStatus(ctx: PluginContext, sources: UsageSources): Promise<UsageStatus> {
  const now = ctx.now()
  const [codex, claude, ai] = await Promise.all([
    readCodexLimits(sources.codexSessions, now),
    ctx.legacyRoot === null
      ? { fiveHour: null, weekly: null, updatedAt: null, stale: false }
      : readClaudeLimits(claudeLimitsFile(ctx.legacyRoot), now),
    ctx.ai.usage(),
  ])
  return { at: now.toISOString(), codex, claude, api: apiBudget(ai) }
}
