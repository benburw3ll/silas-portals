// The browser side of core's API, for widget and hub UIs: typed action calls checked against
// the same contracts the server implements, and typed events over one shared socket.
import type { z } from 'zod'
import type { ActionContract } from '../action.ts'
import type { EventContract } from '../event.ts'
import {
  EventSocket,
  type ConnectionStatus,
  type RetryOptions,
  type WebSocketFactory,
} from './socket.ts'

/** A failed call. `code` is core's error code, or "offline" when core couldn't be reached. */
export class CoreError extends Error {
  override name = 'CoreError'
  /** The HTTP status; 0 when core couldn't be reached. */
  readonly status: number
  readonly code: string
  readonly issues: readonly z.core.$ZodIssue[] | undefined

  constructor(status: number, code: string, message: string, issues?: readonly z.core.$ZodIssue[]) {
    super(message)
    this.status = status
    this.code = code
    this.issues = issues
  }
}

export interface CoreClientOptions {
  /** Core's origin, such as http://127.0.0.1:51234. */
  baseUrl: string
  /**
   * The window's token, sent as `Authorization: Bearer` and the socket's `bearer.` subprotocol.
   * Null for a paired browser on core's screens listener (#99): its device cookie, which only the
   * browser holds, goes with each same-origin request instead.
   */
  token: string | null
  /** The plugin this window belongs to, if any. */
  plugin?: string | null
  fetch?: typeof fetch
  WebSocket?: WebSocketFactory
  /** Reconnect backoff for the event socket. */
  retry?: RetryOptions
}

export interface EventInfo {
  at: Date
  /** The last value, replayed on subscribe, rather than a new event. */
  retained: boolean
}

const DEFAULT_RETRY: RetryOptions = { minMs: 500, maxMs: 30_000 }

interface ErrorBody {
  error?: unknown
  message?: unknown
  issues?: unknown
}

export class CoreClient {
  readonly baseUrl: string
  readonly plugin: string | null
  readonly events: EventSocket
  readonly #token: string | null
  readonly #fetch: typeof fetch

  constructor(opts: CoreClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, '')
    this.plugin = opts.plugin ?? null
    this.#token = opts.token
    this.#fetch = opts.fetch ?? globalThis.fetch.bind(globalThis)
    const ws = new URL('/v1/events', this.baseUrl)
    ws.protocol = ws.protocol === 'https:' ? 'wss:' : 'ws:'
    this.events = new EventSocket(
      ws.toString(),
      opts.token,
      opts.WebSocket ?? (globalThis.WebSocket as unknown as WebSocketFactory),
      opts.retry ?? DEFAULT_RETRY,
    )
  }

  get connection(): ConnectionStatus {
    return this.events.status
  }

  /**
   * Runs an action. The input is checked against the contract before it is sent and the
   * output after it arrives, so a mismatch shows up here rather than deep in a widget.
   */
  async call<C extends ActionContract>(
    action: C,
    input: z.input<C['input']>,
    opts: { signal?: AbortSignal } = {},
  ): Promise<z.output<C['output']>> {
    const checked = action.input.safeParse(input)
    if (!checked.success) {
      throw new CoreError(
        400,
        'invalid_input',
        `Invalid input for ${action.name}.`,
        checked.error.issues,
      )
    }
    const body = (await this.#send('POST', `/v1/actions/${action.name}`, input, opts.signal)) as {
      output?: unknown
    }
    const output = action.output.safeParse(body.output)
    if (!output.success) {
      throw new CoreError(
        500,
        'invalid_output',
        `${action.name} answered outside its contract.`,
        output.error.issues,
      )
    }
    return output.data as z.output<C['output']>
  }

  /**
   * One of core's own endpoints that isn't an action, such as /v1/ai/usage or /v1/profile,
   * with the answer checked against `schema`. The hub uses these with its admin token.
   */
  async request<S extends z.ZodType>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    schema: S,
    opts: { body?: unknown; signal?: AbortSignal } = {},
  ): Promise<z.output<S>> {
    const body = await this.#send(method, path, opts.body, opts.signal)
    const parsed = schema.safeParse(body)
    if (!parsed.success) {
      throw new CoreError(
        500,
        'invalid_output',
        `${path} answered in an unexpected shape.`,
        parsed.error.issues,
      )
    }
    return parsed.data
  }

  /** Sends a request and returns the JSON body of a success; anything else is a CoreError. */
  async #send(
    method: string,
    path: string,
    body: unknown,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    let res: Response
    try {
      res = await this.#fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          ...(this.#token === null ? {} : { authorization: `Bearer ${this.#token}` }),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (err) {
      if (signal?.aborted === true) throw err
      throw new CoreError(0, 'offline', 'Core is not reachable.')
    }
    const json: unknown = await res.json().catch(() => ({}))
    if (res.ok) return json
    const e = (typeof json === 'object' && json !== null ? json : {}) as ErrorBody
    const code = typeof e.error === 'string' ? e.error : 'http_error'
    // Every screen prints an error's message, so the fallback is a plain sentence: the code for
    // a report, never the method or the path (#858).
    const message = typeof e.message === 'string' ? e.message : `Something went wrong (${code}).`
    const issues = Array.isArray(e.issues) ? (e.issues as z.core.$ZodIssue[]) : undefined
    throw new CoreError(res.status, code, message, issues)
  }

  /**
   * Listens to one event. Payloads that don't match the contract are dropped, so a listener
   * only ever sees well-formed ones. Retained events arrive first, with `retained: true`.
   */
  subscribe<P extends z.ZodType>(
    event: EventContract<P>,
    listener: (payload: z.output<P>, info: EventInfo) => void,
  ): () => void {
    return this.events.subscribe(event.topic, (msg) => {
      const parsed = event.payload.safeParse(msg.payload)
      if (parsed.success) listener(parsed.data, { at: msg.at, retained: msg.retained })
    })
  }

  close(): void {
    this.events.close()
  }
}
