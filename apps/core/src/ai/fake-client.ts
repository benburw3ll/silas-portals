// A stand-in for the Anthropic API, used by tests and by dev runs (SILAS_AI_CLIENT=fake),
// so neither ever spends money. Token counts are a rough length / 4.
import type Anthropic from '@anthropic-ai/sdk'
import type { AiUsage } from '@silas/sdk'
import { setImmediate } from 'node:timers/promises'
import { AiResponseError, type AiClient, type AiStreamListener } from './client.ts'

export interface FakeReply {
  text?: string
  /** Blocks to answer with instead of `text`, such as tool calls and thinking. */
  content?: Anthropic.ContentBlock[]
  /** Defaults to "tool_use" when `content` calls a tool, else "end_turn". */
  stop?: Anthropic.StopReason
  stopDetails?: Anthropic.RefusalStopDetails
  model?: string
  /** Defaults to the counted prompt as plain input and the reply's length / 4 as output. */
  usage?: Partial<AiUsage>
  /** The web searches and page fetches the reply reports it ran; none by default. */
  web?: { searches?: number; fetches?: number }
}

/** Whether a request offers Claude the web tools. */
const hasWebTools = (p: Anthropic.MessageCreateParamsNonStreaming): boolean =>
  (p.tools ?? []).some((t) => 'name' in t && (t.name === 'web_search' || t.name === 'web_fetch'))

/**
 * What the fake answers when given no responder: a fixed reply, and for a request with the web
 * tools one that says it searched nothing (no searches, no sources), so dev runs need no key.
 */
const fakeDefault: FakeResponder = (params) => ({
  text: hasWebTools(params)
    ? 'This is a fake reply: the dev client searches nothing on the web.'
    : 'This is a fake reply.',
})

/**
 * Answers one request. A responder that waits should end with `signal`: rejecting with its
 * reason acts like an abort before Claude began answering, and rejecting with an
 * AiResponseError like one after.
 */
export type FakeResponder = (
  params: Anthropic.MessageCreateParamsNonStreaming,
  signal: AbortSignal,
) => FakeReply | Promise<FakeReply>

export const estimateTokens = (value: unknown): number =>
  Math.ceil(JSON.stringify(value ?? '').length / 4)

const promptOf = (p: Anthropic.MessageCountTokensParams) => ({
  system: p.system,
  messages: p.messages,
  tools: p.tools,
  format: p.output_config?.format,
})

/** How much text the fake hands a listener at a time. */
export const FAKE_STREAM_CHARS = 20

/**
 * Hands a reply to a listener as the real client does: each tool call as it starts, and the text
 * in small pieces with a pause between them, so a reader can act while it is written. An abort
 * on the way is one after Claude began answering.
 */
async function streamOut(
  content: readonly Anthropic.ContentBlock[],
  onStream: AiStreamListener,
  signal: AbortSignal,
): Promise<void> {
  for (const block of content) {
    if (block.type === 'tool_use') onStream({ type: 'tool', name: block.name })
    if (block.type !== 'text') continue
    for (let at = 0; at < block.text.length; at += FAKE_STREAM_CHARS) {
      onStream({ type: 'text', text: block.text.slice(at, at + FAKE_STREAM_CHARS) })
      await setImmediate()
      if (signal.aborted) throw new AiResponseError(signal.reason)
    }
  }
}

export class FakeAiClient implements AiClient {
  /** Every request create() was given, in order. */
  readonly requests: Anthropic.MessageCreateParamsNonStreaming[] = []
  /** Every prompt countTokens() was given, in order. */
  readonly counted: Anthropic.MessageCountTokensParams[] = []
  readonly #respond: FakeResponder

  constructor(respond: FakeResponder = fakeDefault) {
    this.#respond = respond
  }

  countTokens(params: Anthropic.MessageCountTokensParams, signal: AbortSignal): Promise<number> {
    signal.throwIfAborted()
    this.counted.push(params)
    return Promise.resolve(estimateTokens(promptOf(params)))
  }

  async create(
    params: Anthropic.MessageCreateParamsNonStreaming,
    signal: AbortSignal,
    onStream?: AiStreamListener,
  ): Promise<Anthropic.Message> {
    signal.throwIfAborted()
    this.requests.push(params)
    const reply = await this.#respond(params, signal)
    const text = reply.text ?? ''
    const content: Anthropic.ContentBlock[] =
      reply.content ?? (text === '' ? [] : [{ type: 'text', text, citations: null }])
    if (onStream !== undefined) await streamOut(content, onStream, signal)
    const u: AiUsage = {
      inputTokens: estimateTokens(promptOf(params)),
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: estimateTokens(reply.content ?? text),
      ...reply.usage,
    }
    const callsTool = content.some((b) => b.type === 'tool_use')
    return {
      id: `msg_fake_${String(this.requests.length)}`,
      type: 'message',
      role: 'assistant',
      model: reply.model ?? params.model,
      content,
      stop_reason: reply.stop ?? (callsTool ? 'tool_use' : 'end_turn'),
      stop_sequence: null,
      stop_details: reply.stopDetails ?? null,
      container: null,
      diagnostics: null,
      usage: {
        input_tokens: u.inputTokens,
        cache_read_input_tokens: u.cacheReadTokens,
        cache_creation_input_tokens: u.cacheWriteTokens,
        cache_creation: null,
        output_tokens: u.outputTokens,
        output_tokens_details: null,
        inference_geo: null,
        server_tool_use:
          reply.web === undefined
            ? null
            : {
                web_search_requests: reply.web.searches ?? 0,
                web_fetch_requests: reply.web.fetches ?? 0,
              },
        service_tier: 'standard',
        speed: null,
      },
    }
  }
}
