// ctx.browser (ADR-0051, #1015): a signed-in page from the owner's own browser, for a portal
// that declares the page's host in its manifest's `browserHosts`. The Silas extension in that
// browser connects through its native messaging host (tools/browser-host.ts), which holds the
// link's `browser`-scoped token and opens /v1/browser/socket; this service is core's end of it.
//
// Every ask is checked before it leaves: https only, exactly a host the calling portal declared,
// no user info, no port, and GET only (there is no way to ask for anything else). Asks wait in one
// queue per host at a person's pace (PACE), shared by every portal and counted from the call
// audit, so neither a second portal nor a restart resets it. The page goes to the caller and
// nowhere else: the log and the audit hold the portal, the host, the status, the bytes and the
// milliseconds, never the path, the query or any of the page, and no error message names them.
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  BROWSER_TIMEOUT_MS,
  BrowserError,
  MAX_BROWSER_PAGE_BYTES,
  type BrowserErrorCode,
  type BrowserPage,
  type BrowserState,
  type PluginBrowser,
} from '@silas/sdk'
import { z } from 'zod'
import type { Logger } from '../log.ts'

/** A person's pace, per host, whichever portals ask. */
export const PACE = Object.freeze({
  /** At least this long between two pages on one host. */
  gapMs: 3_000,
  /** At most this many pages on one host in an hour, and in a day. */
  perHour: 60,
  perDay: 300,
  /** At most this many asks of one portal waiting or under way at once. */
  waitingPerPortal: 2,
})

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** The call audit's action for a page of a host: `browser:<host>`, never a path. */
export const auditAction = (host: string): string => `browser:${host}`

/** Refusals decided before an ask leaves: they don't count toward the pace. */
export const BEFORE_LEAVING: readonly BrowserErrorCode[] = Object.freeze([
  'not-linked',
  'away',
  'host-not-declared',
  'host-not-allowed',
  'paused',
  'too-many',
])

/** The largest piece of a page in one socket message, under core's socket limit. */
export const PIECE_CHARS = 8_192

/** What the extension (through its host program) sends core. */
export const FromExtension = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('hello'),
    version: z.string().regex(/^\d{1,5}(\.\d{1,5}){0,3}$/),
    allowed: z.array(z.string().max(253)).max(500),
    paused: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('state'),
    allowed: z.array(z.string().max(253)).max(500),
    paused: z.boolean(),
  }),
  /** The extension refused an ask, or the browser's fetch failed. */
  z.strictObject({
    type: z.literal('refused'),
    id: z.string().max(64),
    code: z.enum(['host-not-allowed', 'paused', 'timeout', 'too-big']),
  }),
  /** One piece of a page; the first carries the status and the final URL, the last `done`. */
  z.strictObject({
    type: z.literal('piece'),
    id: z.string().max(64),
    seq: z.int().min(0),
    status: z.int().min(100).max(599).optional(),
    url: z.string().max(8_192).optional(),
    text: z.string().max(PIECE_CHARS),
    done: z.boolean(),
  }),
])
export type FromExtension = z.infer<typeof FromExtension>

/** What core sends the extension: an ask, or to reload itself when a newer one is staged. */
export type ToExtension = { type: 'ask'; id: string; url: string } | { type: 'reload' }

/** The extension's end, as the socket route gives it. */
export interface ExtensionLink {
  send(message: ToExtension): void
  close(): void
}

/** One fetch, for the audit: no path, no query, no page. */
export interface BrowserFetchRow {
  at: string
  plugin: string
  host: string
  /** The HTTP status, or the BrowserError code. */
  outcome: string
  ms: number
  causeId: string
}

