import type { z } from 'zod'
import type { DataClass } from './data-catalog.ts'

/** The Claude models plugins can ask for. Core prices each one, and refuses any other. */
export const AI_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const
export type AiModel = (typeof AI_MODELS)[number]

export const AI_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type AiEffort = (typeof AI_EFFORTS)[number]

export const AI_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const
export type AiImageType = (typeof AI_IMAGE_TYPES)[number]

/** Documents Claude reads whole, text and pages: PDFs only, as the API takes them. */
export const AI_DOCUMENT_TYPES = ['application/pdf'] as const
export type AiDocumentType = (typeof AI_DOCUMENT_TYPES)[number]

/** The largest document a plugin may send, before base64. */
export const MAX_AI_DOCUMENT_BYTES = 10 * 1024 * 1024

export type AiContent =
  | { type: 'text'; text: string }
  /** `data` is base64, without a `data:` prefix. */
  | { type: 'image'; mediaType: AiImageType; data: string }
  /** A PDF, base64 without a `data:` prefix: Claude reads its text and sees its pages. */
  | { type: 'document'; mediaType: AiDocumentType; data: string }

export interface AiMessage {
  role: 'user' | 'assistant'
  content: string | readonly AiContent[]
}

export interface AiRequest {
  /** Defaults to core's default model. */
  model?: AiModel
  system?: string
  /** The conversation so far; the last message must be the user's. */
  messages: readonly AiMessage[]
  /**
   * The most the reply may use, thinking included. Core reserves the cost of using all of it
   * against the caps before calling, so keep it close to what the task needs.
   */
  maxTokens: number
  effort?: AiEffort
  /** Cache the system prompt for 5 minutes, for prompts reused across calls. */
  cache?: boolean
  /** Add the owner's name and "about me" text from their profile to the system prompt. */
  aboutOwner?: boolean
  /**
   * Let Claude search the web and open pages during the call (Anthropic's server tools). Core
   * prices every search and the pages' tokens, reserves the worst case against the caps before
   * the call and records what it really cost. Claude reads its results again at each step, so
   * the worst case grows fast with the limits: ask for as few as the task needs. When the API
   * pauses a long turn, core goes on a few times within the limits left; a turn that still
   * can't finish answers with what it has and the stop reason "pause_turn". Only with ask:
   * askJson throws (a plain Error) when given it.
   */
  web?: AiWebTools
  /**
   * The data classes this request carries (#112, the data catalog's classes). Left out, it
   * carries every class of the portal's `knows.data`. Core refuses the request before anything
   * is reserved when the owner keeps one of them from the AI.
   */
  classes?: readonly DataClass[]
}

/** The web tools of one call, and their limits. */
export interface AiWebTools {
  /**
   * The most web searches Claude may run in the call, 0 to 20. Each one has a fee. 0 only with
   * maxFetches: a call that opens pages it was given and searches nothing.
   */
  maxSearches: number
  /** The most pages Claude may open in the call (web fetch), 0 to 10; out for none. */
  maxFetches?: number
  /** Only these sites (hosts such as example.com), or out for any. */
  allowedDomains?: readonly string[]
  /** Never these sites. Not together with allowedDomains. */
  blockedDomains?: readonly string[]
}

/** A page Claude found or opened with the web tools. */
export interface AiSource {
  url: string
  title: string | null
}

export interface AiUsage {
  /** Prompt tokens that were neither read from nor written to the cache. */
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** Includes thinking. */
  outputTokens: number
}

export interface AiReply {
  /** The reply's text blocks, joined. */
  text: string
  /** Claude's stop reason: "end_turn", "max_tokens", "refusal" and so on. */
  stopReason: string
  model: string
  /** What this call cost, in US dollars, web search fees included. */
  usd: number
  usage: AiUsage
  /** What the web tools did, when the request had web. */
  web?: { searches: number; fetches: number; sources: readonly AiSource[] }
}

export interface AiJsonReply<T> extends AiReply {
  /** The reply parsed and checked against the schema. */
  output: T
}

/** AI spend so far against the caps, in US dollars, by the owner's day. */
export interface AiUsageStatus {
  today: number
  month: number
  total: number
  todayCalls: number
  /** "core:<plugin>" for core's callers; v0.1's keep their own names. */
  todayBySource: Record<string, number>
  caps: {
    dailyUsd: number
    monthlyUsd: number
    /** `null`: no total cap (the default); the total is still counted. */
    totalUsd: number | null
    callerDailyUsd: number
    /** Spend past this share of the daily or monthly cap is worth a warning. */
    warnPct: number
  }
}

/** A call's size, for what it would cost (`PluginAi.estimateUsd`). */
export interface AiEstimate {
  model: AiModel
  /** Every prompt token, priced as plain input. */
  promptTokens: number
  /** Thinking included. */
  outputTokens: number
  /** Web searches, each with its fee on top of the tokens; none when left out. */
  searches?: number
}

/**
 * Claude, as core offers it to plugins: every call is priced, counted against the AI caps and
 * logged under the plugin's id. Expected failures (a cap reached, no API key, Claude down) are
 * ActionErrors, so an action that lets them through gives its caller a clear message. During a
 * call made for an assistant tool, an MCP tool or an automation, ask and askJson throw (a plain
 * Error, a bug in the action): there Silas does the thinking, and tools only return data (#138).
 */
export interface PluginAi {
  ask(request: AiRequest): Promise<AiReply>
  /**
   * Asks for JSON matching `schema` (structured outputs). Throws an ActionError if Claude
   * declines or runs out of tokens before finishing.
   */
  askJson<S extends z.ZodType>(schema: S, request: AiRequest): Promise<AiJsonReply<z.output<S>>>
  /** What has been spent, and the home's caps. Read only: only the owner changes the caps. */
  usage(): Promise<AiUsageStatus>
  /**
   * What a call of this size would cost, in US dollars, at core's prices (ADR-0008): the prompt
   * as plain input, at a model's long-context rate past its threshold, the output, and each
   * search's fee. For what a portal shows or checks before it asks; core still reserves the
   * worst case against the caps before every call. No AI call and no ledger row, so it works
   * wherever usage() does.
   */
  estimateUsd(estimate: AiEstimate): Promise<number>
}
