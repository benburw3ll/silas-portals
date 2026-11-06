// Claude for plugins (ask, askJson) and for core's assistant (converse, with tools). Each call
// is checked, its prompt counted, its worst-case cost reserved against the caps, then made and
// recorded at its real cost. Only ids, token counts, costs and durations are logged, never
// prompts or replies.
import Anthropic from '@anthropic-ai/sdk'
import {
  ActionError,
  AI_EFFORTS,
  AI_DOCUMENT_TYPES,
  AI_IMAGE_TYPES,
  MAX_AI_DOCUMENT_BYTES,
  AI_MODELS,
  type AiEffort,
  type AiJsonReply,
  type AiModel,
  type AiReply,
  type AiRequest,
  type AiUsage,
  type OwnerProfile,
  type PluginAi,
} from '@silas/sdk'
import { z } from 'zod'
import type { Logger } from '../log.ts'
import type { CallSite, CallVia } from '../plugins/host.ts'
import { strictSchema, toJsonSchema } from '../plugins/tools.ts'
import { Semaphore } from '../semaphore.ts'
import type { Budget } from './budget.ts'
import { AiResponseError, type AiClient, type AiStreamListener } from './client.ts'
import { coreSource } from './ledger.ts'
import { costUsd, isPricedModel, worstCaseUsage } from './pricing.ts'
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
  })
  .refine(
    (r) => r.cache !== true || r.system !== undefined || r.aboutOwner === true,
    'cache needs a system prompt',
  )

/**
 * A tool-use request from core's own callers (the assistant), not offered to plugins. Messages
 * are the API's own blocks, so tool calls, tool results and thinking blocks go back exactly as
 * Claude sent them.
 */
export interface ConverseRequest {
  model?: AiModel
  system?: string
  tools: readonly Anthropic.Tool[]
  /** "none" lets Claude answer but not call a tool (Sonnet 5.5 refuses forced tool use). */
  toolChoice?: 'auto' | 'none'
  /** The conversation so far; the last message must be the user's (tool results count). */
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
      .refine((m) => m.at(-1)?.role === 'user', 'the last message must be the user’s'),
    maxTokens: z.int().min(1).max(MAX_OUTPUT_TOKENS),
    effort: z.enum(AI_EFFORTS).optional(),
    cache: z.boolean().optional(),
    aboutOwner: z.boolean().optional(),
  })
  .refine((r) => new Set(r.tools.map((t) => t.name)).size === r.tools.length, 'tool names repeat')

type Format = Anthropic.JSONOutputFormat

type Owner = Pick<OwnerProfile, 'name' | 'aboutMe'>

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
  usd: number
  usage: AiUsage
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
}

/** The caller voice notes are charged to (ADR-0028). */
export const VOICE_SOURCE = coreSource('voice')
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

  constructor(opts: AiServiceOptions) {
    this.#client = opts.client
    this.#budget = opts.budget
    this.#log = opts.log
    this.#owner = opts.owner ?? (() => ({ name: '', aboutMe: '' }))
    this.#defaultModel = opts.defaultModel ?? DEFAULT_MODEL
    this.#now = opts.now ?? (() => new Date())
    this.#voice = opts.voice ?? null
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
   */
  forPlugin(pluginId: string, signal: AbortSignal, call?: CallSite): PluginAi {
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
        return await this.ask(pluginId, request, signal)
      },
      askJson: async (schema, request) => {
        allowed()
        return await this.askJson(pluginId, schema, request, signal)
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
    }
  }

  ask(pluginId: string, request: AiRequest, signal: AbortSignal): Promise<AiReply> {
    return this.#ask(pluginId, request, null, signal)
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
  ): Promise<ConverseReply> {
    const checked = Converse.safeParse(request)
    if (!checked.success) {
      throw new Error(`Invalid AI request from ${caller}: ${z.prettifyError(checked.error)}`)
    }
    const model = request.model ?? this.#defaultModel
    const system = this.#system(request.system, request.aboutOwner)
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
    const { message, usd, usage } = await this.#call(
      caller,
      params,
      cache,
      signal,
      undefined,
      onStream === undefined ? undefined : this.#guarded(onStream),
    )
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
    // Claude writes what the schema accepts as input; parsing then applies defaults.
    const format: Format = {
      type: 'json_schema',
      schema: strictSchema(toJsonSchema(schema, 'input')),
    }
    const reply = await this.#ask(pluginId, request, format, signal, feature)
    if (reply.stopReason === 'refusal') {
      throw new ActionError('ai_declined', 'Claude declined to answer this request.', 422)
    }
    if (reply.stopReason === 'max_tokens') {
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
    const system = this.#system(req.system, req.aboutOwner)
    const params = toParams(model, req, system, format)
    const { message, usd, usage } = await this.#call(
      pluginId,
      params,
      req.cache === true,
      signal,
      feature,
    )
    const stopReason = message.stop_reason ?? 'unknown'
    return { text: textOf(message), stopReason, model: message.model, usd, usage }
  }

  /** The system prompt, with the owner's profile added when the request asks for it. */
  #system(system: string | undefined, aboutOwner: boolean | undefined): string | undefined {
    const owner = aboutOwner === true ? ownerSection(this.#owner()) : null
    return [system, owner].filter((s) => s != null).join('\n\n') || undefined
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
    cache: boolean,
    signal: AbortSignal,
    feature?: string,
    onStream?: AiStreamListener,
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
    const worst = worstCaseUsage(prompt, params.max_tokens, cache)
    const worstUsd = costUsd(model, worst)
    const reservation = await this.#budget.reserve(source, worstUsd)

    try {
      const message = await this.#slots.run(
        () => this.#client.create(params, signal, onStream),
        signal,
      )
      const usage = usageOf(message.usage)
      const usd = costUsd(isPricedModel(message.model) ? message.model : model, usage)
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
      this.#log.info(
        { source, feature, model: message.model, usd, ...usage, stopReason, ms },
        'AI call',
      )
      return { message, usd, usage }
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

/** The owner's profile as a system prompt section, or null when it says nothing. */
export function ownerSection({ name, aboutMe }: Owner): string | null {
  const lines = [
    ...(name === '' ? [] : [`Name: ${name}`]),
    ...(aboutMe === '' ? [] : [`About them, in their own words: ${aboutMe}`]),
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
