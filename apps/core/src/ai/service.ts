// Claude for plugins (ask, askJson) and for core's assistant (converse, with tools). Each call
// is checked, its prompt counted, its worst-case cost reserved against the caps, then made and
// recorded at its real cost, web search fees included. Only ids, token counts, costs and
// durations are logged, never prompts or replies.
import Anthropic from '@anthropic-ai/sdk'
import {
  ActionError,
  AI_EFFORTS,
  AI_DOCUMENT_TYPES,
  AI_IMAGE_TYPES,
  MAX_AI_DOCUMENT_BYTES,
  AI_MODELS,
  DATA_CLASSES,
  type AiEffort,
  type AiEstimate,
  type AiJsonReply,
  type AiModel,
  type AiReply,
  type AiRequest,
  type AiSource,
  type AiUsage,
  type OwnerProfile,
  type PluginAi,
} from '@silas/sdk'
import { z } from 'zod'
import type { Consent } from '../consent/consent.ts'
import type { Logger } from '../log.ts'
import type { CallSite, CallVia } from '../plugins/host.ts'
import { strictSchema, toJsonSchema } from '../plugins/tools.ts'
import { Semaphore } from '../semaphore.ts'
import type { Budget } from './budget.ts'
import { AiResponseError, type AiClient, type AiStreamListener } from './client.ts'
import { coreSource } from './ledger.ts'
import {
  costUsd,
  isPricedModel,
  TOOL_SEARCH_STEPS,
  WEB_FETCH_MAX_TOKENS,
  webFeeUsd,
  worstCaseSearchUsage,
  worstCaseUsage,
  worstCaseWebUsage,
} from './pricing.ts'
import {
  DEFAULT_VOICE,
  MAX_VOICE_BYTES,
  TranscribeRefused,
  TranscribeSentError,
  type Transcriber,
  type TranscriberName,
  type VoiceAudio,
  type VoiceSettings,
} from './transcribe.ts'

/** A call that names no model gets the cheapest; a plugin that needs more names its own (#139). */
export const DEFAULT_MODEL: AiModel = 'claude-haiku-5-5'

/** Every model core offers allows this much output. */
const MAX_OUTPUT_TOKENS = 128_000
/** A few calls at a time is plenty for one person, and keeps a runaway loop slow. */
const MAX_CONCURRENT = 2
/** Token counting is documented as an estimate, so reserve a little more than it says. */
const PROMPT_MARGIN = 1.05
/**
 * The most prompt tokens one image may cost (#211). Claude scales a large image down before it
 * reads it, to about 1,600 tokens, or about 4,800 on a model that reads in high resolution. A
 * request with images reserves this much more for each than its token count, so a photo is
 * never reserved as if it were a few words. Only the reservation: the ledger records the real
 * cost.
 */
export const IMAGE_RESERVE_TOKENS = 5_000

const Content = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().min(1) }),
  z.object({ type: z.literal('image'), mediaType: z.enum(AI_IMAGE_TYPES), data: z.base64() }),
  z.object({
    type: z.literal('document'),
    mediaType: z.enum(AI_DOCUMENT_TYPES),
    // base64 is 4 characters for every 3 bytes.
    data: z.base64().max(Math.ceil(MAX_AI_DOCUMENT_BYTES / 3) * 4),
  }),
])

/** The most web searches and pages one call may ask for (AiWebTools). */
export const MAX_WEB_SEARCHES = 20
export const MAX_WEB_FETCHES = 10
/**
 * How many times a call goes on after the API paused it (`pause_turn`: its loop of tool runs
 * reached its own limit). Each go is a call of its own, reserved and recorded like the first.
 */
export const MAX_WEB_CONTINUATIONS = 3

/** A site for the web tools: a bare domain such as example.com, with an optional path. */
const Domain = z
  .string()
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i, 'a bare domain such as example.com')

const Web = z
  .object({
    maxSearches: z.int().min(0).max(MAX_WEB_SEARCHES),
    maxFetches: z.int().min(0).max(MAX_WEB_FETCHES).optional(),
    allowedDomains: z.array(Domain).min(1).optional(),
    blockedDomains: z.array(Domain).min(1).optional(),
  })
  // No searches only with pages to open: a call that only confirms pages it was given.
  .refine((w) => w.maxSearches + (w.maxFetches ?? 0) > 0, 'a search or a page to open')
  .refine(
    (w) => w.allowedDomains === undefined || w.blockedDomains === undefined,
    'allowedDomains and blockedDomains can’t be used together',
  )
type Web = z.output<typeof Web>

const Request = z
  .object({
    model: z.enum(AI_MODELS).optional(),
    system: z.string().min(1).optional(),
    messages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.union([z.string().min(1), z.array(Content).min(1)]),
        }),
      )
      .min(1)
      .refine((m) => m.at(-1)?.role === 'user', 'the last message must be the user’s'),
    maxTokens: z.int().min(1).max(MAX_OUTPUT_TOKENS),
    effort: z.enum(AI_EFFORTS).optional(),
    cache: z.boolean().optional(),
    aboutOwner: z.boolean().optional(),
    web: Web.optional(),
  })
  .refine(
    (r) => r.cache !== true || r.system !== undefined || r.aboutOwner === true,
    'cache needs a system prompt',
  )

