// A stand-in for the Anthropic API, used by tests and by dev runs (WIDGETBUTLER_AI_CLIENT=fake),
// so neither ever spends money. Token counts are a rough length / 4.
import type Anthropic from '@anthropic-ai/sdk'
import type { AiUsage } from '@widgetbutler/sdk'
import type { AiClient } from './client.ts'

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
}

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

export class FakeAiClient implements AiClient {
  /** Every request create() was given, in order. */
  readonly requests: Anthropic.MessageCreateParamsNonStreaming[] = []
  /** Every prompt countTokens() was given, in order. */
  readonly counted: Anthropic.MessageCountTokensParams[] = []
  readonly #respond: FakeResponder

  constructor(respond: FakeResponder = () => ({ text: 'This is a fake reply.' })) {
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
  ): Promise<Anthropic.Message> {
    signal.throwIfAborted()
    this.requests.push(params)
    const reply = await this.#respond(params, signal)
    const text = reply.text ?? ''
    const content: Anthropic.ContentBlock[] =
      reply.content ?? (text === '' ? [] : [{ type: 'text', text, citations: null }])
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
        server_tool_use: null,
        service_tier: 'standard',
        speed: null,
      },
    }
  }
}
