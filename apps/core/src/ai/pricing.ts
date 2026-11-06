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
 * Groq's `whisper-large-v3-turbo` for recorded audio (ADR-0028), read on 2026-11-06: $0.04 an
 * hour, billed for at least 10 seconds a request.
 */
export const GROQ_WHISPER_USD_PER_HOUR = 0.04
export const GROQ_MIN_SECONDS = 10

/** What Groq charges for `seconds` of audio, in US dollars. */
export const groqWhisperUsd = (seconds: number): number =>
  (Math.max(GROQ_MIN_SECONDS, Math.ceil(seconds)) * GROQ_WHISPER_USD_PER_HOUR) / 3600