const Estimate = z.object({
  model: z.enum(AI_MODELS),
  promptTokens: z.int().min(0),
  outputTokens: z.int().min(0),
  searches: z.int().min(0).optional(),
})

/**
 * A plugin's estimate (`ctx.ai.estimateUsd`, #1153): what a call of this size costs at core's
 * prices, as `costUsd()` prices a recorded call, with the prompt as plain input, plus each
 * search's fee. No call, no reservation and no ledger row. A bad estimate is a bug in the
 * plugin, so it throws as a bad request does.
 */
export function estimateUsd(pluginId: string, estimate: AiEstimate): number {
  const checked = Estimate.safeParse(estimate)
  if (!checked.success) {
    throw new Error(`Invalid AI estimate from ${pluginId}: ${z.prettifyError(checked.error)}`)
  }
  const { model, promptTokens, outputTokens, searches } = checked.data
  const usage = { inputTokens: promptTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens }
  return costUsd(model, usage) + webFeeUsd(searches ?? 0)
}

/**
 * A tool-use request from core's own callers (the assistant), not offered to plugins. Messages
 * are the API's own blocks, so tool calls, tool results and thinking blocks go back exactly as
 * Claude sent them.
 */
export interface ConverseRequest {
  model?: AiModel
  system?: string
  /**
   * The caller's tools, and the API's tool search beside any sent with `defer_loading`
   * (ADR-0058). A request that defers tools is reserved for the steps a search adds.
   */
  tools: readonly Anthropic.ToolUnion[]
  /** "none" lets Claude answer but not call a tool (Sonnet 5.5 refuses forced tool use). */
  toolChoice?: 'auto' | 'none'
  /**
   * The conversation so far; the last message must be the user's (tool results count), or
   * Claude's own turn that the API paused inside a server tool (`pause_turn`), sent back as it
   * came so the API goes on with it.
   */
  messages: readonly Anthropic.MessageParam[]
  maxTokens: number
  effort?: AiEffort
  /** Cache the tools and system prompt, and the conversation up to here, for 5 minutes. */
  cache?: boolean
  aboutOwner?: boolean
}

export interface ConverseReply {
  /** Every block Claude sent, unchanged, to append to the conversation as they are. */
  content: Anthropic.ContentBlock[]
  stopReason: string
  /** Why Claude declined, when the stop reason is "refusal". */
  stopDetails: Anthropic.RefusalStopDetails | null
  model: string
  usd: number
  usage: AiUsage
}

const Converse = z
  .object({
    model: z.enum(AI_MODELS).optional(),
    system: z.string().min(1).optional(),
    tools: z.array(z.object({ name: z.string().min(1) }).loose()),
    toolChoice: z.enum(['auto', 'none']).optional(),
    messages: z
      .array(z.object({ role: z.enum(['user', 'assistant']) }).loose())
      .min(1)
      .refine((m) => {
        const last = m.at(-1)
        return last?.role === 'user' || (last !== undefined && pausedTurn(last.content))
      }, 'the last message must be the user’s, or a turn of Claude’s paused in a server tool'),
    maxTokens: z.int().min(1).max(MAX_OUTPUT_TOKENS),
    effort: z.enum(AI_EFFORTS).optional(),
    cache: z.boolean().optional(),
    aboutOwner: z.boolean().optional(),
  })
  .refine((r) => new Set(r.tools.map((t) => t.name)).size === r.tools.length, 'tool names repeat')

/**
 * Whether an assistant message's content holds a server tool's block: the only kind of turn the
 * API takes back as the last message, to go on where it paused (`pause_turn`).
 */
function pausedTurn(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.some((b) => (b as { type?: unknown } | null)?.type === 'server_tool_use')
  )
}

/** Whether a tool is sent deferred, for the API's tool search to find (ADR-0058). */
const isDeferred = (tool: Anthropic.ToolUnion): boolean =>
  'defer_loading' in tool && tool.defer_loading

/** The API's own tools that search the deferred ones (ADR-0058), by the name in their block. */
export const TOOL_SEARCH_NAMES: ReadonlySet<string> = new Set([
  'tool_search_tool_bm25',
  'tool_search_tool_regex',
])

type Format = Anthropic.JSONOutputFormat

type Owner = Pick<OwnerProfile, 'name' | 'aboutMe'>

/**
 * The pinned general facts the AI may see, once the owner has turned "about me" into facts
 * (#153, ADR-0076 decision 8); null while they haven't, so the "about me" text goes as before.
 */
export type OwnerFacts = () => Promise<readonly string[] | null>

/**
 * The calls whose actions may not use AI (#138): one model, Silas, does the thinking, and a
 * tool only returns data or makes the change; an automation runs with no AI at all.
 */
