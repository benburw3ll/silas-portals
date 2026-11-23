// What each Claude call costs, in US dollars, worked out from the usage the API reports.
// Prices are per million tokens, from Anthropic's published pricing (checked 2026-11-02).
// Cache reads and 5-minute cache writes have their own rates; core never asks for 1-hour writes.
import type { AiModel, AiUsage } from '@silas/sdk'

interface Rates {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
}

interface ModelPrice extends Rates {
  /** Higher rates for prompts (input + cache read + cache write) above `above` tokens. */
  longContext?: Rates & { above: number }
}

export const PRICES: Readonly<Record<AiModel, ModelPrice>> = {
  'claude-opus-5-5': { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20 },
  'claude-sonnet-5-5': { input: 2, cacheRead: 0.2, cacheWrite: 2.5, output: 10 },
  'claude-haiku-5-5': {
    input: 0.1,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    output: 0.5,
    longContext: { above: 100_000, input: 0.5, cacheRead: 0.05, cacheWrite: 0.625, output: 2.5 },
  },
}

export const isPricedModel = (model: string): model is AiModel => Object.hasOwn(PRICES, model)

export const promptTokens = (u: AiUsage): number =>
  u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens

export function costUsd(model: AiModel, u: AiUsage): number {
  const price = PRICES[model]
  const long = price.longContext
  const r: Rates = long !== undefined && promptTokens(u) > long.above ? long : price
  return (
    (u.inputTokens * r.input +
      u.cacheReadTokens * r.cacheRead +
      u.cacheWriteTokens * r.cacheWrite +
      u.outputTokens * r.output) /
    1e6
  )
}

/**
 * The most a call can use: every prompt token written to the cache when caching is on (the
 * dearest input rate), and every allowed output token.
 */
export function worstCaseUsage(prompt: number, maxTokens: number, cache: boolean): AiUsage {
  return {
    inputTokens: cache ? 0 : prompt,
    cacheReadTokens: 0,
    cacheWriteTokens: cache ? prompt : 0,
    outputTokens: maxTokens,
  }
}

/**
 * Claude's web search (a server tool): $10 per 1,000 searches on top of the tokens its results
 * add, and a search that fails is not billed (checked 2026-11-20). Web fetch has no fee of its
 * own: only the tokens of the pages it brings in.
 */
export const WEB_SEARCH_USD = 0.01

/**
 * About the most prompt tokens one search's results add (Claude can filter them down first, so
 * they are usually far fewer). Only the reservation: the ledger records what was really read.
 */
export const WEB_SEARCH_RESULT_TOKENS = 8_000
/** The most text tokens one page opened with web fetch may add (its `max_content_tokens`). */
export const WEB_FETCH_MAX_TOKENS = 8_000

/** What the searches a call reports cost on top of its tokens. */
export const webFeeUsd = (searches: number): number => searches * WEB_SEARCH_USD

/**
 * The most a call with the web tools can use, at most `searches` searches and `fetches` pages.
 * Within one request the API runs a loop: Claude writes, a tool runs, and Claude reads the whole
 * conversation again, results so far included, before it writes on. With n = searches + fetches
 * tool runs there are up to n + 1 steps, and so, on top of `worstCaseUsage`:
 *
 *   - the prompt read again at each of the n later steps:          n × prompt
 *   - what Claude wrote so far read again at each of them:         n × maxTokens
 *   - the results so far, read again at each step after them:      Σ_{k=1..n} (results 1..k)
 *
 * The last one is the biggest: the k-th step after a tool run reads all k results found by then,
 * so with results of about R tokens each it comes to R × n(n + 1) / 2. The larger results are
 * counted first (they are read the most times), so the sum stays a worst case when searches and
 * pages differ in size. All of it is priced as plain input, and `costUsd` charges the long
 * context rate when the total passes a model's threshold, as it does for the recorded call.
 */
export function worstCaseWebUsage(
  prompt: number,
  maxTokens: number,
  cache: boolean,
  searches: number,
  fetches: number,
): AiUsage {
  const sizes = [
    ...Array<number>(searches).fill(WEB_SEARCH_RESULT_TOKENS),
    ...Array<number>(fetches).fill(WEB_FETCH_MAX_TOKENS),
  ].sort((a, b) => b - a)
  const n = sizes.length
  // Result i (0-based) is read at steps i + 1 to n: n - i times.
  const results = sizes.reduce((sum, size, i) => sum + size * (n - i), 0)
  const base = worstCaseUsage(prompt, maxTokens, cache)
  return { ...base, inputTokens: base.inputTokens + n * prompt + n * maxTokens + results }
}

/**
 * How many searches of its deferred tools one call is reserved for (ADR-0057). The search has no
 * fee and no limit of its own to set; the API stops its own loop at 10 steps. One search finds
 * a tool and a second covers a miss: a call that searched more is logged, and the ledger records
 * what it really cost.
 */
export const TOOL_SEARCH_STEPS = 2

/**
 * About the most prompt tokens the tools one search finds add: five definitions, the search's
 * usual answer, of the largest size a portal ships. Only the reservation: the ledger records
 * what was really read.
 */
export const TOOL_SEARCH_RESULT_TOKENS = 8_000

/**
 * The most a call with deferred tools can use, for up to `steps` searches of them. A search is
 * a step inside the same request, as a web tool's run is (`worstCaseWebUsage`, the same sum):
 * Claude reads the whole conversation again, with what it wrote so far and the tools found by
 * then. `prompt` is the request as it was counted, deferred tools as the API counts them. All
 * of the later steps are priced as plain input.
 */
export function worstCaseSearchUsage(
  prompt: number,
  maxTokens: number,
  cache: boolean,
  steps = TOOL_SEARCH_STEPS,
): AiUsage {
  const base = worstCaseUsage(prompt, maxTokens, cache)
  // The tools search k found are read at each of the steps from it on: steps - k + 1 times.
  const found = (TOOL_SEARCH_RESULT_TOKENS * steps * (steps + 1)) / 2
  return { ...base, inputTokens: base.inputTokens + steps * (prompt + maxTokens) + found }
}

/**
 * Groq's `whisper-large-v3-turbo` for recorded audio (ADR-0028), read on 2026-11-06: $0.04 an
 * hour, billed for at least 10 seconds a request.
 */
export const GROQ_WHISPER_USD_PER_HOUR = 0.04
export const GROQ_MIN_SECONDS = 10

/** What Groq charges for `seconds` of audio, in US dollars. */
export const groqWhisperUsd = (seconds: number): number =>
  (Math.max(GROQ_MIN_SECONDS, Math.ceil(seconds)) * GROQ_WHISPER_USD_PER_HOUR) / 3600
