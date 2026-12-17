// Core's own Ring client, ring-client-api, as v0.1's Ring server and token store ran it.
// - One RingApi per core run, made lazily from the secret `token` ({ refreshToken, updatedAt },
//   v0.1's ring-token.json), with v0.1's options: cameras re-read every 5 minutes, debug off.
// - Ring rotates the refresh token on every sign-in refresh; each new one is stored at once with
//   ctx.secrets.rotate(). That callback fires outside any action, so the context that made the
//   client is captured for it.
// - A refused token ("Refresh token is not valid", which ring-client-api throws once Ring has
//   answered the refresh with an error) sets reauth_needed: the client is dropped and Ring isn't
//   called again until a different token is stored (ring.signIn).
// - ring-client-api retries a request that gets no answer forever, so every call here has its own
//   time limit; after a timeout (or repeated failures) the client is disconnected and the next
//   call makes a new one, after a wait that grows while Ring keeps failing (restartWaitMs, #1207)
//   instead of a new client a minute. A read in that wait is refused with a `waiting`
//   SourceError, which the plugin doesn't count as a failure. A timeout right after
//   ring-client-api logged a network error code (ENOTFOUND: this PC lost its network) says so and
//   doesn't grow the wait (#1501): the first read once the network is back makes a new client.
//   disconnect() clears the retry waits it has pending, not a try already out: a token that try
//   hands out after the drop is still stored. It clears every client's waits in the process, a
//   sign-in's too, so it waits until no sign-in step is out.
//   It's only ever imported lazily: loading it costs memory and runs system probes.
// - Its push receiver is switched off (it fails on Node 26, and v0.1 never used it): alerts come
//   from the minute poll of the event history, as v0.1's did.
// - Its log lines go to the plugin log, without tokens, emails, URLs or camera names.
import { MAX_BLOB_BYTES, type PluginContext, type PluginLogger } from '@silas/sdk'
import { scrub, short } from './format.ts'
import {
  CameraError,
  isoOrNull,
  SourceError,
  type Fetch,
  type LiveSession,
  type RingSource,
  type SourceCamera,
  type SourceEvent,
  type SourcePhoto,
} from './source.ts'

/** The plugin's secret, stored by core as "ring.token": v0.1's ring-token.json, as it is. */
export const TOKEN_SECRET = 'token'

export const REAUTH_MESSAGE =
  'Ring refused the stored sign-in. Open Ring in the console to sign in again, with 2FA.'
export const SIGNED_OUT_MESSAGE =
  'No Ring sign-in is stored yet. Open Ring in the console to sign in.'

/** v0.1's RingApi options. */
export const RING_OPTIONS = { cameraStatusPollingSeconds: 300, debug: false } as const

const READ_MS = 30_000
/** ring-client-api gives up on a snapshot after 15 s itself. */
const SNAPSHOT_MS = 20_000
const CLIP_MS = 90_000
const LIVE_MS = 30_000
const END_MS = 10_000
/** Live sessions the widget never ended are ended after this. */
export const LIVE_MAX_MS = 15 * 60_000
/** Failed reads in a row before the client is made afresh. */
const RESTART_AFTER = 3
/** Dropped clients still heard for a token they hand out late; older ones are let go. */
const DROPPED_HEARD = 3
/**
 * How long a client dropped for failing waits before the next is made (#1207): none after the
 * first restart, so one glitch costs one poll, then 2, 4, 8 and 16 minutes, and 30 at most,
 * while Ring keeps failing. A good read, or a new sign-in, starts the count again.
 */
export const RESTART_WAIT_MAX_MS = 30 * 60_000
export const restartWaitMs = (restarts: number): number =>
  restarts <= 1 ? 0 : Math.min(RESTART_WAIT_MAX_MS, 60_000 * 2 ** (restarts - 1))

/**
 * The code in ring-client-api's line for a request that got no answer ("failed to reach Ring
 * server … Code: ENOTFOUND", lib/rest-client.js). A timeout this soon after one is this PC's
 * network, not Ring (#1501).
 */
const NETWORK_CODE = /\bCode: ([A-Z][A-Z0-9_]{1,40})\b/
const NETWORK_FRESH_MS = 60_000
/**
 * The least time between clients while this PC is offline (#1501): a body open on a wired camera
 * asks for a snapshot every 30 s, and each would make a client without it. A client lives at least
 * its 30 s read, so this keeps it near one a minute.
 */