export interface BrowserServiceDeps {
  log: Logger
  /** Whether a browser is linked to this home (a `browser` token exists). */
  linked: () => boolean
  /** The extension version staged with this build, or null: an older one is told to reload. */
  stagedVersion?: string | null
  /** Audits one fetch or refusal; nothing when not given. */
  record?: (row: BrowserFetchRow) => Promise<void>
  /** When the pages of a host that left since `since` started, from the audit, for the pace. */
  pastFetches?: (host: string, since: string) => Promise<readonly number[]>
  now?: () => number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** What a door shows of the link: `cli doctor` and the hub's Settings page. */
export interface BrowserLinkView {
  linked: boolean
  connected: boolean
  version: string | null
  paused: boolean
  allowed: readonly string[]
  lastSeenAt: string | null
}

/** Something that gives each portal its ctx.browser: the extension, or the dev fake. */
export interface BrowserSource {
  forPlugin(
    id: string,
    hosts: readonly string[],
    signal: AbortSignal,
    causeId: string,
  ): PluginBrowser
  view(): BrowserLinkView
}

/**
 * Checks an ask before it leaves: the host it is for, or the refusal. A URL that doesn't parse,
 * isn't https, names a user, a password or a port, or is on a host the portal didn't declare
 * is `host-not-declared`. The URL that leaves is core's own parse of it (`href`), never the
 * portal's string, so the extension checks the very URL core checked.
 */
export function checkAsk(
  url: string,
  declared: readonly string[],
): { host: string; href: string } | BrowserError {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return new BrowserError('host-not-declared', 'That is not a URL.')
  }
  if (u.protocol !== 'https:') return new BrowserError('host-not-declared', 'Only https pages.')
  if (u.username !== '' || u.password !== '') {
    return new BrowserError('host-not-declared', 'A URL with a user or password is refused.')
  }
  if (u.port !== '') return new BrowserError('host-not-declared', 'A URL with a port is refused.')
  if (!declared.includes(u.hostname)) {
    return new BrowserError('host-not-declared', "That host isn't one the portal declared.")
  }
  return { host: u.hostname, href: u.href }
}

/** Whether a final URL stayed on the host that was asked for, over https. */
export function stayedOn(finalUrl: string, host: string): boolean {
  try {
    const u = new URL(finalUrl)
    return (
      u.protocol === 'https:' &&
      u.hostname === host &&
      u.username === '' &&
      u.password === '' &&
      u.port === ''
    )
  } catch {
    return false
  }
}

/** -1, 0 or 1, comparing dotted versions such as "0.1.2" by number. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return Math.sign(d)
  }
  return 0
}

interface Pending {
  host: string
  bytes: number
  parts: string[]
  status: number | null
  url: string | null
  next: number
  resolve: (page: BrowserPage) => void
  reject: (err: BrowserError) => void
}

interface HostQueue {
  /** When the next page may start. */
  next: number
  /** When each page of the last day started (or will), oldest first. */
  starts: number[]
  seeded: Promise<void> | null
}

const sleepFor = (ms: number, signal: AbortSignal): Promise<void> =>
  ms <= 0 ? Promise.resolve() : delay(ms, undefined, { signal })

export class BrowserService implements BrowserSource {
  readonly #log: Logger
  readonly #linked: () => boolean
  readonly #staged: string | null
  readonly #record: ((row: BrowserFetchRow) => Promise<void>) | null
  readonly #past: ((host: string, since: string) => Promise<readonly number[]>) | null
  readonly #now: () => number
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>
  #link: ExtensionLink | null = null
  #version: string | null = null
  #allowed: readonly string[] = []
  #paused = false
  #lastSeen: number | null = null
  readonly #pending = new Map<string, Pending>()
  readonly #queues = new Map<string, HostQueue>()
  readonly #waiting = new Map<string, number>()

  constructor(deps: BrowserServiceDeps) {
    this.#log = deps.log.child({ part: 'browser' })
    this.#linked = deps.linked
    this.#staged = deps.stagedVersion ?? null
    this.#record = deps.record ?? null
    this.#past = deps.pastFetches ?? null
    this.#now = deps.now ?? (() => Date.now())
    this.#sleep = deps.sleep ?? sleepFor
  }

