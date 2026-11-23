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

/** A tool sent deferred (ADR-0058): out of Claude's context until a search finds it. */
const isDeferred = (t: Anthropic.ToolUnion): boolean => 'defer_loading' in t && t.defer_loading

/**
 * What the API puts in a reply when Claude searches its deferred tools (ADR-0058): the search
 * it asked for and the tools found, the two blocks that come before its call of one of them.
 * `found: null` is a search that failed, which the API also answers with HTTP 200. A test puts
 * them in a reply's `content`, followed by a `tool_use` of a found tool.
 */
export function toolSearchBlocks(
  id: string,
  query: string,
  found: readonly string[] | null,
): Anthropic.ContentBlock[] {
  const use = `srvtoolu_${id}`
  return [
    {
      type: 'server_tool_use',
      id: use,
      name: 'tool_search_tool_bm25',
      input: { query },
      caller: { type: 'direct' },
    },
    {
      type: 'tool_search_tool_result',
      tool_use_id: use,
      content:
        found === null
          ? {
              type: 'tool_search_tool_result_error',
              error_code: 'unavailable',
              error_message: null,
            }
          : {
              type: 'tool_search_tool_search_result',
              tool_references: found.map((tool_name) => ({ type: 'tool_reference', tool_name })),
            },
    },
  ]
}

/**
 * What the API refuses about deferred tools (ADR-0058), as a 400: a `tool_result` for a server
 * tool's use (the search ran on the API's side), a deferred tool with `cache_control`, and a
 * list with every tool deferred. Null for a request it would take.
 */
function deferRefusal(p: Anthropic.MessageCreateParamsNonStreaming): string | null {
  const tools = p.tools ?? []
  const deferred = tools.filter(isDeferred)
  if (deferred.some((t) => t.cache_control != null)) return 'a deferred tool has cache_control'
  if (tools.length > 0 && deferred.length === tools.length) return 'every tool is deferred'
  for (const m of p.messages) {
    if (typeof m.content === 'string') continue
    for (const block of m.content) {
      if (block.type === 'tool_result' && block.tool_use_id.startsWith('srvtoolu_')) {
        return 'a tool_result answers a server tool use'
      }
    }
  }
  return null
}

/** What a request's prompt holds: a deferred tool's definition isn't read, so it isn't counted. */
const promptOf = (p: Anthropic.MessageCountTokensParams) => ({
  system: p.system,
  messages: p.messages,
  tools: p.tools?.filter((t) => !isDeferred(t)),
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

type Schema = Record<string, unknown>
const isSchema = (v: unknown): v is Schema =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A bound the schema keeps, or one strictSchema moved into the description as `{minimum: 1}`
 * because structured outputs refuse it.
 */
function bound(s: Schema, key: string): number | undefined {
  const kept = s[key]
  if (typeof kept === 'number') return kept
  const note = typeof s.description === 'string' ? s.description : ''
  const m = new RegExp(`\\b${key}: (-?\\d+(?:\\.\\d+)?)`).exec(note)
  return m?.[1] === undefined ? undefined : Number(m[1])
}

/**
 * The smallest value a JSON schema accepts: the first enum value or anyOf branch, empty strings
 * and arrays (or their minimum length), the minimum number and every object property. Enough
 * for an askJson caller to parse in a dev run; patterns aren't followed.
 */
export function minimalValue(schema: unknown, root: unknown = schema): unknown {
  if (!isSchema(schema)) return null
  const ref = schema.$ref
  if (typeof ref === 'string' && isSchema(root)) {
    const defs = root.$defs ?? root.definitions
    return minimalValue(isSchema(defs) ? defs[ref.split('/').pop() ?? ''] : undefined, root)
  }
  if ('const' in schema) return schema.const
  if (Array.isArray(schema.enum)) return (schema.enum as unknown[])[0] ?? null
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    const options = schema[key]
    if (Array.isArray(options) && options.length > 0) return minimalValue(options[0], root)
  }
  const type: unknown = Array.isArray(schema.type) ? (schema.type as unknown[])[0] : schema.type
  switch (type) {
    case 'object': {
      const props = isSchema(schema.properties) ? schema.properties : {}
      return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, minimalValue(v, root)]))
    }
    case 'array':
      return Array.from({ length: bound(schema, 'minItems') ?? 0 }, () =>
        minimalValue(schema.items, root),
      )
    case 'string':
      if (schema.format === 'date') return '2000-01-01'
      if (schema.format === 'date-time') return '2000-01-01T00:00:00.000Z'
      return 'x'.repeat(bound(schema, 'minLength') ?? 0)
    case 'number':
    case 'integer': {
      const above = bound(schema, 'exclusiveMinimum')
      return bound(schema, 'minimum') ?? (above === undefined ? 0 : Math.floor(above) + 1)
    }
    case 'boolean':
      return false
    default:
      return null
  }
}

/**
 * Dev runs' answers (SILAS_AI_CLIENT=fake): a structured request gets the smallest value its
 * schema accepts, so askJson callers ("Judge me", the weekly read) work on a dev home; anything
 * else gets the plain fake reply. Tests' own `new FakeAiClient()` keeps the plain reply.
 */
export const devResponder: FakeResponder = (params) => {
  const format = params.output_config?.format
  if (format?.type === 'json_schema') return { text: JSON.stringify(minimalValue(format.schema)) }
  return { text: 'This is a fake reply.' }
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
    // Before Claude begins answering, as the API's own 400 is.
    const refused = deferRefusal(params)
    if (refused !== null) throw new Error(`The fake API refuses this request (400): ${refused}.`)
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