const OFFLINE_WAIT_MS = 25_000

const RING_ID = /^[0-9]{1,24}$/

// What the plugin uses of ring-client-api, so tests can stand in for it.

export interface RingEventData {
  ding_id_str?: string | null
  kind?: string | null
  cv_properties?: { detection_type?: unknown } | null
  created_at?: string | null
  recording_status?: string | null
}

export interface RingWebRtcLike {
  readonly sessionId: string
  start(sdp: string): Promise<string>
  end(): Promise<unknown>
}

export interface RingCameraLike {
  readonly id: number | string
  readonly name: string
  readonly model?: string | null | undefined
  readonly batteryLevel: number | null
  readonly operatingOnBattery: boolean
  getEvents(options: { limit: number }): Promise<{ events?: RingEventData[] | null }>
  /** JPEG bytes; ring-client-api adds `timeMillis`, when the camera took it. */
  getSnapshot(): Promise<Uint8Array>
  getRecordingUrl(dingIdStr: string, options: { transcoded: boolean }): Promise<string>
  createSimpleWebRtcSession(): RingWebRtcLike
}

export interface RingApiLike {
  readonly onRefreshTokenUpdated: {
    subscribe(next: (update: { oldRefreshToken?: string; newRefreshToken: string }) => void): {
      unsubscribe(): void
    }
  }
  getCameras(): Promise<RingCameraLike[]>
  disconnect(): void
}

/** Where ring-client-api's own log lines go: "info" or "error", with what it logged. */
export type RingLogSink = (level: 'info' | 'error', parts: unknown[]) => void

export type RingApiFactory = (
  options: { refreshToken: string } & typeof RING_OPTIONS,
  log: RingLogSink,
) => Promise<RingApiLike>

// ring-client-api has one logger for the whole process (util's useLogger). It is set once, to a
// dispatcher, and the plugin points the dispatcher at its own log.
let currentSink: RingLogSink | null = null
let loggerSet = false

export async function routeRingLogs(sink: RingLogSink): Promise<void> {
  currentSink = sink
  if (loggerSet) return
  const { useLogger } = await import('ring-client-api/util')
  useLogger({
    logInfo: (...message: unknown[]) => currentSink?.('info', message),
    logError: (message: unknown) => currentSink?.('error', [message]),
  })
  loggerSet = true
}

/** The real thing: a RingApi with v0.1's options and its push receiver switched off. */
export const createRingApi: RingApiFactory = async (options, log) => {
  await routeRingLogs(log)
  const { RingApi } = await import('ring-client-api')
  const api = new RingApi(options)
  disablePushReceiver(api)
  return api
}

/**
 * ring-client-api starts a Firebase push receiver with the first camera list. On Node 26 it
 * fails to decrypt every message and prints each failure with console.error, past useLogger.
 * The instance's own property shadows the class's method, so it never starts.
 */
export function disablePushReceiver(api: object): void {
  ;(api as { registerPushReceiver: () => Promise<void> }).registerPushReceiver = () =>
    Promise.resolve()
}

/** A call to Ring that took too long; ring-client-api would have kept retrying it. */
export class RingTimeout extends Error {
  override name = 'RingTimeout'
}

/** `work`, or a RingTimeout after `ms`, or the signal's abort, whichever comes first. */
export async function within<T>(work: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const limits = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new RingTimeout(`Ring didn't answer within ${String(Math.round(ms / 1000))} s.`))
    }, ms)
    onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([work, limits])
  } finally {
    clearTimeout(timer)
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
  }
}

const CLIP_TOO_BIG = 'That clip is too big to play here.'

/**
 * The body, or null once it passes `max` bytes, by its length or while it is read: a clip too
 * big to keep as a blob is never held whole, nor downloaded in full on every view.
 */
