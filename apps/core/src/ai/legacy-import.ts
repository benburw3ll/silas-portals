// The one-time import of v0.1's AI cost logs into ai_usage (ADR-0008, M8), so the caps keep
// counting what v0.1 spent once its ledger is gone: data\ai-usage.jsonl and the Grok-era
// data\xai-usage.jsonl. Lines are priced the way v0.1's gateway priced them (costOf() in
// hub\ai\gateway.mjs). Core's own lines ("core:<plugin>") are skipped: ai_usage has had them all
// along. Rows an earlier import added are recognised, so running it again adds nothing.
import { notLike } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { aiUsage } from '../db/schema/core.ts'
import { dayKey } from '../time.ts'
import { coreSource, type UsageEntry } from './ledger.ts'

interface LegacyPrice {
  input: number
  cachedInput: number
  /** Without one, v0.1 charged cache writes at the input rate. */
  cacheWrite?: number
  output: number
}

/** `prices_per_million_usd` in v0.1's hub\ai-config.json, as v0.1 left it. */
const LEGACY_PRICES: Readonly<Record<string, LegacyPrice>> = {
  'claude-sonnet-5-5': { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 10 },
  'claude-haiku-5-5': { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 },
  'claude-opus-5-5': { input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 },
  // The model of the Grok era, in xai-usage.jsonl.
  'grok-4.20-0309-non-reasoning': { input: 1.25, cachedInput: 0.2, output: 2.5 },
}

/** v0.1's "_unknown" row, for models without a price of their own (a refusal fallback, say). */
const UNKNOWN_PRICE: LegacyPrice = { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 }

/** One line of v0.1's logs. prompt_tokens includes cache reads and writes. */
const LegacyLine = z.object({
  time: z.string().refine((s) => !Number.isNaN(Date.parse(s))),
  source: z.string().optional(),
  model: z.string(),
  prompt_tokens: z.number(),
  cached_tokens: z.number().optional(),
  cache_write_tokens: z.number().optional(),
  completion_tokens: z.number(),
  reasoning_tokens: z.number().optional(),
  stop: z.string().optional(),
  /** Only core's lines have it: what core worked out the call cost. */
  usd: z.number().nonnegative().optional(),
})
export type LegacyLine = z.infer<typeof LegacyLine>

/** gateway.mjs costOf(), in US dollars. */
export function legacyCost(l: LegacyLine): number {
  const p = (Object.hasOwn(LEGACY_PRICES, l.model) ? LEGACY_PRICES[l.model] : null) ?? UNKNOWN_PRICE
  const cached = l.cached_tokens ?? 0
  const written = l.cache_write_tokens ?? 0
  return (
    ((l.prompt_tokens - cached - written) * p.input +
      cached * p.cachedInput +
      written * (p.cacheWrite ?? p.input) +
      (l.completion_tokens + (l.reasoning_tokens ?? 0)) * p.output) /
    1e6
  )
}

function toEntry(l: LegacyLine): UsageEntry {
  const cached = l.cached_tokens ?? 0
  const written = l.cache_write_tokens ?? 0
  return {
    at: new Date(l.time),
    source: l.source ?? 'unknown',
    model: l.model,
    usage: {
      inputTokens: Math.max(0, l.prompt_tokens - cached - written),
      cacheReadTokens: cached,
      cacheWriteTokens: written,
      // v0.1 charged reasoning as output.
      outputTokens: l.completion_tokens + (l.reasoning_tokens ?? 0),
    },
    usd: l.usd ?? legacyCost(l),
    stop: l.stop ?? 'unknown',
    estimated: false,
  }
}

export interface LedgerImport {
  file: string
  /** Lines added to ai_usage. */
  imported: number
  /** What the added lines cost. */
  usd: number
  /** Lines an earlier import already added. */
  already: number
  /** Core's own calls, which ai_usage already has. */
  core: number
  /** Lines that aren't JSON or lack a field v0.1 always wrote. */
  unreadable: number
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const CORE = coreSource('')
/** Rows per insert, well under SQLite's limit on bound values. */
const CHUNK = 500

type Row = typeof aiUsage.$inferInsert
const keyOf = (r: Row) =>
  JSON.stringify([
    r.at,
    r.source,
    r.model,
    r.inputTokens,
    r.cacheReadTokens,
    r.cacheWriteTokens,
    r.outputTokens,
  ])

/**
 * Adds v0.1's logs to ai_usage in one transaction, each call on the owner's day in `timeZone`.
 * A line matches a row already there with the same time, source, model and tokens, each row
 * matching one line at most, so identical calls are all kept and a second run adds nothing.
 */
export function importLegacyLedger(
  db: Db,
  logs: readonly { file: string; text: string }[],
  timeZone: string,
): LedgerImport[] {
  return db.orm.transaction(
    (tx) => {
      // Only imports put non-core rows in ai_usage.
      const there = new Map<string, number>()
      const rows = tx
        .select()
        .from(aiUsage)
        .where(notLike(aiUsage.source, `${CORE}%`))
        .all()
      for (const row of rows) there.set(keyOf(row), (there.get(keyOf(row)) ?? 0) + 1)

      return logs.map(({ file, text }) => {
        const report: LedgerImport = {
          file,
          imported: 0,
          usd: 0,
          already: 0,
          core: 0,
          unreadable: 0,
        }
        const fresh: Row[] = []
        for (const raw of text.split('\n')) {
          // trim() also drops the byte order mark v0.1's PowerShell could leave on a line.
          const line = raw.trim()
          if (line === '') continue
          const parsed = LegacyLine.safeParse(parseJson(line))
          if (!parsed.success) {
            report.unreadable++
            continue
          }
          if (parsed.data.source?.startsWith(CORE) === true) {
            report.core++
            continue
          }
          const e = toEntry(parsed.data)
          const row: Row = {
            at: e.at.toISOString(),
            day: dayKey(e.at, timeZone),
            source: e.source,
            model: e.model,
            ...e.usage,
            usd: e.usd,
            stop: e.stop,
            estimated: e.estimated,
          }
          const key = keyOf(row)
          const left = there.get(key) ?? 0
          if (left > 0) {
            there.set(key, left - 1)
            report.already++
            continue
          }
          fresh.push(row)
          report.imported++
          report.usd += e.usd
        }
        for (let i = 0; i < fresh.length; i += CHUNK) {
          tx.insert(aiUsage)
            .values(fresh.slice(i, i + CHUNK))
            .run()
        }
        return report
      })
    },
    { behavior: 'immediate' },
  )
}
