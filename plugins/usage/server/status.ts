import type { AiUsageStatus, PluginContext } from '@silas/sdk'
import { join } from 'node:path'
import type { UsageStatus } from '../contract.ts'
import { readClaudeLimits, readCodexLimits, roundHalfEven } from './limits.ts'

export interface UsageSources {
  /** Codex's session logs: $CODEX_HOME\sessions, by default ~\.codex\sessions. */
  codexSessions: string
}

/** Written by the Claude statusline (apps/core/src/tools/claude-statusline.ts). */
const claudeLimitsFile = (dataHome: string) => join(dataHome, 'claude-limits.json')

/**
 * What is left of the tightest cap (a total cap only if the home has one), which cap blocks calls
 * at zero, and which cap the spend has passed the warning share of.
 */
export function apiBudget(u: AiUsageStatus): UsageStatus['api'] {
  const { dailyUsd, monthlyUsd, totalUsd, warnPct } = u.caps
  const left = (spent: number, cap: number) => (cap > 0 ? (100 * (cap - spent)) / cap : 0)
  const leftPct = roundHalfEven(
    Math.max(
      0,
      Math.min(
        left(u.today, dailyUsd),
        left(u.month, monthlyUsd),
        totalUsd === null ? Infinity : left(u.total, totalUsd),
      ),
    ),
    1,
  )
  const blockedBy =
    leftPct >= 1
      ? null
      : totalUsd !== null && u.total >= totalUsd
        ? 'total'
        : u.month >= monthlyUsd
          ? 'monthly'
          : 'daily'
  const near = (spent: number, cap: number) => cap > 0 && spent >= (cap * warnPct) / 100
  return {
    leftPct: Math.min(100, leftPct),
    today: u.today,
    month: u.month,
    total: u.total,
    todayCalls: u.todayCalls,
    caps: { dailyUsd, monthlyUsd, totalUsd, warnPct },
    blockedBy,
    near:
      blockedBy !== null
        ? null
        : near(u.today, dailyUsd)
          ? 'daily'
          : near(u.month, monthlyUsd)
            ? 'monthly'
            : null,
  }
}

export async function usageStatus(ctx: PluginContext, sources: UsageSources): Promise<UsageStatus> {
  const now = ctx.now()
  const [codex, claude, ai] = await Promise.all([
    readCodexLimits(sources.codexSessions, now),
    ctx.dataHome === null
      ? { fiveHour: null, weekly: null, updatedAt: null, stale: false }
      : readClaudeLimits(claudeLimitsFile(ctx.dataHome), now),
    ctx.ai.usage(),
  ])
  return { at: now.toISOString(), codex, claude, api: apiBudget(ai) }
}