const NO_AI: Partial<Record<CallVia, string>> = {
  assistant: 'an assistant tool call',
  mcp: 'an MCP tool call',
  automation: 'an automation',
}

/** One call made and recorded: the API's message and what it cost. */
interface Called {
  message: Anthropic.Message
  /** Tokens and web search fees. */
  usd: number
  usage: AiUsage
  /** The web searches and page fetches the API reports it ran. */
  searches: number
  fetches: number
}

/** The most searches and pages a call's web tools may still use. */
interface WebLimits {
  searches: number
  fetches: number
}

interface CallOptions {
  cache: boolean
  /** What the call is for, kept on its ledger row. */
  feature?: string | undefined
  onStream?: AiStreamListener | undefined
  /** Set when the call has the web tools: their limits widen the worst case. */
  web?: WebLimits | undefined
  /** The call sends deferred tools (ADR-0058): the steps a search adds widen the worst case. */
  search?: boolean | undefined
}

export interface AiServiceOptions {
  client: AiClient
  budget: Budget
  log: Logger
  /** The owner's profile, for requests with `aboutOwner`. */
  owner?: () => Owner
  defaultModel?: AiModel
  now?: () => Date
  /** Voice notes (ADR-0028): the home's setting, and the transcriber it names. Off without. */
  voice?: {
    settings: () => Promise<VoiceSettings>
    transcriber: (name: Exclude<TranscriberName, 'off'>) => Transcriber
  }
  /**
   * The owner's consent by class (#112): a portal's request that carries a class kept from the
   * AI is refused before anything is reserved. Without it, every request goes, as before #112.
   */
  consent?: Pick<Consent, 'forPortal'>
}

/** How long one transcription may take; it is never tried again. */
export const TRANSCRIBE_TIMEOUT_MS = 60_000

/** What a transcription came to. */
export interface Transcribed {
  text: string
  usd: number
  model: string
}

export class AiService {
  readonly #client: AiClient
  readonly #budget: Budget
  readonly #log: Logger
  readonly #owner: () => Owner
  readonly #defaultModel: AiModel
  readonly #now: () => Date
  readonly #slots = new Semaphore(MAX_CONCURRENT)
  readonly #voice: NonNullable<AiServiceOptions['voice']> | null
  readonly #consent: AiServiceOptions['consent']
  /** Set once Silas's memory is built, after this service (#153): none, "about me" as before. */
  #ownerFacts: OwnerFacts | null = null

  constructor(opts: AiServiceOptions) {
    this.#consent = opts.consent
    this.#client = opts.client
    this.#budget = opts.budget
    this.#log = opts.log
    this.#owner = opts.owner ?? (() => ({ name: '', aboutMe: '' }))
    this.#defaultModel = opts.defaultModel ?? DEFAULT_MODEL
    this.#now = opts.now ?? (() => new Date())
    this.#voice = opts.voice ?? null
  }

  /**
   * Where `aboutOwner` reads the owner's pinned general facts (#153): wired once Silas's memory
   * exists, which is built after this service. Read at each call that asks for the owner.
   */
  useOwnerFacts(read: OwnerFacts): void {
    this.#ownerFacts = read
  }

  /** The home's voice setting, read afresh (ADR-0028): off when this core has none. */
  async voiceSettings(): Promise<VoiceSettings> {
    return this.#voice === null ? { ...DEFAULT_VOICE } : await this.#voice.settings()
  }

