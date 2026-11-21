// Where AI spend is recorded and summed, behind one interface (ADR-0008). Core's own table is the
// only ledger; v0.1's spend came in once through `cli ai import-ledger` (legacy-import.ts).
import type { AiUsage } from '@silas/sdk'
import { count, eq, like, sql } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { aiUsage } from '../db/schema/core.ts'
import { dayKey } from '../time.ts'

export interface UsageEntry {
  at: Date
  /** "core:<plugin>" for core's calls; lines imported from v0.1 keep their own names. */
  source: string
  model: string
  usage: AiUsage
  usd: number
  /** Claude's stop reason, or "aborted" / "failed" for a call that ended without one. */
  stop: string
  /** The usage is the worst case, because the call ended before Claude reported it. */
  estimated: boolean
  /** What the call was for, such as "route" (#140); absent when the caller doesn't say. */
  feature?: string
}

export interface Spend {
  /** US dollars spent on the owner's current calendar day. */
  today: number
  month: number
  total: number
  calls: number
  todayCalls: number
  todayBySource: Record<string, number>
}

/** One caller and feature's spend in a month. */
export interface FeatureSpend {
  source: string
  feature: string | null
  usd: number
  calls: number
}

export interface Ledger {
  readonly kind: 'core'
  spend(now: Date, timeZone: string): Promise<Spend>
  record(entry: UsageEntry, timeZone: string): Promise<void>
}

export const coreSource = (pluginId: string): string => `core:${pluginId}`

/** Core's own ledger: the ai_usage table. */
export class SqliteLedger implements Ledger {
  readonly kind = 'core'
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async spend(now: Date, timeZone: string): Promise<Spend> {
    const orm = this.#db.orm
    const today = dayKey(now, timeZone)
    const usd = sql<number>`coalesce(sum(${aiUsage.usd}), 0)`.mapWith(Number)
    const [all] = await orm.select({ usd, calls: count() }).from(aiUsage)
    const [month] = await orm
      .select({ usd })
      .from(aiUsage)
      .where(like(aiUsage.day, `${today.slice(0, 7)}-%`))
    const bySource = await orm
      .select({ source: aiUsage.source, usd, calls: count() })
      .from(aiUsage)
      .where(eq(aiUsage.day, today))
      .groupBy(aiUsage.source)
    return {
      today: bySource.reduce((sum, r) => sum + r.usd, 0),
      month: month?.usd ?? 0,
      total: all?.usd ?? 0,
      calls: all?.calls ?? 0,
      todayCalls: bySource.reduce((n, r) => n + r.calls, 0),
      todayBySource: Object.fromEntries(bySource.map((r) => [r.source, r.usd])),
    }
  }

  /**
   * One month's spend by what paid for it (`cli ai spend`): each caller and feature, most first.
   * A row with no feature is a call made before features were kept, or one that named none.
   */
  async byFeature(month: string): Promise<FeatureSpend[]> {
    const usd = sql<number>`coalesce(sum(${aiUsage.usd}), 0)`.mapWith(Number)
    const rows = await this.#db.orm
      .select({ source: aiUsage.source, feature: aiUsage.feature, usd, calls: count() })
      .from(aiUsage)
      .where(like(aiUsage.day, `${month}-%`))
      .groupBy(aiUsage.source, aiUsage.feature)
    return rows.sort((a, b) => b.usd - a.usd || a.source.localeCompare(b.source))
  }

  async record(e: UsageEntry, timeZone: string): Promise<void> {
    await this.#db.orm.insert(aiUsage).values({
      at: e.at.toISOString(),
      day: dayKey(e.at, timeZone),
      source: e.source,
      model: e.model,
      ...e.usage,
      usd: e.usd,
      stop: e.stop,
      estimated: e.estimated,
      feature: e.feature ?? null,
    })
  }
}