  view(): BrowserLinkView {
    return {
      linked: this.#linked(),
      connected: this.#link !== null,
      version: this.#version,
      paused: this.#paused,
      allowed: [...this.#allowed],
      lastSeenAt: this.#lastSeen === null ? null : new Date(this.#lastSeen).toISOString(),
    }
  }

  /**
   * An extension connected: it takes over from any other (one at a time). Answers what the
   * socket hands each message to, and what it calls when the socket closes.
   */
  attach(link: ExtensionLink): { receive: (raw: string) => void; detach: () => void } {
    const old = this.#link
    this.#link = link
    if (old !== null) {
      this.#failAll('away', 'Another browser connection took over.')
      old.close()
    }
    this.#log.info({}, 'browser extension connected')
    return {
      receive: (raw) => {
        if (this.#link === link) this.#receive(link, raw)
      },
      detach: () => {
        if (this.#link !== link) return
        this.#link = null
        this.#failAll('away', 'The browser went away.')
        this.#log.info({}, 'browser extension went away')
      },
    }
  }

  #receive(link: ExtensionLink, raw: string): void {
    let message: FromExtension
    try {
      message = FromExtension.parse(JSON.parse(raw))
    } catch {
      // Its kind only: what it held could be a page.
      this.#log.warn({}, 'browser extension sent a message core cannot read')
      return
    }
    this.#lastSeen = this.#now()
    switch (message.type) {
      case 'hello':
        this.#version = message.version
        this.#allowed = message.allowed
        this.#paused = message.paused
        this.#log.info(
          { version: message.version, hosts: message.allowed.length, paused: message.paused },
          'browser extension said hello',
        )
        if (this.#staged !== null && compareVersions(message.version, this.#staged) < 0) {
          link.send({ type: 'reload' })
        }
        return
      case 'state':
        this.#allowed = message.allowed
        this.#paused = message.paused
        return
      case 'refused': {
        const p = this.#pending.get(message.id)
        if (p === undefined) return
        this.#pending.delete(message.id)
        p.reject(new BrowserError(message.code, refusedText[message.code]))
        return
      }
      case 'piece':
        this.#piece(message)
        return
    }
  }

  #piece(m: Extract<FromExtension, { type: 'piece' }>): void {
    const p = this.#pending.get(m.id)
    if (p === undefined) return
    if (m.seq !== p.next) {
      this.#pending.delete(m.id)
      p.reject(new BrowserError('timeout', 'The page arrived out of order.'))
      return
    }
    p.next += 1
    if (m.status !== undefined) p.status = m.status
    if (m.url !== undefined) p.url = m.url
    p.bytes += Buffer.byteLength(m.text, 'utf8')
    if (p.bytes > MAX_BROWSER_PAGE_BYTES) {
      this.#pending.delete(m.id)
      p.reject(new BrowserError('too-big', 'The page is bigger than core takes.'))
      return
    }
    p.parts.push(m.text)
    if (!m.done) return
    this.#pending.delete(m.id)
    if (p.status === null || p.url === null) {
      p.reject(new BrowserError('timeout', 'The page came without its status.'))
    } else if (!stayedOn(p.url, p.host)) {
      p.reject(new BrowserError('left-host', 'The page redirected to another host.'))
    } else {
      p.resolve({ status: p.status, url: p.url, html: p.parts.join('') })
    }
  }