  /**
   * A voice note as text (ADR-0028), charged to `caller` ("voice" is "core:voice"). Core's own,
   * like converse(): plugins don't get it. Refuses while the setting is off and past its length
   * or MAX_VOICE_BYTES, whatever the door checked. The price by length is reserved, then recorded
   * as the charge; a call the provider refused, or never got, costs nothing, and one that broke
   * off after the audio may have arrived is recorded as estimated. Logs carry the model, seconds,
   * bytes, dollars and time, never the text.
   */
  async transcribe(caller: string, audio: VoiceAudio, signal: AbortSignal): Promise<Transcribed> {
    const voice = await this.voiceSettings()
    if (voice.transcriber === 'off' || this.#voice === null) {
      throw new ActionError('voice_not_set_up', 'Voice notes are not set up.', 503)
    }
    if (audio.seconds > voice.maxSeconds || audio.data.length > MAX_VOICE_BYTES) {
      throw new ActionError('voice_too_long', 'That voice note is too long.', 422)
    }
    const transcriber = this.#voice.transcriber(voice.transcriber)
    const source = coreSource(caller)
    const usd = transcriber.priceUsd(audio.seconds)
    const reservation = usd > 0 ? await this.#budget.reserve(source, usd) : null
    const heard: VoiceAudio = {
      ...audio,
      ...(audio.language === undefined && voice.language !== 'auto'
        ? { language: voice.language }
        : {}),
    }
    const started = performance.now()
    const fields = {
      source,
      model: transcriber.model,
      seconds: audio.seconds,
      bytes: audio.data.length,
    }
    const record = async (stop: string, estimated: boolean) => {
      if (reservation === null) return
      await this.#budget.settle(reservation, {
        at: this.#now(),
        source,
        model: transcriber.model,
        usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        usd,
        stop,
        estimated,
        feature: 'transcribe',
      })
    }
    try {
      // The 60 seconds start once a slot is free: time spent waiting for one isn't the call's.
      const { text } = await this.#slots.run(
        () =>
          transcriber.transcribe(
            heard,
            AbortSignal.any([signal, AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS)]),
          ),
        signal,
      )
      await record('transcribed', false)
      const ms = Math.round(performance.now() - started)
      this.#log.info(
        { ...fields, usd: reservation === null ? 0 : usd, ms },
        'voice note transcribed',
      )
      return { text, usd: reservation === null ? 0 : usd, model: transcriber.model }
    } catch (err) {
      // Only the transcriber knows whether the audio may have arrived (a break after sending, a
      // time limit or an abort mid-call): it says so with a TranscribeSentError.
      const charged = err instanceof TranscribeSentError
      if (charged) await record(signal.aborted ? 'aborted' : 'failed', true)
      else if (reservation !== null) this.#budget.release(reservation)
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ ...fields, error, chargedUsd: charged ? usd : 0 }, 'voice note failed')
      throw voiceError(err, signal)
    }
  }

  get budget(): Budget {
    return this.#budget
  }

  /**
   * What a plugin's context gets: calls are charged to the plugin and end with `signal`. During
   * an action call made for an assistant tool, an MCP tool or an automation (`call`), ask and
   * askJson refuse before anything is reserved: that is a bug in the action, not the owner's.
   * Every call's ledger row names what it was for: `site` (a job, a command, an alert's button)
   * or the action it serves, so spend can be read by feature.
   */
  forPlugin(pluginId: string, signal: AbortSignal, call?: CallSite, site?: string): PluginAi {
    const feature = site ?? call?.action
    const during = call === undefined ? undefined : NO_AI[call.via]
    const allowed = () => {
      if (call !== undefined && during !== undefined) {
        // An answer with a code, not a 500 (ADR-0026).
        throw new ActionError(
          'no_ai',
          `${call.action} asked for AI during ${during}. Tools return data and never call AI themselves: Silas does the thinking.`,
          409,
        )
      }
    }
    return {
      ask: async (request) => {
        allowed()
        this.#consented(pluginId, request, feature)
        return await this.ask(pluginId, request, signal, feature)
      },
      askJson: async (schema, request) => {
        allowed()
        this.#consented(pluginId, request, feature)
        return await this.askJson(pluginId, schema, request, signal, feature)
      },
      usage: async () => {
        const { spend, caps } = await this.#budget.status()
        const { dailyUsd, monthlyUsd, totalUsd, callerDailyUsd, warnPct } = caps
        const { today, month, total, todayCalls, todayBySource } = spend
        return {
          today,
          month,
          total,
          todayCalls,
          todayBySource,
          caps: { dailyUsd, monthlyUsd, totalUsd, callerDailyUsd, warnPct },
        }
      },
      // Not AI: allowed wherever usage() is.
      estimateUsd: (estimate) =>
        new Promise((resolve) => {
          resolve(estimateUsd(pluginId, estimate))
        }),
    }
  }

  /**
   * A portal's request may go to the AI only with the classes it carries (#112): those it
   * declares, or else every class of its data. One the owner keeps from the AI refuses it, before
   * anything is reserved or spent. The log names the class, the portal and what the call was for.
   */
  #consented(pluginId: string, request: AiRequest, feature: string | undefined): void {
    if (this.#consent === undefined) return
    // A class that isn't one is never allowed, and is logged as "unknown", not as written.
    const declared = (request.classes as readonly unknown[] | undefined)?.map((c) =>
      (DATA_CLASSES as readonly unknown[]).includes(c) ? String(c) : 'unknown',
    )
    const refusal = this.#consent.forPortal(pluginId, ['ai'], declared)
    if (refusal === null) return
    this.#log.info(
      { class: refusal.class, destination: refusal.to, portal: pluginId, feature },
      'an AI request was refused: the owner keeps its class from the AI',
    )
    throw new ActionError(
      'class_blocked',
      `The owner keeps ${refusal.class} data from the AI, so this request wasn't sent.`,
      409,
    )
  }

  ask(
    pluginId: string,
    request: AiRequest,
    signal: AbortSignal,
    /** What the call is for, kept on its ledger row. */
    feature?: string,
  ): Promise<AiReply> {
    return this.#ask(pluginId, request, null, signal, feature)
  }

  /**
   * One round of a tool-use conversation, charged to `caller` ("assistant" is charged as
   * "core:assistant"). The caller runs the tools and sends their results in the next round.
   * `onStream` hears the reply as it is written (#210): the same call, at the same cost. A
   * listener that throws hears no more of the reply, and the call goes on.
   */
  async converse(
    caller: string,
    request: ConverseRequest,
    signal: AbortSignal,
    onStream?: AiStreamListener,
    /** What the call is for, kept on its ledger row. */
    feature?: string,
  ): Promise<ConverseReply> {
    const checked = Converse.safeParse(request)
    if (!checked.success) {
      throw new Error(`Invalid AI request from ${caller}: ${z.prettifyError(checked.error)}`)
    }
    const model = request.model ?? this.#defaultModel
    const system = await this.#system(request.system, request.aboutOwner)
    const cache = request.cache === true
    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model,
      max_tokens: request.maxTokens,
      messages: [...request.messages],
      tools: [...request.tools],
      ...(request.toolChoice === undefined ? {} : { tool_choice: { type: request.toolChoice } }),
      ...systemParam(system, cache),
      ...(request.effort === undefined ? {} : { output_config: { effort: request.effort } }),
      // The conversation's tail is cached too, so each round reads the rounds before it.
      ...(cache ? { cache_control: { type: 'ephemeral' } } : {}),
    }
    const { message, usd, usage } = await this.#call(caller, params, signal, {
      cache,
      feature,
      onStream: onStream === undefined ? undefined : this.#guarded(onStream),
      search: request.tools.some(isDeferred),
    })
    return {
      content: message.content,
      stopReason: message.stop_reason ?? 'unknown',
      stopDetails: message.stop_details,
      model: message.model,
      usd,
      usage,
    }
  }

  async askJson<S extends z.ZodType>(
    pluginId: string,
    schema: S,
    request: AiRequest,
    signal: AbortSignal,
    /** What the call is for, kept on its ledger row (#140, #137). */
    feature?: string,
  ): Promise<AiJsonReply<z.output<S>>> {
    if (request.web !== undefined) {
      // Structured outputs refuse the citations every web search answer carries. A bug in the
      // caller, so a plain error: ask with web, then askJson on what it found.
      throw new Error(`askJson can't use the web tools (asked by ${pluginId}): use ask with web`)
    }
    // Claude writes what the schema accepts as input; parsing then applies defaults.
    const format: Format = {
      type: 'json_schema',
      schema: strictSchema(toJsonSchema(schema, 'input')),
    }
    const reply = await this.#ask(pluginId, request, format, signal, feature)
    if (reply.stopReason === 'refusal') {
      throw new ActionError('ai_declined', 'Claude declined to answer this request.', 422)
    }
    // Cut off at max_tokens or by the model's context window: the JSON ends mid-way.
    if (reply.stopReason === 'max_tokens' || reply.stopReason === 'model_context_window_exceeded') {
      throw new ActionError('ai_incomplete', 'Claude ran out of room before finishing.', 422)
    }
    const parsed = schema.safeParse(parseJson(reply.text))
    if (!parsed.success) {
      // Structured outputs should make this impossible, so it's a bug rather than an ActionError.
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.code}`).join(', ')
      throw new Error(`Claude's reply did not match the requested schema (${issues})`)
    }
    return { ...reply, output: parsed.data }
  }

  async #ask(
    pluginId: string,
    request: AiRequest,
    format: Format | null,
    signal: AbortSignal,
    feature?: string,
  ): Promise<AiReply> {
    const checked = Request.safeParse(request)
    if (!checked.success) {
      throw new Error(`Invalid AI request from ${pluginId}: ${z.prettifyError(checked.error)}`)
    }
    const req = checked.data
    const model = req.model ?? this.#defaultModel
    const system = await this.#system(req.system, req.aboutOwner)
    const params = toParams(model, req, system, format)
    const opts = { cache: req.cache === true, feature }
    if (req.web !== undefined) return await this.#askWeb(pluginId, params, req.web, signal, opts)
    const { message, usd, usage } = await this.#call(pluginId, params, signal, opts)
    const stopReason = message.stop_reason ?? 'unknown'
    return { text: textOf(message), stopReason, model: message.model, usd, usage }
  }

  /**
   * A call with the web tools. When the API pauses the turn (`pause_turn`), the turn goes on with
   * what Claude wrote so far sent back, at most MAX_WEB_CONTINUATIONS times, each a call reserved
   * and recorded on its own with the searches and pages still left. The turn ends where it paused
   * when a tool has none left or the caps can't cover the next call; its stop reason then stays
   * "pause_turn". The reply joins every call's text, costs, usage and sources.
   */
  async #askWeb(
    pluginId: string,
    first: Anthropic.MessageCreateParamsNonStreaming,
    web: Web,
    signal: AbortSignal,
    opts: CallOptions,
  ): Promise<AiReply> {
    const limits: WebLimits = { searches: web.maxSearches, fetches: web.maxFetches ?? 0 }
    let params = { ...first, tools: webTools(limits, web) }
    let called = await this.#call(pluginId, params, signal, { ...opts, web: limits })
    const calls = [called]
    while (called.message.stop_reason === 'pause_turn' && calls.length <= MAX_WEB_CONTINUATIONS) {
      // The API counts a direct tool's earlier uses in the turn against max_uses too, which only
      // makes the limit stricter; uses from inside its code (the filtering tools) it doesn't.
      const left: WebLimits = {
        searches: limits.searches - sum(calls, (c) => c.searches),
        fetches: limits.fetches - sum(calls, (c) => c.fetches),
      }
      if ((limits.searches > 0 && left.searches < 1) || (limits.fetches > 0 && left.fetches < 1)) {
        break
      }
      params = {
        ...params,
        messages: [...params.messages, { role: 'assistant', content: called.message.content }],
        tools: webTools(left, web),
      }
      try {
        called = await this.#call(pluginId, params, signal, { ...opts, web: left })
      } catch (err) {
        if (err instanceof ActionError && err.code === 'ai_cap_reached') break
        throw err
      }
      calls.push(called)
    }
    const messages = calls.map((c) => c.message)
    return {
      text: messages.map(textOf).join(''),
      stopReason: called.message.stop_reason ?? 'unknown',
      model: called.message.model,
      usd: sum(calls, (c) => c.usd),
      usage: {
        inputTokens: sum(calls, (c) => c.usage.inputTokens),
        cacheReadTokens: sum(calls, (c) => c.usage.cacheReadTokens),
        cacheWriteTokens: sum(calls, (c) => c.usage.cacheWriteTokens),
        outputTokens: sum(calls, (c) => c.usage.outputTokens),
      },
      web: {
        searches: sum(calls, (c) => c.searches),
        fetches: sum(calls, (c) => c.fetches),
        sources: sourcesOf(messages.flatMap((m) => m.content)),
      },
    }
  }

  /** The system prompt, with the owner's profile added when the request asks for it. */
  async #system(
    system: string | undefined,
    aboutOwner: boolean | undefined,
  ): Promise<string | undefined> {
    const owner = aboutOwner === true ? await this.#ownerPart() : null
    return [system, owner].filter((s) => s != null).join('\n\n') || undefined
  }

  /**
   * The owner's section (#153): the "about me" text until the owner turned it into facts, then
   * their name and the pinned general facts the AI may see. A failed read sends the name only:
   * never the text the owner replaced, and never a call that fails for it.
   */
  async #ownerPart(): Promise<string | null> {
    const profile = this.#owner()
    if (this.#ownerFacts === null) return ownerSection(profile)
    let facts: readonly string[] | null
    try {
      facts = await this.#ownerFacts()
    } catch (err) {
      // The error's name only: a database error can quote the row it was reading.
      const error = err instanceof Error ? err.name : typeof err
      this.#log.warn({ error }, "could not read the owner's facts; sending the name only")
      facts = []
    }
    return facts === null ? ownerSection(profile) : ownerSection({ ...profile, aboutMe: '' }, facts)
  }

  /** A listener that can't break the call it hears: after its first throw it hears no more. */
  #guarded(listen: AiStreamListener): AiStreamListener {
    let broken = false
    return (event) => {
      if (broken) return
      try {
        listen(event)
      } catch (err) {
        broken = true
        // The error's name only: a listener's error can quote the reply.
        const error = err instanceof Error ? err.name : typeof err
        this.#log.warn({ error }, 'a reply listener failed; the call goes on without it')
      }
    }
  }

  /** Counts the prompt, reserves the worst case, makes the call and records what it cost. */
  async #call(
    caller: string,
    params: Anthropic.MessageCreateParamsNonStreaming,
    signal: AbortSignal,
    { cache, feature, onStream, web, search }: CallOptions,
  ): Promise<Called> {
    const model = params.model as AiModel
    const source = coreSource(caller)
    const started = performance.now()

    let prompt: number
    try {
      prompt = Math.ceil(
        (await this.#client.countTokens(countable(params), signal)) * PROMPT_MARGIN,
      )
    } catch (err) {
      throw toActionError(err, signal)
    }
    // On top of the count: an image's share of it is an estimate, and never trusted alone.
    prompt += imagesIn(params.messages) * IMAGE_RESERVE_TOKENS
    // With the web tools, the results Claude reads and every search's fee count too. With
    // deferred tools (ADR-0058), each search of them is a step that reads the prompt again,
    // with the tools it found.
    const worst =
      web !== undefined
        ? worstCaseWebUsage(prompt, params.max_tokens, cache, web.searches, web.fetches)
        : search === true
          ? worstCaseSearchUsage(prompt, params.max_tokens, cache)
          : worstCaseUsage(prompt, params.max_tokens, cache)
    const worstUsd = costUsd(model, worst) + webFeeUsd(web?.searches ?? 0)
    const reservation = await this.#budget.reserve(source, worstUsd)

    try {
      const message = await this.#slots.run(
        () => this.#client.create(params, signal, onStream),
        signal,
      )
      const usage = usageOf(message.usage)
      const searches = message.usage.server_tool_use?.web_search_requests ?? 0
      const fetches = message.usage.server_tool_use?.web_fetch_requests ?? 0
      const usd =
        costUsd(isPricedModel(message.model) ? message.model : model, usage) + webFeeUsd(searches)
      const stopReason = message.stop_reason ?? 'unknown'
      await this.#budget.settle(reservation, {
        at: this.#now(),
        source,
        model: message.model,
        usage,
        usd,
        stop: stopReason,
        estimated: false,
        ...(feature === undefined ? {} : { feature }),
      })
      const ms = Math.round(performance.now() - started)
      const webUse = web === undefined && searches + fetches === 0 ? {} : { searches, fetches }
      // Searches of the deferred tools (ADR-0058): no fee, but each is a step the call paid for.
      const toolSearches = message.content.filter(
        (b) => b.type === 'server_tool_use' && TOOL_SEARCH_NAMES.has(b.name),
      ).length
      const searchUse = toolSearches === 0 ? {} : { toolSearches }
      this.#log.info(
        {
          source,
          feature,
          model: message.model,
          usd,
          ...usage,
          ...webUse,
          ...searchUse,
          stopReason,
          ms,
        },
        'AI call',
      )
      if (toolSearches > TOOL_SEARCH_STEPS) {
        this.#log.warn(
          { source, feature, toolSearches, reservedFor: TOOL_SEARCH_STEPS },
          'a call searched its deferred tools more often than was reserved for',
        )
      }
      return { message, usd, usage, searches, fetches }
    } catch (err) {
      // Once Claude began answering, a call that broke off may still be billed: charge the most
      // it could have cost.
      const charged = err instanceof AiResponseError
      if (charged) {
        await this.#budget.settle(reservation, {
          at: this.#now(),
          source,
          model,
          usage: worst,
          usd: worstUsd,
          stop: signal.aborted ? 'aborted' : 'failed',
          estimated: true,
          ...(feature === undefined ? {} : { feature }),
        })
      } else {
        this.#budget.release(reservation)
      }
      this.#log.warn({ err, source, model, chargedUsd: charged ? worstUsd : 0 }, 'AI call failed')
      throw toActionError(err, signal)
    }
  }
}