async function readAtMost(res: Response, max: number): Promise<Uint8Array | null> {
  const body = res.body
  if (Number(res.headers.get('content-length')) > max) {
    await body?.cancel()
    return null
  }
  if (body === null) return new Uint8Array(0)
  const reader: ReadableStreamDefaultReader<Uint8Array> = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

const Token = (raw: string | null): string | null => {
  if (raw === null) return null
  try {
    const value = (JSON.parse(raw) as { refreshToken?: unknown }).refreshToken
    return typeof value === 'string' && value !== '' ? value : null
  } catch {
    return null
  }
}

/** Thrown inside the token's rotation when a newer token was stored meanwhile: nothing is saved. */
class Superseded extends Error {
  override name = 'Superseded'
}

/** The stored refresh token, or null when there's none (or it can't be read). */
export async function readToken(ctx: PluginContext): Promise<string | null> {
  return Token(await ctx.secrets.get(TOKEN_SECRET))
}

/** What the secret holds: v0.1's ring-token.json shape. */
export const tokenJson = (refreshToken: string, at: Date): string =>
  JSON.stringify({ refreshToken, updatedAt: at.toISOString() })

const isRefusal = (err: unknown): boolean =>
  err instanceof Error && /refresh token is not valid/i.test(err.message)

const httpStatus = (err: unknown): number | null => {
  const status = (err as { response?: { status?: unknown } } | null)?.response?.status
  return typeof status === 'number' ? status : null
}

/** One part of a ring-client-api log line, as text. */
function describe(part: unknown): string {
  if (typeof part === 'string') return part
  if (part instanceof Error) {
    const status = httpStatus(part)
    return `${part.name}: ${part.message}${status === null ? '' : ` (HTTP ${String(status)})`}`
  }
  if (typeof part === 'object' && part !== null) {
    // A fetch response it logs whole: its status and Ring's error code, never headers or body.
    const r = part as { status?: unknown; body?: unknown }
    if (typeof r.status === 'number') {
      const body = r.body as { error?: unknown } | null | undefined
      const code = typeof body?.error === 'string' ? ` ${body.error}` : ''
      return `HTTP ${String(r.status)}${code}`
    }
    return '[object]'
  }
  return String(part)
}

/** Lets a dropped client go. */
function disconnect(api: RingApiLike): void {
  try {
    api.disconnect()
  } catch {
    // It's being dropped anyway.
  }
}

export class CoreRing implements RingSource {
  /** Camera names, which the log never carries. */
  readonly names = new Set<string>()
  readonly #factory: RingApiFactory
  readonly #fetch: Fetch
  #api: RingApiLike | null = null
  #creating: Promise<RingApiLike> | null = null
  #subscription: { unsubscribe(): void } | null = null
  /**
   * The last few dropped clients, still heard: disconnect() doesn't stop a try already out, and a
   * token refresh that answers after the drop is the token Ring now expects (#drop).
   */
  #dropped: { unsubscribe(): void }[] = []
  /** Every token the newest client has had: a stored one among them is still its own. */
  #known = new Set<string>()
  /** The stored token Ring refused; nothing is sent to Ring while it's still the stored one. */
  #refused: string | null = null
  #failures = 0
  /** Clients dropped for failing since the last good read; kept across #drop() (#1207). */
  #restarts = 0
  /** No new client before this (ctx.now() milliseconds), while Ring keeps failing. */
  #retryAt: number | null = null
  /** The wait is this PC being offline, not Ring failing (#1501). */
  #offlineWait = false
  #cameras = new Map<string, RingCameraLike>()
  #sessions = new Map<string, { session: RingWebRtcLike; startedAt: number }>()
  #rotation: Promise<void> = Promise.resolve()
  /**
   * A token Ring handed out that couldn't be stored: Ring no longer takes the stored one, so it
   * is stored before the next call, or a restart would find a dead token.
   */
  #unsaved: string | null = null
  #log: PluginLogger | null = null
  /** Values a sign-in has in flight (email, password, code), masked in the log too. */
  readonly #signingIn = new Set<string>()
  /** Sign-in steps out: while any is, a dropped client's disconnect() waits (see #drop). */
  #steps = 0
  /** Dropped clients whose disconnect() waits for the last sign-in step out to end. */
  #toDisconnect: RingApiLike[] = []
  #lastHttp: { status: number; at: number } | null = null
  /** The last network error code ring-client-api logged (performance.now() time), #1501. */
  #lastNetwork: { code: string; at: number } | null = null
  #lastLine = { text: '', at: -Infinity }
  /** How many clients were made; for tests. */
  made = 0

  constructor(opts: { factory: RingApiFactory; fetch: Fetch }) {
    this.#factory = opts.factory
    this.#fetch = opts.fetch
  }

  /** ring-client-api's log lines, scrubbed, into the plugin log. */
  readonly sink: RingLogSink = (level, parts) => {
    for (const part of parts) {
      const status = httpStatus(part) ?? (part as { status?: unknown } | null)?.status
      if (typeof status === 'number') this.#lastHttp = { status, at: performance.now() }
      const code = typeof part === 'string' ? NETWORK_CODE.exec(part)?.[1] : undefined
      if (code !== undefined) this.#lastNetwork = { code, at: performance.now() }
    }
    const log = this.#log
    if (log === null) return
    const text = short(this.scrub(parts.map(describe).join(' ')), 300)
    // Its retries repeat the same line every few seconds while Ring is unreachable.
    const now = performance.now()
    if (text === this.#lastLine.text && now - this.#lastLine.at < 60_000) return
    this.#lastLine = { text, at: now }
    if (level === 'error') log.warn({ ring: text }, 'ring-client-api')
    else log.debug({ ring: text }, 'ring-client-api')
  }

  /** Text without tokens, sign-in values, emails, URLs or camera names. */
  scrub(text: string): string {
    const unsaved = this.#unsaved === null ? [] : [this.#unsaved]
    return scrub(text, {
      secrets: [...this.#known, ...unsaved, ...this.#signingIn],
      names: this.names,
    })
  }

  /** Runs a sign-in step with its values masked in anything ring-client-api logs meanwhile. */
  async signingIn<T>(ctx: PluginContext, values: string[], run: () => Promise<T>): Promise<T> {
    this.#log ??= ctx.log
    for (const v of values) this.#signingIn.add(v)
    this.#steps++
    try {
      return await run()
    } finally {
      for (const v of values) this.#signingIn.delete(v)
      this.#steps--
      if (this.#steps === 0) for (const api of this.#toDisconnect.splice(0)) disconnect(api)
    }
  }

  /** Stores a new token from a sign-in, and starts afresh with it. */
  async store(ctx: PluginContext, refreshToken: string): Promise<void> {
    await this.#rotation
    // The sign-in's token takes the place of one the old client couldn't store.
    this.#unsaved = null
    await ctx.secrets.rotate(TOKEN_SECRET, () =>
      Promise.resolve(tokenJson(refreshToken, ctx.now())),
    )
    this.reset()
    ctx.log.info({}, 'Ring sign-in stored')
  }

  /** Drops the client and forgets a refused token: the next call starts from the stored one. */
  reset(): void {
    this.#drop()
    // A sign-in's token wins over anything a dropped client still has out.
    for (const s of this.#dropped.splice(0)) s.unsubscribe()
    this.#refused = null
    this.#failures = 0
    this.#restarts = 0
    this.#retryAt = null
    this.#offlineWait = false
  }

  /**
   * Drops a failing client, and counts it towards the wait before the next one (#1207). One
   * dropped while this PC is offline isn't Ring failing: the wait doesn't grow, and the next read
   * makes a new client (#1501).
   */
  #restart(ctx: PluginContext, offline = false): void {
    this.#drop()
    this.#failures = 0
    this.#offlineWait = offline
    if (offline) {
      this.#retryAt = ctx.now().getTime() + OFFLINE_WAIT_MS
      return
    }
    this.#restarts++
    const wait = restartWaitMs(this.#restarts)
    this.#retryAt = wait === 0 ? null : ctx.now().getTime() + wait
  }

  #drop(): void {
    // Still heard: a refresh it has out can answer after this, once Ring has rotated the token.
    if (this.#subscription !== null) this.#dropped.push(this.#subscription)
    this.#subscription = null
    while (this.#dropped.length > DROPPED_HEARD) this.#dropped.shift()?.unsubscribe()
    const api = this.#api
    this.#api = null
    this.#cameras = new Map()
    for (const { session } of this.#sessions.values()) {
      session.end().catch(() => undefined)
    }
    this.#sessions.clear()
    if (api === null) return
    // disconnect() clears every retry wait ring-client-api has pending in the process, a
    // sign-in's too, which then never settles: it waits until no sign-in step is out.
    if (this.#steps > 0) this.#toDisconnect.push(api)
    else disconnect(api)
  }

  async #client(ctx: PluginContext): Promise<RingApiLike> {
    this.#log ??= ctx.log
    await this.#rotation
    await this.#storeUnsaved(ctx)
    const token = await readToken(ctx)
    if (token === null) {
      this.#drop()
      throw new SourceError('signed_out', SIGNED_OUT_MESSAGE)
    }
    if (this.#refused !== null) {
      if (token === this.#refused) throw new SourceError('reauth_needed', REAUTH_MESSAGE)
      this.#refused = null
    }
    if (this.#api !== null && !this.#known.has(token)) {
      ctx.log.info({}, 'a new Ring token was stored; starting a new Ring client')
      this.#drop()
    }
    if (this.#api !== null) return this.#api
    const retryAt = this.#retryAt
    if (this.#creating === null && retryAt !== null && ctx.now().getTime() < retryAt) {
      const minutes = Math.max(1, Math.ceil((retryAt - ctx.now().getTime()) / 60_000))
      const line = this.#offlineWait
        ? "This PC can't reach Ring; trying again shortly."
        : `Ring keeps failing; trying again in ${String(minutes)} min.`
      throw new SourceError('down', line, { waiting: true })
    }
    this.#creating ??= this.#create(ctx, token).finally(() => {
      this.#creating = null
    })
    return await this.#creating
  }

  async #create(ctx: PluginContext, token: string): Promise<RingApiLike> {
    this.#log = ctx.log
    const mine = new Set([token])
    this.#known = mine
    const api = await this.#factory({ refreshToken: token, ...RING_OPTIONS }, this.sink)
    this.made++
    this.#api = api
    this.#failures = 0
    const { secrets, log } = ctx
    const now = () => ctx.now()
    /** No newer client was made since: #known and #unsaved are still this one's. */
    const newest = () => this.#known === mine
    this.#subscription = api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
      if (mine.has(newRefreshToken)) return
      mine.add(newRefreshToken)
      this.#rotation = this.#rotation
        .then(() =>
          secrets.rotate(TOKEN_SECRET, (current) => {
            // A dropped client's token is stored only while the stored one is still its own: a
            // sign-in's, or a newer client's, wins.
            if (this.#api !== api) {
              const stored = Token(current)
              if (stored === null || !mine.has(stored)) return Promise.reject(new Superseded())
            }
            return Promise.resolve(tokenJson(newRefreshToken, now()))
          }),
        )
        .then(
          () => {
            if (newest()) this.#unsaved = null
            log.info({}, 'stored the rotated Ring token')
          },
          (err: unknown) => {
            if (err instanceof Superseded) return
            // Ring no longer takes the stored token: this one is stored before the next call.
            if (newest()) this.#unsaved = newRefreshToken
            log.warn(
              { kind: err instanceof Error ? err.name : typeof err },
              "couldn't store the rotated Ring token",
            )
          },
        )
    })
    ctx.log.info({}, 'Ring client started')
    return api
  }

  /**
   * Stores the token Ring handed out that couldn't be stored then, while the stored token is still
   * one this client had: a sign-in or a delete since then wins, and it's dropped.
   */
  async #storeUnsaved(ctx: PluginContext): Promise<void> {
    const token = this.#unsaved
    if (token === null) return
    this.#rotation = this.#rotation
      .then(() =>
        ctx.secrets.rotate(TOKEN_SECRET, (current) => {
          const stored = Token(current)
          if (stored === null || !this.#known.has(stored)) return Promise.reject(new Superseded())
          return Promise.resolve(tokenJson(token, ctx.now()))
        }),
      )
      .then(
        () => {
          if (this.#unsaved === token) this.#unsaved = null
          ctx.log.info({}, 'stored the rotated Ring token')
        },
        (err: unknown) => {
          if (err instanceof Superseded) {
            if (this.#unsaved === token) this.#unsaved = null
            return
          }
          ctx.log.warn(
            { kind: err instanceof Error ? err.name : typeof err },
            "couldn't store the rotated Ring token",
          )
        },
      )
    await this.#rotation
  }

  /**
   * Runs one call with a time limit, and turns its failure into what it means: a refused token,
   * Ring being down (for reads), or something the camera couldn't do.
   */
  async #call<T>(
    ctx: PluginContext,
    ms: number,
    run: (api: RingApiLike) => Promise<T>,
    opts: { read?: boolean; restartOnFailure?: boolean } = {},
  ): Promise<T> {
    const api = await this.#client(ctx)
    // The tokens this client has had: a sign-in may store another while the call is out.
    const known = this.#known
    try {
      const out = await within(run(api), ms, ctx.signal)
      if (opts.read === true) {
        this.#failures = 0
        this.#restarts = 0
        this.#retryAt = null
        this.#lastNetwork = null
      }
      return out
    } catch (err) {
      if (err instanceof SourceError || err instanceof CameraError) throw err
      if (ctx.signal.aborted && !(err instanceof RingTimeout)) throw err
      throw await this.#failed(ctx, api, known, err, opts)
    }
  }

  async #failed(
    ctx: PluginContext,
    api: RingApiLike,
    known: ReadonlySet<string>,
    err: unknown,
    opts: { read?: boolean; restartOnFailure?: boolean },
  ): Promise<Error> {
    if (isRefusal(err)) {
      // ring-client-api drops the token after any error answer to the refresh. A refusal is a
      // 4xx; Ring's sign-in service being down (5xx, 429) is not a reason to sign in again.
      const last = this.#lastHttp
      const transient =
        last !== null &&
        performance.now() - last.at < 60_000 &&
        (last.status >= 500 || last.status === 429)
      if (this.#api === api) {
        if (transient) this.#restart(ctx)
        else this.#drop()
      }
      if (transient) {
        ctx.log.warn({ http: last.status }, "Ring's sign-in service failed; trying again later")
        return new SourceError(
          'down',
          `Ring's sign-in service answered HTTP ${String(last.status)}.`,
        )
      }
      await this.#rotation
      // Only a token this client had is the refused one: a sign-in that stored a new token while
      // the call was out isn't refused with it.
      const stored = await readToken(ctx)
      if (stored !== null && known.has(stored)) this.#refused = stored
      ctx.log.warn({ http: last?.status ?? null }, 'Ring refused the stored token')
      return new SourceError('reauth_needed', REAUTH_MESSAGE)
    }
    const status = httpStatus(err)
    const timeout = err instanceof RingTimeout
    const code = timeout ? this.#offline() : null
    const reason =
      code !== null
        ? `This PC can't reach Ring (${code}).`
        : timeout
          ? err.message
          : status !== null
            ? `Ring answered HTTP ${String(status)}.`
            : short(this.scrub(err instanceof Error ? err.message : String(err)), 120)
    if (opts.read === true) this.#failures++
    // An unanswered call keeps retrying inside the client: the client is dropped (disconnect()
    // clears the waits it has pending), and the next call makes a new one. So does a failed
    // camera list (it keeps its failure), and repeated failures.
    const restart =
      timeout ||
      (opts.read === true && (opts.restartOnFailure === true || this.#failures >= RESTART_AFTER))
    if (restart && this.#api === api) {
      const failures = this.#failures
      this.#restart(ctx, code !== null)
      ctx.log.warn(
        { timeout, failures, restarts: this.#restarts, code },
        'restarting the Ring client',
      )
    }
    return opts.read === true ? new SourceError('down', reason) : new CameraError(reason)
  }

  /**
   * The network error code ring-client-api logged in the last minute, with no answer from Ring
   * since: this PC couldn't reach Ring. Null otherwise.
   */
  #offline(): string | null {
    const net = this.#lastNetwork
    if (net === null || performance.now() - net.at >= NETWORK_FRESH_MS) return null
    const http = this.#lastHttp
    return http !== null && http.at > net.at ? null : net.code
  }

  async cameras(ctx: PluginContext): Promise<SourceCamera[]> {
    // getCameras keeps its first answer, a failure too: a failed one needs a new client.
    const list = await this.#call(ctx, READ_MS, (api) => api.getCameras(), {
      read: true,
      restartOnFailure: true,
    })
    this.#cameras = new Map(list.map((c) => [String(c.id), c]))
    const out = list
      .map((c) => ({
        id: String(c.id),
        name: c.name,
        model: c.model ?? null,
        battery: typeof c.batteryLevel === 'number' ? c.batteryLevel : null,
        onBattery: c.operatingOnBattery,
      }))
      .filter((c) => RING_ID.test(c.id))
    for (const c of out) this.names.add(c.name)
    return out
  }

  async #camera(ctx: PluginContext, id: string): Promise<RingCameraLike> {
    if (!this.#cameras.has(id)) await this.cameras(ctx)
    const camera = this.#cameras.get(id)
    if (camera === undefined) throw new CameraError('Ring has no such camera.')
    return camera
  }

  async history(ctx: PluginContext, camera: SourceCamera, limit: number): Promise<SourceEvent[]> {
    const cam = await this.#camera(ctx, camera.id)
    const res = await this.#call(ctx, READ_MS, () => cam.getEvents({ limit }), { read: true })
    return (res.events ?? []).flatMap((e) => {
      const id = e.ding_id_str ?? ''
      const at = isoOrNull(e.created_at)
      if (!RING_ID.test(id) || at === null) return []
      const detection = e.cv_properties?.detection_type
      return [
        {
          id,
          cameraId: camera.id,
          kind: e.kind ?? 'unknown',
          detection: typeof detection === 'string' && detection !== '' ? detection : null,
          at,
          recording: e.recording_status ?? null,
        },
      ]
    })
  }

  async snapshot(ctx: PluginContext, camera: SourceCamera): Promise<SourcePhoto> {
    const cam = await this.#camera(ctx, camera.id)
    const bytes = await this.#call(ctx, SNAPSHOT_MS, () => cam.getSnapshot())
    const t = (bytes as { timeMillis?: unknown }).timeMillis
    // v0.1: b.timeMillis || tried
    return { data: bytes, takenAt: typeof t === 'number' && t > 0 ? new Date(t) : ctx.now() }
  }

  async clip(ctx: PluginContext, cameraId: string, eventId: string): Promise<Uint8Array | null> {
    let url: string
    try {
      const cam = await this.#camera(ctx, cameraId)
      url = await this.#call(ctx, READ_MS, () =>
        cam.getRecordingUrl(eventId, { transcoded: false }),
      )
    } catch (err) {
      if (err instanceof SourceError) throw err
      // v0.1 answered any failure here with "needs a Ring Protect subscription".
      ctx.log.info({ event: eventId }, 'Ring has no clip for the event')
      return null
    }
    if (typeof url !== 'string' || url === '') return null
    // The recording URL is signed: it's used once, never kept or logged.
    let res: Response
    try {
      res = await this.#fetch(url, {
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(CLIP_MS)]),
      })
    } catch (err) {
      if (ctx.signal.aborted) throw err
      throw new CameraError("Couldn't download the clip from Ring.")
    }
    if (!res.ok) {
      await res.body?.cancel()
      throw new CameraError(`Couldn't download the clip from Ring (HTTP ${String(res.status)}).`)
    }
    const bytes = await readAtMost(res, MAX_BLOB_BYTES)
    if (bytes === null) {
      ctx.log.info({ event: eventId }, 'Ring clip too big to keep; not read')
      throw new CameraError(CLIP_TOO_BIG)
    }
    return bytes
  }

  async liveStart(ctx: PluginContext, cameraId: string, offer: string): Promise<LiveSession> {
    await this.sweep(ctx)
    const cam = await this.#camera(ctx, cameraId)
    return await this.#call(ctx, LIVE_MS, async () => {
      const session = cam.createSimpleWebRtcSession()
      const answer = await session.start(offer)
      this.#sessions.set(session.sessionId, { session, startedAt: ctx.now().getTime() })
      ctx.log.info({ camera: cameraId, sessions: this.#sessions.size }, 'live view started')
      return { session: session.sessionId, answer }
    })
  }

  async liveEnd(ctx: PluginContext, id: string): Promise<void> {
    const live = this.#sessions.get(id)
    if (live === undefined) return
    this.#sessions.delete(id)
    try {
      await within(live.session.end(), END_MS, ctx.signal)
      ctx.log.info({ sessions: this.#sessions.size }, 'live view ended')
    } catch (err) {
      ctx.log.warn(
        { kind: err instanceof Error ? err.name : typeof err },
        "Ring didn't confirm the end of live view",
      )
    }
  }

  async sweep(ctx: PluginContext): Promise<void> {
    const now = ctx.now().getTime()
    const old = [...this.#sessions.entries()].filter(([, s]) => now - s.startedAt > LIVE_MAX_MS)
    for (const [id] of old) await this.liveEnd(ctx, id)
    if (old.length > 0) ctx.log.info({ ended: old.length }, 'ended live views left open')
  }

  /** Live sessions open now; for tests. */
  get liveSessions(): number {
    return this.#sessions.size
  }
}
