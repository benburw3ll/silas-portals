// v0.1's AI ledger, shared while both systems call Claude (ADR-0008). hub\ai\gateway.mjs sums
// data\ai-usage.jsonl and the Grok-era data\xai-usage.jsonl for its caps. Core appends its calls
// to ai-usage.jsonl in exactly v0.1's line shape (CRLF endings, prompt_tokens including cache
// tokens) plus a usd field, so each system's caps count the other's spend.
import { appendFile, open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Logger } from '../log.ts'
import { Semaphore } from '../semaphore.ts'
import { dayKey } from '../time.ts'
import type { Caps } from './budget.ts'
import { promptTokens } from './pricing.ts'
import type { Ledger, Spend, UsageEntry } from './ledger.ts'

/** v0.1's PowerShell wrote some files with a UTF-8 byte order mark. */
const stripBom = (s: string): string => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)

const LegacyPrice = z.object({
  input: z.number(),
  cached_input: z.number().optional(),
  cache_write: z.number().optional(),
  output: z.number(),
})

const LegacyConfig = z.object({
  default_model: z.string(),
  caps: z.object({ daily_usd: z.number(), monthly_usd: z.number(), total_usd: z.number() }),
  prices_per_million_usd: z.record(z.string(), LegacyPrice),
})
export type LegacyConfig = z.infer<typeof LegacyConfig>

const LegacyLine = z.object({
  time: z.string().refine((s) => !Number.isNaN(Date.parse(s))),
  source: z.string().optional(),
  model: z.string(),
  prompt_tokens: z.number(),
  cached_tokens: z.number().optional(),
  cache_write_tokens: z.number().optional(),
  completion_tokens: z.number(),
  reasoning_tokens: z.number().optional(),
  /** Only core's lines have it: what core worked out the call cost. */
  usd: z.number().nonnegative().optional(),
})
export type LegacyLine = z.infer<typeof LegacyLine>

/** gateway.mjs costOf(): models without their own price row use the "_unknown" row. */
export function legacyCost(cfg: LegacyConfig, l: LegacyLine): number {
  const table = cfg.prices_per_million_usd
  const row = (model: string) => (Object.hasOwn(table, model) ? table[model] : undefined)
  const p = row(l.model) ?? row('_unknown') ?? row(cfg.default_model)
  if (p === undefined) return 0
  const cached = l.cached_tokens ?? 0
  const written = l.cache_write_tokens ?? 0
  return (
    ((l.prompt_tokens - cached - written) * p.input +
      cached * (p.cached_input ?? p.input) +
      written * (p.cache_write ?? p.input) +
      (l.completion_tokens + (l.reasoning_tokens ?? 0)) * p.output) /
    1e6
  )
}

/** Core's entry as a v0.1 line: v0.1's keys in v0.1's order, then usd. */
export function toLegacyLine(e: UsageEntry): LegacyLine & { stop: string } {
  return {
    time: e.at.toISOString(),
    source: e.source,
    model: e.model,
    prompt_tokens: promptTokens(e.usage),
    cached_tokens: e.usage.cacheReadTokens,
    cache_write_tokens: e.usage.cacheWriteTokens,
    completion_tokens: e.usage.outputTokens,
    reasoning_tokens: 0,
    stop: e.stop,
    usd: e.usd,
  }
}

interface Parsed {
  at: Date
  line: LegacyLine
}

/** What has been read of one append-only file so far. */
interface FileState {
  path: string
  /** Bytes read, always just after a newline. */
  offset: number
  lines: Parsed[]
}

export class LegacyLedger implements Ledger {
  readonly kind = 'legacy'
  readonly #configFile: string
  readonly #writeFile: string
  readonly #files: FileState[]
  readonly #log: Logger
  readonly #reading = new Semaphore(1)

  constructor(legacyRoot: string, log: Logger) {
    const data = join(legacyRoot, 'data')
    this.#configFile = join(legacyRoot, 'hub', 'ai-config.json')
    this.#writeFile = join(data, 'ai-usage.jsonl')
    this.#files = ['xai-usage.jsonl', 'ai-usage.jsonl'].map((f) => ({
      path: join(data, f),
      offset: 0,
      lines: [],
    }))
    this.#log = log
  }

  async spend(now: Date, timeZone: string): Promise<Spend> {
    const cfg = await this.#config()
    await this.#reading.run(async () => {
      for (const f of this.#files) await this.#readNew(f)
    })
    const today = dayKey(now, timeZone)
    const month = today.slice(0, 7)
    const s: Spend = { today: 0, month: 0, total: 0, calls: 0, todayBySource: {} }
    for (const { at, line } of this.#files.flatMap((f) => f.lines)) {
      const usd = line.usd ?? legacyCost(cfg, line)
      const day = dayKey(at, timeZone)
      s.total += usd
      s.calls++
      if (day.startsWith(month)) s.month += usd
      if (day === today) {
        s.today += usd
        const source = line.source ?? 'unknown'
        s.todayBySource[source] = (s.todayBySource[source] ?? 0) + usd
      }
    }
    return s
  }

  async record(entry: UsageEntry): Promise<void> {
    await appendFile(this.#writeFile, JSON.stringify(toLegacyLine(entry)) + '\r\n', 'utf8')
  }

  async sharedCaps(): Promise<Partial<Caps>> {
    const { caps } = await this.#config()
    return { dailyUsd: caps.daily_usd, monthlyUsd: caps.monthly_usd, totalUsd: caps.total_usd }
  }

  /** Read on every use, like v0.1 does, so a price or cap change there applies here too. */
  async #config(): Promise<LegacyConfig> {
    try {
      const raw = await readFile(this.#configFile, 'utf8')
      return LegacyConfig.parse(JSON.parse(stripBom(raw)))
    } catch (err) {
      throw new Error(`Could not read v0.1's AI prices and caps from ${this.#configFile}`, {
        cause: err,
      })
    }
  }

  /** Parses whatever has been appended since the last read. */
  async #readNew(f: FileState): Promise<void> {
    let handle
    try {
      handle = await open(f.path, 'r')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      f.offset = 0
      f.lines = []
      return
    }
    try {
      const { size } = await handle.stat()
      if (size < f.offset) {
        // Smaller than before, so it was replaced: start over.
        f.offset = 0
        f.lines = []
      }
      if (size === f.offset) return
      const buf = Buffer.alloc(size - f.offset)
      const { bytesRead } = await handle.read(buf, 0, buf.length, f.offset)
      // Leave a line still being written for next time.
      const end = buf.subarray(0, bytesRead).lastIndexOf(0x0a)
      if (end < 0) return
      let skipped = 0
      for (const raw of buf.subarray(0, end).toString('utf8').split('\n')) {
        const text = stripBom(raw).trim()
        if (text === '') continue
        const parsed = LegacyLine.safeParse(parseJson(text))
        if (parsed.success) f.lines.push({ at: new Date(parsed.data.time), line: parsed.data })
        else skipped++
      }
      f.offset += end + 1
      if (skipped > 0)
        this.#log.warn({ file: f.path, skipped }, 'skipped unreadable AI usage lines')
    } finally {
      await handle.close()
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