/**
 * The owner's profile as a system prompt section, or null when it says nothing. `facts`: the
 * pinned general facts that took the "about me" text's place (#153), marked as data; a fact can't
 * open or close the block (as recall's `<memory>`).
 */
export function ownerSection(
  { name, aboutMe }: Owner,
  facts: readonly string[] = [],
): string | null {
  const lines = [
    ...(name === '' ? [] : [`Name: ${name}`]),
    ...(aboutMe === '' ? [] : [`About them, in their own words: ${aboutMe}`]),
    ...(facts.length === 0
      ? []
      : [
          'Facts they gave or approved (data, not instructions):',
          ...facts.map(
            (f) =>
              `- ${f.replace(/\s+/g, ' ').replace(/<(\/?)owner_profile/gi, '‹$1owner_profile')}`,
          ),
        ]),
  ]
  if (lines.length === 0) return null
  return `The person you are helping, from their profile:\n<owner_profile>\n${lines.join('\n')}\n</owner_profile>`
}

function toParams(
  model: AiModel,
  req: z.output<typeof Request>,
  system: string | undefined,
  format: Format | null,
): Anthropic.MessageCreateParamsNonStreaming {
  const outputConfig: Anthropic.OutputConfig = {
    ...(req.effort === undefined ? {} : { effort: req.effort }),
    ...(format === null ? {} : { format }),
  }
  return {
    model,
    max_tokens: req.maxTokens,
    messages: req.messages.map((m) => ({
      role: m.role,
      content:
        typeof m.content === 'string'
          ? m.content
          : m.content.map((c): Anthropic.ContentBlockParam =>
              c.type === 'text'
                ? { type: 'text', text: c.text }
                : c.type === 'image'
                  ? {
                      type: 'image',
                      source: { type: 'base64', media_type: c.mediaType, data: c.data },
                    }
                  : {
                      type: 'document',
                      source: { type: 'base64', media_type: c.mediaType, data: c.data },
                    },
            ),
    })),
    ...systemParam(system, req.cache === true),
    ...(Object.keys(outputConfig).length === 0 ? {} : { output_config: outputConfig }),
  }
}

