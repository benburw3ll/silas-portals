// Where AI spend is recorded and summed, behind one interface (ADR-0008). While v0.1 still calls
// Claude, the legacy ledger is the one that counts, so both systems share the same caps; after
// that, core's own table is the only one.
import type { AiUsage } from '@widgetbutler/sdk'
import { count, eq, like, sql } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { aiUsage } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import { dayKey } from '../time.ts'
import type { Caps } from './budget.ts'

export interface UsageEntry {
  at: Date
  /** "core:<plugin>" for core's calls. */
  source: string
  model: string
  usage: AiUsage
  usd: number
  /** Claude's stop reason, or "aborted" / "failed" for a call that ended without one. */
  stop: string
  /** The usage is the worst case, because the call ended before Claude reported it. */
  estimated: boolean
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

export interface Ledger {
  readonly kind: 'core' | 'legacy'
  spend(now: Date, timeZone: string): Promise<Spend>
  record(entry: UsageEntry, timeZone: string): Promise<void>
  /** Caps set outside core that also apply; core enforces the lower of each. */
  sharedCaps(): Promise<Partial<Caps>>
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
    })
  }

  sharedCaps(): Promise<Partial<Caps>> {
    return Promise.resolve({})
  }
}

/**
 * Sums and caps from `primary`, and records to both. A failed mirror write is logged and
 * otherwise ignored: the mirror is a detailed copy, not what the caps count.
 */
export function mirrored(primary: Ledger, mirror: Ledger, log: Logger): Ledger {
  return {
    kind: primary.kind,
    spend: (now, timeZone) => primary.spend(now, timeZone),
    sharedCaps: () => primary.sharedCaps(),
    async record(entry, timeZone) {
      try {
        await mirror.record(entry, timeZone)
      } catch (err) {
        log.error({ err, ledger: mirror.kind }, 'could not mirror an AI usage entry')
      }
      await primary.record(entry, timeZone)
    },
  }
}
