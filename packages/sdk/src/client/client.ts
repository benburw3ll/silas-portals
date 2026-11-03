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
  token: string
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
  readonly #token: string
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
    let res: Response
    try {
      res = await this.#fetch(`${this.baseUrl}/v1/actions/${action.name}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.#token}`, 'content-type': 'application/json' },
        body: JSON.stringify(input),
        ...(opts.signal === undefined ? {} : { signal: opts.signal }),
      })
    } catch (err) {
      if (opts.signal?.aborted === true) throw err
      throw new CoreError(0, 'offline', 'Core is not reachable.')
    }
    const body = (await res.json().catch(() => ({}))) as ErrorBody & { output?: unknown }
    if (!res.ok) {
      const code = typeof body.error === 'string' ? body.error : 'http_error'
      const message =
        typeof body.message === 'string' ? body.message : `${action.name} failed (${code}).`
      const issues = Array.isArray(body.issues) ? (body.issues as z.core.$ZodIssue[]) : undefined
      throw new CoreError(res.status, code, message, issues)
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