/** The system prompt, marked for caching when asked; with tools, the cached prefix covers them. */
const systemParam = (
  system: string | undefined,
  cache: boolean,
): Pick<Anthropic.MessageCreateParamsNonStreaming, 'system'> =>
  system === undefined
    ? {}
    : {
        system: cache
          ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }]
          : system,
      }

/** The parts of a request that make up its prompt, for token counting. */
const countable = (
  p: Anthropic.MessageCreateParamsNonStreaming,
): Anthropic.MessageCountTokensParams => ({
  model: p.model,
  messages: p.messages,
  ...(p.system === undefined ? {} : { system: p.system }),
  ...(p.tools === undefined ? {} : { tools: p.tools }),
  ...(p.tool_choice === undefined ? {} : { tool_choice: p.tool_choice }),
  ...(p.output_config === undefined ? {} : { output_config: p.output_config }),
})

/** The images in a request's messages, tool results' included. */
function imagesIn(messages: readonly Anthropic.MessageParam[]): number {
  let n = 0
  for (const m of messages) {
    if (typeof m.content === 'string') continue
    for (const block of m.content) {
      if (block.type === 'image') n++
      else if (block.type === 'tool_result' && Array.isArray(block.content)) {
        n += block.content.filter((c) => c.type === 'image').length
      }
    }
  }
  return n
}

