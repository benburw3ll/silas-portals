// The narrow slice of the Anthropic API core uses, so tests and dev runs can swap in a fake.
import Anthropic from '@anthropic-ai/sdk'
import { ActionError } from '@silas/sdk'
import type { SecretStore } from '../secrets/store.ts'

/** A piece of a reply as Claude writes it (#210): a run of answer text, or a tool call starting. */
export type AiStreamEvent = { type: 'text'; text: string } | { type: 'tool'; name: string }

/** Hears a reply as it is written. It must not throw: the AI service guards the ones it passes. */
export type AiStreamListener = (event: AiStreamEvent) => void

export interface AiClient {
  /** Exact prompt size in tokens, for the worst-case reservation. Free to call. */
  countTokens(params: Anthropic.MessageCountTokensParams, signal: AbortSignal): Promise<number>
  /**
   * Rejects with an AiResponseError when the call broke off after Claude began answering.
   * `onStream` hears the reply as it is written; it changes neither the call nor its cost.
   */
  create(
    params: Anthropic.MessageCreateParamsNonStreaming,
    signal: AbortSignal,
    onStream?: AiStreamListener,
  ): Promise<Anthropic.Message>
}

/** What a listener hears of one of the API's stream events: answer text and tool starts only. */
export function streamPiece(event: Anthropic.RawMessageStreamEvent): AiStreamEvent | null {
  if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
    return { type: 'tool', name: event.content_block.name }
  }
  if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
    return { type: 'text', text: event.delta.text }
  }
  return null
}

/**
 * The call failed after the API accepted it and began answering, so it may be billed. Before
 * that point (an HTTP error, no connection, an abort) nothing is.
 */
export class AiResponseError extends Error {
  override name = 'AiResponseError'

  constructor(cause: unknown) {
    super('The reply from Claude broke off', { cause })
  }
}

export const AI_KEY_SECRETS = { live: 'anthropic.api-key', dev: 'anthropic.dev-api-key' } as const

/** Generous: an action's own time limit usually ends a slow call first. */
const REQUEST_TIMEOUT_MS = 10 * 60_000

/** The real API, with the key read from the secret store on each call so a new key applies at once. */
export function anthropicClient(secrets: SecretStore, keyName: string): AiClient {
  let client: Anthropic | undefined
  let clientKey: string | undefined
  const api = async (): Promise<Anthropic> => {
    const key = await secrets.get(keyName)
    if (key === null) {
      throw new ActionError('ai_not_configured', 'No Claude API key is set up yet.', 503)
    }
    if (client === undefined || key !== clientKey) {
      client = new Anthropic({ apiKey: key, maxRetries: 2, timeout: REQUEST_TIMEOUT_MS })
      clientKey = key
    }
    return client
  }
  return {
    async countTokens(params, signal) {
      return (await (await api()).messages.countTokens(params, { signal })).input_tokens
    },
    async create(params, signal, onStream) {
      // Streamed, so long replies never hit the API's limit on non-streaming requests.
      const stream = (await api()).messages.stream(params, { signal })
      // 'connect' fires once the API has accepted the request with a 2xx and begun streaming.
      const progress = { answering: false }
      stream.on('connect', () => {
        progress.answering = true
      })
      if (onStream !== undefined) {
        // The same stream, heard as it comes: no second request, and the same final message.
        stream.on('streamEvent', (event) => {
          const piece = streamPiece(event)
          if (piece !== null) onStream(piece)
        })
      }
      try {
        return await stream.finalMessage()
      } catch (err) {
        throw progress.answering ? new AiResponseError(err) : err
      }
    },
  }
}