  #failAll(code: BrowserErrorCode, message: string): void {
    for (const [id, p] of this.#pending) {
      this.#pending.delete(id)
      p.reject(new BrowserError(code, message))
    }
  }

  forPlugin(
    id: string,
    hosts: readonly string[],
    signal: AbortSignal,
    causeId: string,
  ): PluginBrowser {
    const declared = [...hosts]
    return {
      state: () => {
        const linked = this.#linked()
        const state: BrowserState = {
          linked,
          away: linked && this.#link === null,
          allowed: declared.filter((h) => this.#allowed.includes(h)),
          lastSeenAt: this.#lastSeen === null ? null : new Date(this.#lastSeen).toISOString(),
        }
        return Promise.resolve(state)
      },
      get: (url, opts) => {
        const signals = opts?.signal === undefined ? [signal] : [signal, opts.signal]
        return this.#get(id, declared, url, AbortSignal.any(signals), causeId)
      },
    }
  }

  async #get(
    plugin: string,
    declared: readonly string[],
    url: string,
    signal: AbortSignal,
    causeId: string,
  ): Promise<BrowserPage> {
    const t0 = this.#now()
    const checked = checkAsk(url, declared)
    // A refused host is audited by what the portal declared, never by the URL it asked for.
    const host = checked instanceof BrowserError ? 'undeclared' : checked.host
    /** Logs and audits one outcome; `at` is when the ask left, for the pace after a restart. */
    const finish = async (outcome: string, bytes: number, at = t0) => {
      const ms = this.#now() - t0
      this.#log.info({ plugin, host, outcome, bytes, ms }, 'browser page')
      if (this.#record === null) return
      try {
        await this.#record({
          at: new Date(at).toISOString(),
          plugin,
          host,
          outcome,
          ms,
          causeId,
        })
      } catch (err) {
        this.#log.error({ plugin, err: err instanceof Error ? err.name : 'unknown' }, 'audit')
      }
    }
    const refuse = async (err: BrowserError): Promise<never> => {
      await finish(err.code, 0)
      throw err
    }
    if (checked instanceof BrowserError) return refuse(checked)
    signal.throwIfAborted()
    const ready = this.#ready(host)
    if (ready !== null) return refuse(ready)
    const waiting = this.#waiting.get(plugin) ?? 0
    if (waiting >= PACE.waitingPerPortal) {
      return refuse(new BrowserError('too-many', 'Too many pages are already waiting.'))
    }
    this.#waiting.set(plugin, waiting + 1)
    try {
      const queue = await this.#queue(host)
      const now = this.#now()
      queue.starts = queue.starts.filter((t) => t > now - DAY_MS)
      const lastHour = queue.starts.filter((t) => t > now - HOUR_MS).length
      if (lastHour >= PACE.perHour || queue.starts.length >= PACE.perDay) {
        return await refuse(new BrowserError('too-many', "The host's page ceiling is reached."))
      }
      const startAt = Math.max(now, queue.next)
      queue.next = startAt + PACE.gapMs
      queue.starts.push(startAt)
      await this.#sleep(startAt - now, signal)
      // The browser may have gone or paused while this ask waited its turn.
      const still = this.#ready(host)
      if (still !== null) return await refuse(still)
      let page: BrowserPage
      try {
        page = await this.#ask(host, checked.href, signal)
      } catch (err) {
        // It left, so it counts toward the pace even when the browser went away under it.
        const code = err instanceof BrowserError ? err.code : 'aborted'
        await finish(BEFORE_LEAVING.includes(code as BrowserErrorCode) ? 'gone' : code, 0, startAt)
        throw err
      }
      await finish(String(page.status), Buffer.byteLength(page.html, 'utf8'), startAt)
      return page
    } finally {
      this.#waiting.set(plugin, (this.#waiting.get(plugin) ?? 1) - 1)
    }
  }

  /** The refusal for a host right now, or null when an ask may leave. */
  #ready(host: string): BrowserError | null {
    if (!this.#linked()) return new BrowserError('not-linked', 'No browser is linked.')
    if (this.#link === null) return new BrowserError('away', 'The browser is not running.')
    if (this.#paused) return new BrowserError('paused', 'The owner paused the extension.')
    if (!this.#allowed.includes(host)) {
      return new BrowserError('host-not-allowed', "The owner hasn't allowed that host.")
    }
    return null
  }

  /** The host's queue, seeded once from the audit so a restart keeps its count. */
  async #queue(host: string): Promise<HostQueue> {
    let q = this.#queues.get(host)
    if (q === undefined) {
      q = { next: 0, starts: [], seeded: null }
      this.#queues.set(host, q)
    }
    const queue = q
    queue.seeded ??= (async () => {
      if (this.#past === null) return
      const since = new Date(this.#now() - DAY_MS).toISOString()
      const past = await this.#past(host, since)
      queue.starts = [...past, ...queue.starts].sort((a, b) => a - b)
      const last = queue.starts.at(-1)
      if (last !== undefined) queue.next = Math.max(queue.next, last + PACE.gapMs)
    })()
    await queue.seeded
    return queue
  }

  #ask(host: string, url: string, signal: AbortSignal): Promise<BrowserPage> {
    const link = this.#link
    if (link === null) return Promise.reject(new BrowserError('away', 'The browser went away.'))
    const id = randomBytes(16).toString('hex')
    return new Promise<BrowserPage>((resolve, reject) => {
      const timer = setTimeout(() => {
        done()
        reject(new BrowserError('timeout', 'The browser gave no answer in time.'))
      }, BROWSER_TIMEOUT_MS)
      timer.unref()
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        this.#pending.delete(id)
      }
      const onAbort = () => {
        done()
        reject(signal.reason as Error)
      }
      this.#pending.set(id, {
        host,
        bytes: 0,
        parts: [],
        status: null,
        url: null,
        next: 0,
        resolve: (page) => {
          done()
          resolve(page)
        },
        reject: (err) => {
          done()
          reject(err)
        },
      })
      signal.addEventListener('abort', onAbort, { once: true })
      link.send({ type: 'ask', id, url })
    })
  }
}

const refusedText: Record<'host-not-allowed' | 'paused' | 'timeout' | 'too-big', string> = {
  'host-not-allowed': "The owner hasn't allowed that host in the browser.",
  paused: 'The owner paused the extension.',
  timeout: "The browser couldn't fetch the page.",
  'too-big': 'The page is bigger than core takes.',
}