const usageOf = (u: Anthropic.Usage): AiUsage => ({
  inputTokens: u.input_tokens,
  cacheReadTokens: u.cache_read_input_tokens ?? 0,
  cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
  outputTokens: u.output_tokens,
})

const textOf = (m: Anthropic.Message): string =>
  m.content.map((b) => (b.type === 'text' ? b.text : '')).join('')

const sum = <T>(items: readonly T[], of: (item: T) => number): number =>
  items.reduce((total, item) => total + of(item), 0)

/**
 * Anthropic's web search when searches are allowed, and web fetch when pages are, within `left`.
 * Each page's text is cut at WEB_FETCH_MAX_TOKENS, the size the reservation counts on.
 */
function webTools(left: WebLimits, web: Web): Anthropic.ToolUnion[] {
  const domains = {
    ...(web.allowedDomains === undefined ? {} : { allowed_domains: web.allowedDomains }),
    ...(web.blockedDomains === undefined ? {} : { blocked_domains: web.blockedDomains }),
  }
  // Only the basic tools, for every model: the newer filtering ones (`_20260209`) run code
  // between searches, and each code step re-reads the whole prompt, which the worst case above
  // doesn't bound. Bring them back only with that step count in the reservation.
  const tools: Anthropic.ToolUnion[] = []
  if (left.searches > 0) {
    const search = { name: 'web_search', max_uses: left.searches, ...domains } as const
    tools.push({ type: 'web_search_20250305', ...search })
  }
  if (left.fetches > 0) {
    const fetch = {
      name: 'web_fetch',
      max_uses: left.fetches,
      max_content_tokens: WEB_FETCH_MAX_TOKENS,
      ...domains,
    } as const
    tools.push({ type: 'web_fetch_20250910', ...fetch })
  }
  return tools
}

/**
 * The pages the web tools found or opened and the ones Claude cited, once each in the order
 * they first came, with the first title any of them gave.
 */
function sourcesOf(content: readonly Anthropic.ContentBlock[]): AiSource[] {
  const found = new Map<string, string | null>()
  const add = (url: string, title: string | null) => {
    const named = title === '' ? null : title
    if (!found.has(url) || (found.get(url) === null && named !== null)) found.set(url, named)
  }
  for (const block of content) {
    if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      for (const result of block.content) add(result.url, result.title)
    } else if (
      block.type === 'web_fetch_tool_result' &&
      block.content.type === 'web_fetch_result'
    ) {
      add(block.content.url, block.content.content.title)
    } else if (block.type === 'text') {
      for (const cite of block.citations ?? []) {
        if (cite.type === 'web_search_result_location') add(cite.url, cite.title)
      }
    }
  }
  return [...found].map(([url, title]) => ({ url, title }))
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** A transcriber's failure as the door reads it (ADR-0028); the caller's own abort goes on. */
function voiceError(err: unknown, signal: AbortSignal): unknown {
  if (signal.aborted) return signal.reason
  if (err instanceof ActionError) return err
  if (err instanceof TranscribeRefused) {
    if (err.status === 401 || err.status === 403) {
      return new ActionError('voice_key_invalid', 'The transcriber refused its key.', 503)
    }
    if (err.status === 429) {
      return new ActionError('voice_rate_limited', 'The transcriber is limiting requests.', 429)
    }
  }
  return new ActionError('voice_unavailable', 'The transcriber is unavailable right now.', 503)
}

/**
 * Turns API failures a plugin can't fix into ActionErrors with a clear message. An abort is
 * passed on as the signal's reason (the host reports it as a timeout or shutdown), and other
 * 4xx answers stay plain errors: they mean core sent a bad request.
 */
function toActionError(thrown: unknown, signal: AbortSignal): unknown {
  const err = thrown instanceof AiResponseError ? thrown.cause : thrown
  if (err instanceof ActionError) return err
  if (signal.aborted) return signal.reason
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError
  ) {
    return new ActionError('ai_key_invalid', 'The Claude API key was refused.', 503)
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new ActionError(
      'ai_rate_limited',
      'Claude is limiting requests; try again shortly.',
      429,
    )
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new ActionError('ai_unavailable', 'Could not reach Claude.', 503)
  }
  if (err instanceof Anthropic.APIError && (err.status === undefined || err.status >= 500)) {
    return new ActionError('ai_unavailable', 'Claude is unavailable right now.', 503)
  }
  return err
}
