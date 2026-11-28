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
//
// A drawn read (ADR-0052, `getDrawn`) has the extension open the page in a background tab of its
// own and read it once the browser drew it. Core sends one only for a host the portal lists in
// `browserDrawnHosts`, that the extension said the owner turned drawn reading on for, to an
// extension whose hello says it can draw (DRAWN_PROTOCOL); one at a time, in the same queue and
// pace as a fetch. Its selectors are data, length-capped and checked here and in the extension.
//
// A portal's Set-up may ask the extension to show its own page for one declared site (`open`,
// ADR-0053), where the owner presses Allow in the browser's own prompt. It goes to an extension
// whose hello says it can (OPEN_PROTOCOL); with none connected yet it waits, one at a time, for
// 15 minutes, and goes right after the next hello unless that hello already allows the site. It
// opens nothing but the extension's own page and grants nothing.
//
// One browser holds the link (#1033). Every browser of the owner's Windows user reaches the same
// native host and token, so the extension in a second one (Edge beside Chrome, another profile)
// connects too. The first to connect holds the link until it goes away; another is told why
// (`link`, `holder: false`) and closed, and its host tries again each minute, unless its hello
// allows every site the holder allows and more: then it takes the link once. Only the holder is
// asked, and only what it says is kept and shown.
//
// An act (ADR-0054, `act`) has the extension click and type in a tab of its own on a host the
// portal lists in `browserActHosts`, that the extension said the owner switched acting on for,
// to an extension whose hello says it can (ACT_PROTOCOL); only for code that runs in a chain the
// owner started (`ActGrant.owners`), in the same queue and pace as a page, one at a time with
// drawn reads. Its steps are data, checked here and in the extension. `place` (the owner's Buy
// now) presses the place-order control in the tab an act held, only for code that runs for the
// owner's press (`ActGrant.pressed`), and only under a ticket that portal's own act was given.
// The audit holds one row per act or place: the portal, the host, the result and the step count,
// never a selector, a typed value or the page.
//
// A fill with nobody at the PC (ADR-0079): an act with a click's `or` or `expect`, `unseen` or a
// `pace` goes only to an extension whose hello says UNATTENDED_PROTOCOL (else `extension-too-old`;
// any other act still runs on ACT_PROTOCOL), with `pace` on the wire, and `not-confirmed` comes
// back as a stop. A portal may have the extension show its page at the acting switch for one of
// its act hosts (`open`), in a chain the owner started: queued like a Set-up's open while the
// browser is away, and kept at the next hello even for a site already allowed. And it may `wake`
// the linked browser: core starts it through the launcher (through Explorer, never as core's
// child), then waits up to BROWSER_WAKE_MS for the hello; one wake at a time. Both are audited.
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ACT_HOLD_MS,
  ACT_STOP_CODES,
  ACT_TIMEOUT_MS,
  actListsProblem,
  actNeedsUnattended,
  actPaceProblem,
  actStepsProblem,
  BROWSER_TIMEOUT_MS,
  BROWSER_WAKE_MS,
  BrowserError,
  drawnSelectorProblem,
  MAX_BROWSER_PAGE_BYTES,
  MAX_DRAWN_SELECTOR_CHARS,
  type ActOptions,
  type ActResult,
  type ActStep,
  type ActStopCode,
  type BrowserErrorCode,
  type BrowserPage,
  type BrowserState,
  type DrawnOptions,
  type PlaceOptions,
  type PlaceResult,
  type PluginBrowser,
} from '@silas/sdk'
import { z } from 'zod'
import { abortable } from '../abort.ts'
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

/**
 * The extension's protocol that can draw a page. A hello without `protocol` is 1: an extension
 * from before ADR-0052, which only fetches, so core never sends it a drawn ask.
 */
export const DRAWN_PROTOCOL = 2

/** The extension's protocol that can open its own page for one site when core asks (ADR-0053). */
export const OPEN_PROTOCOL = 3

/** The extension's protocol that can act, place and release (ADR-0054). */
export const ACT_PROTOCOL = 4

/**
 * The extension's protocol that takes ADR-0079's steps: a click's `or` and `expect`, `unseen`,
 * and an act's `pace` (`actNeedsUnattended`). An older one is answered `extension-too-old` for
 * such an act; every other act still runs on ACT_PROTOCOL.
 */
export const UNATTENDED_PROTOCOL = 5

/** How long a place may take once it left: the press, then the page it led to. */
export const PLACE_TIMEOUT_MS = 45_000

/**
 * What a portal's code may do with the owner's browser beyond reading (ADR-0054), as the plugin
 * host decides it for one context: the hosts its manifest acts on, whether the code runs in a
 * chain the owner started (an act may go), and whether it runs for the owner's press (a place may
 * go: a press in the body over the owner's HTTP door, or a button under the portal's own alert).
 */
export interface ActGrant {
  hosts: readonly string[]
  owners: boolean
  pressed: boolean
}

/** No acting: what a context gets when the host says nothing. */
export const NO_ACT: ActGrant = Object.freeze({ hosts: [], owners: false, pressed: false })

/** How long an `open` waits for the extension to connect (the owner loading it, ADR-0053). */
export const OPEN_WAIT_MS = 15 * 60_000

/** What `open(host)` did: sent now, waiting for the extension, or waiting for its Reload. */
export type OpenResult = 'sent' | 'waiting' | 'too-old'

/** Why core refused a connection (#1033): another browser holds the link. */
export type LinkRefusal = 'another-browser'

/**
 * How long a refused connection has to say hello before it is closed: its version is all core
 * reads of it, so one older than this build's is told to reload and comes back able to say why.
 */
export const REFUSED_HELLO_MS = 5_000

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/**
 * The call audit's action for a page of a host, never a path: `browser:<host>` for a fetch and
 * `browser-drawn:<host>` for a drawn read (the audit's flag). The pace counts both.
 */
export const auditAction = (host: string, drawn = false): string =>
  `${drawn ? 'browser-drawn' : 'browser'}:${host}`

/**
 * The call audit's action for an act or a place on a host (ADR-0054), or a portal's open of the
 * acting switch's page there (ADR-0079); the pace counts acts. A wake starts the browser for no
 * host: `browser-wake`.
 */
export const actAuditAction = (host: string, kind: 'act' | 'place' | 'open' | 'wake'): string =>
  kind === 'wake' ? 'browser-wake' : `browser-${kind}:${host}`

/** Refusals decided before an ask leaves: they don't count toward the pace. */
export const BEFORE_LEAVING: readonly BrowserErrorCode[] = Object.freeze([
  'not-linked',
  'away',
  'host-not-declared',
  'host-not-allowed',
  'paused',
  'too-many',
  'drawn-not-declared',
  'drawn-not-granted',
  'extension-too-old',
  'bad-selector',
  'act-not-declared',
  'act-not-granted',
  'not-owners',
  'not-pressed',
  'bad-step',
  'not-held',
])

/** What the extension answers before an act opened anything: a refusal, not a stop. */
const BEFORE_OPENING: ReadonlySet<string> = new Set([
  'bad-step',
  'host-not-allowed',
  'paused',
  'act-not-granted',
  'too-many',
])

/** Every code the extension's `acted` may carry. */
const ACTED_CODES = [
  'host-not-allowed',
  'paused',
  'act-not-granted',
  'too-many',
  'bad-step',
  'timeout',
  'too-big',
  'left-host',
  'needs-sign-in',
  'control-not-found',
  'buy-control',
  'refused-field',
  'not-held',
  'changed',
  'place-limit',
  'not-a-place-control',
  // A click's `expect` never showed (ADR-0079, protocol 5): a stop.
  'not-confirmed',
] as const satisfies readonly BrowserErrorCode[]

/** The largest piece of a page in one socket message, under core's socket limit. */
export const PIECE_CHARS = 8_192

const Hosts = z.array(z.string().max(253)).max(500)

/** What the extension (through its host program) sends core. */
export const FromExtension = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('hello'),
    version: z.string().regex(/^\d{1,5}(\.\d{1,5}){0,3}$/),
    /** What the extension can do: absent (1) fetches only; DRAWN_PROTOCOL draws too. */
    protocol: z.int().min(1).max(1_000).optional(),
    allowed: Hosts,
    /** The sites the owner turned drawn reading on for, with `scripting` granted. */
    drawn: Hosts.optional(),
    /** The sites the owner let Silas click and type on (ACT_PROTOCOL, ADR-0054). */
    acting: Hosts.optional(),
    paused: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('state'),
    allowed: Hosts,
    drawn: Hosts.optional(),
    acting: Hosts.optional(),
    paused: z.boolean(),
  }),
  /** The answer to an act, a place or a release; the page follows in pieces when `page`. */
  z.strictObject({
    type: z.literal('acted'),
    id: z.string().max(64),
    ran: z.int().min(0).max(64),
    end: z.enum(['closed', 'handed-over', 'held']),
    ticket: z
      .string()
      .regex(/^[\w-]{1,64}$/)
      .nullable(),
    code: z.enum(ACTED_CODES).nullable(),
    page: z.boolean(),
  }),
  /** The extension refused an ask, or the browser's fetch or drawn read failed. */
  z.strictObject({
    type: z.literal('refused'),
    id: z.string().max(64),
    code: z.enum([
      'host-not-allowed',
      'paused',
      'timeout',
      'too-big',
      'drawn-not-granted',
      'too-many',
      'bad-selector',
    ]),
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
type RefusedCode = Extract<FromExtension, { type: 'refused' }>['code']
type Acted = Extract<FromExtension, { type: 'acted' }>

/**
 * What core sends the extension: a fetch (`ask`), a drawn read (`draw`, which an extension from
 * before ADR-0052 ignores rather than fetches), to reload itself when a newer one is staged, or
 * to show its own page for one declared site (`open`, ADR-0053: the owner's Allow is there). And,
 * as it connects, whether this browser holds the link (`link`, #1033): the holder hears `true`, a
 * second browser `false` with the reason, then the socket closes. An older extension ignores
 * `link` (no protocol is needed for it: it asks nothing of the extension).
 */
export type ToExtension =
  | { type: 'ask'; id: string; url: string }
  | { type: 'draw'; id: string; url: string; ready: string | null; gone: string | null }
  | { type: 'reload' }
  /** With `switch: 'act'` (ADR-0079), the page opens at "Let Silas click and type on this site". */
  | { type: 'open'; host: string; switch?: 'act' }
  | {
      type: 'act'
      id: string
      steps: readonly ActStep[]
      never: readonly string[]
      end: 'close' | 'hand-over' | 'hold'
      onStop: 'close' | 'hand-over'
      /** The fixed wait before each page after the first (ADR-0079); left out when 0. */
      pace?: number
    }
  | {
      type: 'place'
      id: string
      ticket: string
      control: string
      expect: readonly { selector: string; text: string }[]
    }
  | { type: 'release'; id: string; ticket: string; how: 'hand-over' | 'close' }
  | { type: 'link'; holder: true }
  | { type: 'link'; holder: false; reason: LinkRefusal }

/** The extension's end, as the socket route gives it. */
export interface ExtensionLink {
  send(message: ToExtension): void
  /** Closes it: another browser holds the link, or took it (#1033). */
  close(): void
}

/** What the socket hands each message to, and what it calls when the socket closes. */
export interface LinkHandle {
  receive: (raw: string) => void
  detach: () => void
}

/** One fetch or drawn read, for the audit: no path, no query, no page. */
export interface BrowserFetchRow {
  at: string
  plugin: string
  host: string
  /** Whether the page was drawn in the extension's tab (ADR-0052) or fetched. */
  drawn: boolean
  /**
   * An act or a place (ADR-0054) rather than a page, its outcome with the step count; or a
   * portal's open of the acting switch's page, or a wake of the browser (ADR-0079).
   */
  kind?: 'act' | 'place' | 'open' | 'wake'
  /** The HTTP status, or the BrowserError code; for an act "<result> <ran>/<steps>". */
  outcome: string
  ms: number
  causeId: string
}

/** What the extension last said of itself, for `cli browser status` and the doctor. */
export interface ExtensionSeen {
  at: string
  version: string
  protocol: number
  allowed: readonly string[]
  drawn: readonly string[]
  /** The sites the owner let Silas click and type on (ADR-0054); absent before protocol 4. */
  acting?: readonly string[]
  paused: boolean
}

export interface BrowserServiceDeps {
  log: Logger
  /** Whether a browser is linked to this home (a `browser` token exists). */
  linked: () => boolean
  /** The extension version staged with this build, or null: an older one is told to reload. */
  stagedVersion?: string | null
  /** The hosts the loaded portals declare drawn, for the hub's card. */
  drawnSites?: readonly string[]
  /** The hosts the loaded portals act on (`browserActHosts`), for the hub's card. */
  actSites?: readonly string[]
  /** Audits one fetch or refusal; nothing when not given. */
  record?: (row: BrowserFetchRow) => Promise<void>
  /** When the pages of a host that left since `since` started, from the audit, for the pace. */
  pastFetches?: (host: string, since: string) => Promise<readonly number[]>
  /** Keeps what the extension said of itself at each hello and state; nothing when not given. */
  remember?: (seen: ExtensionSeen) => Promise<void>
  /**
   * Starts the linked browser for a wake (ADR-0079): through Explorer, never as core's child
   * (browser-launcher.ts). Answers whether it runs now; none when not given, so nothing starts.
   */
  launch?: () => Promise<boolean>
  now?: () => number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** What a door shows of the link: `cli doctor` and the hub's Settings page. */
export interface BrowserLinkView {
  linked: boolean
  connected: boolean
  version: string | null
  /** The connected extension's protocol (DRAWN_PROTOCOL draws), or null when none said hello. */
  protocol: number | null
  paused: boolean
  allowed: readonly string[]
  /** The sites the owner turned drawn reading on for in the extension. */
  drawn: readonly string[]
  /** The sites a loaded portal declares drawn (`browserDrawnHosts`). */
  drawnSites: readonly string[]
  /** The sites the owner let Silas click and type on in the extension (ADR-0054). */
  acting: readonly string[]
  /** The sites a loaded portal acts on (`browserActHosts`). */
  actSites: readonly string[]
  lastSeenAt: string | null
  /** The site whose page the extension opens as soon as it connects (ADR-0053), or null. */
  opening: string | null
}

/** Something that gives each portal its ctx.browser: the extension, or the dev fake. */
export interface BrowserSource {
  forPlugin(
    id: string,
    hosts: readonly string[],
    signal: AbortSignal,
    causeId: string,
    drawnHosts?: readonly string[],
    /** Acting (ADR-0054): none unless the host grants it for this context. */
    act?: ActGrant,
  ): PluginBrowser
  view(): BrowserLinkView
  /**
   * Has the extension show its own page for `host` (ADR-0053), where the owner presses Allow.
   * The caller checked that a portal declares the host.
   */
  open(host: string): OpenResult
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

/** A drawn ask's selectors as they leave, or the refusal: strings, capped, no control characters. */
export function checkSelectors(
  opts: DrawnOptions | undefined,
): { ready: string | null; gone: string | null } | BrowserError {
  const out = { ready: opts?.ready ?? null, gone: opts?.gone ?? null }
  for (const selector of [out.ready, out.gone]) {
    if (selector === null) continue
    if (typeof selector !== 'string' || drawnSelectorProblem(selector) !== null) {
      return new BrowserError(
        'bad-selector',
        `A drawn read's selector must be plain text of at most ${String(MAX_DRAWN_SELECTOR_CHARS)} characters.`,
      )
    }
  }
  return out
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

/**
 * A hello's version and sites, or null for any other message: all core reads of a refused
 * connection, to compare its sites with the holder's and tell an older one to reload.
 */
function helloOf(raw: string): { version: string; allowed: readonly string[] } | null {
  try {
    const message = FromExtension.parse(JSON.parse(raw))
    return message.type === 'hello' ? { version: message.version, allowed: message.allowed } : null
  } catch {
    return null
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

/** What a drawn ask carries, once checked. */
interface DrawnAsk {
  ready: string | null
  gone: string | null
}

const sleepFor = (ms: number, signal: AbortSignal): Promise<void> =>
  ms <= 0 ? Promise.resolve() : delay(ms, undefined, { signal })

export class BrowserService implements BrowserSource {
  readonly #log: Logger
  readonly #linked: () => boolean
  readonly #staged: string | null
  readonly #drawnSites: readonly string[]
  readonly #actSites: readonly string[]
  readonly #record: ((row: BrowserFetchRow) => Promise<void>) | null
  readonly #past: ((host: string, since: string) => Promise<readonly number[]>) | null
  readonly #remember: ((seen: ExtensionSeen) => Promise<void>) | null
  readonly #launch: (() => Promise<boolean>) | null
  readonly #now: () => number
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>
  /** The wake under way (ADR-0079): one at a time, a second caller joins it. */
  #waking: Promise<boolean> | null = null
  /** Who waits for the next hello: a wake. */
  readonly #helloWaiters = new Set<() => void>()
  #link: ExtensionLink | null = null
  #version: string | null = null
  #protocol = 1
  #allowed: readonly string[] = []
  #drawn: readonly string[] = []
  #acting: readonly string[] = []
  #paused = false
  #lastSeen: number | null = null
  /** The acts and places under way, by id: their answer, then a page in pieces when they read one. */
  readonly #acts = new Map<
    string,
    {
      host: string
      resolve: (a: { acted: Acted; page: BrowserPage | null }) => void
      reject: (e: Error) => void
    }
  >()
  /** The holds an act was given, by ticket: only the portal whose act it was may place or release. */
  readonly #tickets = new Map<string, { plugin: string; host: string; at: number }>()
  /** How many connections were refused while this holder held the link (#1033): a count only. */
  #refused = 0
  /**
   * The one `open` waiting for the extension, until when (ADR-0053), and whether it asks for the
   * acting switch (ADR-0079): that one goes even to a site already allowed.
   */
  #opening: { host: string; until: number; toSwitch: boolean } | null = null
  readonly #pending = new Map<string, Pending>()
  readonly #queues = new Map<string, HostQueue>()
  readonly #waiting = new Map<string, number>()
  /** The drawn read under way, if any: one at a time, whichever host. */
  #drawTail: Promise<void> = Promise.resolve()

  constructor(deps: BrowserServiceDeps) {
    this.#log = deps.log.child({ part: 'browser' })
    this.#linked = deps.linked
    this.#staged = deps.stagedVersion ?? null
    this.#drawnSites = [...(deps.drawnSites ?? [])]
    this.#actSites = [...(deps.actSites ?? [])]
    this.#record = deps.record ?? null
    this.#past = deps.pastFetches ?? null
    this.#remember = deps.remember ?? null
    this.#launch = deps.launch ?? null
    this.#now = deps.now ?? (() => Date.now())
    this.#sleep = deps.sleep ?? sleepFor
  }

  view(): BrowserLinkView {
    return {
      linked: this.#linked(),
      connected: this.#link !== null,
      version: this.#version,
      protocol: this.#version === null ? null : this.#protocol,
      paused: this.#paused,
      allowed: [...this.#allowed],
      drawn: this.#drawnNow(),
      drawnSites: [...this.#drawnSites],
      acting: this.#actingNow(),
      actSites: [...this.#actSites],
      lastSeenAt: this.#lastSeen === null ? null : new Date(this.#lastSeen).toISOString(),
      opening: this.#waitingOpen()?.host ?? null,
    }
  }

  /** The sites acting is on for now: switched on, drawn reading on, and still allowed. */
  #actingNow(): string[] {
    const drawn = this.#drawnNow()
    return this.#acting.filter((h) => drawn.includes(h))
  }

  /** The `open` still waiting, or null once it went or its 15 minutes passed. */
  #waitingOpen(): { host: string; toSwitch: boolean } | null {
    if (this.#opening !== null && this.#now() > this.#opening.until) this.#opening = null
    return this.#opening
  }

  open(host: string): OpenResult {
    return this.#openPage(host, false)
  }

  /** The extension's page for `host`, at the acting switch with `toSwitch`: sent, or queued. */
  #openPage(host: string, toSwitch: boolean): OpenResult {
    const link = this.#link
    if (link !== null && this.#version !== null && this.#protocol >= OPEN_PROTOCOL) {
      this.#opening = null
      this.#sendOpen(link, host, toSwitch)
      return 'sent'
    }
    // One at a time: the latest press wins. It goes at the next hello that can take it.
    this.#opening = { host, until: this.#now() + OPEN_WAIT_MS, toSwitch }
    if (link === null || this.#version === null) return 'waiting'
    // An extension from before ADR-0053: the Reload the hello asked for brings one that can.
    if (this.#staged !== null && compareVersions(this.#version, this.#staged) < 0) {
      link.send({ type: 'reload' })
    }
    return 'too-old'
  }

  #sendOpen(link: ExtensionLink, host: string, toSwitch: boolean): void {
    link.send(toSwitch ? { type: 'open', host, switch: 'act' } : { type: 'open', host })
    this.#log.info({ host, toSwitch }, 'asked the extension to open its page')
  }

  /**
   * After a hello or a state: the waiting `open` goes, or a Set-up's is dropped once its site is
   * allowed. One for the acting switch stays: an allowed site can still have acting off.
   */
  #sendOpening(link: ExtensionLink): void {
    const waiting = this.#waitingOpen()
    if (waiting === null) return
    if (!waiting.toSwitch && this.#allowed.includes(waiting.host)) {
      this.#opening = null
      return
    }
    if (this.#protocol < OPEN_PROTOCOL) return
    this.#opening = null
    this.#sendOpen(link, waiting.host, waiting.toSwitch)
  }

  /** The sites drawn reading is on for now: granted, and still allowed. */
  #drawnNow(): string[] {
    return this.#drawn.filter((h) => this.#allowed.includes(h))
  }

  /**
   * An extension connected. The first to connect holds the link until it goes away, and hears so
   * (#1033; one link per Windows user, ADR-0051); one that connects while another holds it is
   * refused (#refuse), unless its hello allows more sites. Answers what the socket hands each
   * message to, and what it calls when the socket closes.
   */
  attach(link: ExtensionLink): LinkHandle {
    return this.#link === null ? this.#hold(link) : this.#refuse(link)
  }

  /** `link` holds the link now, and hears so; until its hello it is taken to fetch only. */
  #hold(link: ExtensionLink): LinkHandle {
    this.#link = link
    this.#refused = 0
    // Until this one says hello, it is taken to be one that only fetches.
    this.#version = null
    this.#protocol = 1
    this.#drawn = []
    this.#acting = []
    link.send({ type: 'link', holder: true })
    this.#log.info({}, 'browser extension connected')
    return {
      receive: (raw) => {
        if (this.#link === link) this.#receive(link, raw)
      },
      detach: () => {
        if (this.#link !== link) return
        this.#link = null
        this.#failAll('away', 'The browser went away.')
        this.#log.info({ refused: this.#refused }, 'browser extension went away')
      },
    }
  }

  /**
   * Another browser holds the link: this one hears why and waits for its hello. A hello that
   * allows every site the holder allows and more takes the link once (#handOver): the browser the
   * owner allowed sites in, say, after a second one with nothing allowed connected first. Any
   * other is closed, and its host tries again in a minute: it is sent nothing of the holder's, and
   * nothing it says is kept, shown or logged. Core reads only its hello's sites, to compare them,
   * and version, so one older than this build's is told to reload (and comes back able to say why
   * in its menu). Without a hello in REFUSED_HELLO_MS it is closed anyway. The log has the first
   * refusal while one browser holds the link, and the count when it goes.
   */
  #refuse(link: ExtensionLink): LinkHandle {
    link.send({ type: 'link', holder: false, reason: 'another-browser' })
    this.#refused += 1
    if (this.#refused === 1) this.#log.info({}, 'another browser was refused the link')
    let open = true
    let held: LinkHandle | null = null
    const end = () => {
      if (!open) return
      open = false
      clearTimeout(timer)
      link.close()
    }
    const timer = setTimeout(end, REFUSED_HELLO_MS)
    timer.unref()
    return {
      receive: (raw) => {
        if (held !== null) {
          held.receive(raw)
          return
        }
        if (!open) return
        const hello = helloOf(raw)
        if (hello === null) return
        if (this.#link === null || this.#allowsMore(hello.allowed)) {
          open = false
          clearTimeout(timer)
          held = this.#handOver(link)
          // Its hello is the holder's word now.
          held.receive(raw)
          return
        }
        if (this.#staged !== null && compareVersions(hello.version, this.#staged) < 0) {
          link.send({ type: 'reload' })
        }
        end()
      },
      detach: () => {
        open = false
        clearTimeout(timer)
        held?.detach()
      },
    }
  }

  /**
   * Whether a refused hello's sites hold every site the holder allows and at least one more. A
   * holder that has not said hello yet allows none. Equal or fewer: the first keeps the link.
   */
  #allowsMore(allowed: readonly string[]): boolean {
    const theirs = new Set(allowed)
    const holders = this.#version === null ? [] : this.#allowed
    return holders.every((h) => theirs.has(h)) && [...theirs].some((h) => !holders.includes(h))
  }

  /**
   * Hands the link to `link` (#1033): the holder hears it no longer holds it, its asks fail as
   * `away`, and it is closed; its host tries again in a minute, and is refused while it allows
   * less. With the holder already gone, `link` simply takes the link.
   */
  #handOver(link: ExtensionLink): LinkHandle {
    const old = this.#link
    if (old !== null) {
      this.#link = null
      old.send({ type: 'link', holder: false, reason: 'another-browser' })
      this.#failAll('away', 'A browser that allows more sites took the link.')
      old.close()
      this.#log.info({ refused: this.#refused }, 'a browser that allows more sites took the link')
    }
    return this.#hold(link)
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
        this.#protocol = message.protocol ?? 1
        this.#allowed = message.allowed
        this.#drawn = this.#protocol >= DRAWN_PROTOCOL ? (message.drawn ?? []) : []
        this.#acting = this.#protocol >= ACT_PROTOCOL ? (message.acting ?? []) : []
        this.#paused = message.paused
        this.#log.info(
          {
            version: message.version,
            protocol: this.#protocol,
            hosts: message.allowed.length,
            drawn: this.#drawn.length,
            acting: this.#acting.length,
            paused: message.paused,
          },
          'browser extension said hello',
        )
        if (this.#staged !== null && compareVersions(message.version, this.#staged) < 0) {
          link.send({ type: 'reload' })
        }
        this.#sendOpening(link)
        this.#tellSeen()
        // A wake waits for this hello (ADR-0079).
        for (const waiter of this.#helloWaiters) waiter()
        this.#helloWaiters.clear()
        return
      case 'state':
        this.#allowed = message.allowed
        this.#drawn = this.#protocol >= DRAWN_PROTOCOL ? (message.drawn ?? []) : []
        this.#acting = this.#protocol >= ACT_PROTOCOL ? (message.acting ?? []) : []
        this.#paused = message.paused
        if (this.#opening?.toSwitch === false && this.#allowed.includes(this.#opening.host)) {
          this.#opening = null
        }
        this.#tellSeen()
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
      case 'acted':
        this.#acted(message)
        return
    }
  }

  /**
   * An act's, a place's or a release's answer. With a page to come, it waits in #pending for the
   * pieces like a drawn read's; else the act is answered now.
   */
  #acted(m: Acted): void {
    const a = this.#acts.get(m.id)
    if (a === undefined) return
    this.#acts.delete(m.id)
    if (!m.page) {
      a.resolve({ acted: m, page: null })
      return
    }
    this.#pending.set(m.id, {
      host: a.host,
      bytes: 0,
      parts: [],
      status: null,
      url: null,
      next: 0,
      resolve: (page) => {
        a.resolve({ acted: m, page })
      },
      reject: (err) => {
        // The page broke or left the host: the act's answer stands, without its page.
        this.#log.warn({ code: err.code }, 'an act read a page core did not take')
        a.resolve({ acted: m, page: null })
      },
    })
  }

  /**
   * Keeps what the extension said of itself; a failure is logged by its kind only. Never once
   * unlinked: a socket still open after an unlink must not write the cleared row back.
   */
  #tellSeen(): void {
    if (this.#remember === null || this.#version === null || !this.#linked()) return
    const seen: ExtensionSeen = {
      at: new Date(this.#now()).toISOString(),
      version: this.#version,
      protocol: this.#protocol,
      allowed: [...this.#allowed],
      drawn: this.#drawnNow(),
      acting: this.#actingNow(),
      paused: this.#paused,
    }
    this.#remember(seen).catch((err: unknown) => {
      this.#log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'extension state kept')
    })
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
    for (const [id, a] of this.#acts) {
      this.#acts.delete(id)
      a.reject(new BrowserError(code, message))
    }
  }

  forPlugin(
    id: string,
    hosts: readonly string[],
    signal: AbortSignal,
    causeId: string,
    drawnHosts: readonly string[] = [],
    act: ActGrant = NO_ACT,
  ): PluginBrowser {
    const declared = [...hosts]
    // A drawn host is always one of the fetched ones too (the manifest refuses any other), and an
    // act host one of the drawn ones.
    const declaredDrawn = drawnHosts.filter((h) => declared.includes(h))
    const grant: ActGrant = { ...act, hosts: act.hosts.filter((h) => declaredDrawn.includes(h)) }
    const signalOf = (opts: { signal?: AbortSignal } | undefined) =>
      AbortSignal.any(opts?.signal === undefined ? [signal] : [signal, opts.signal])
    return {
      state: () => {
        const linked = this.#linked()
        const connected = this.#link !== null
        const drawnNow = this.#drawnNow()
        const state: BrowserState = {
          linked,
          away: linked && !connected,
          allowed: declared.filter((h) => this.#allowed.includes(h)),
          drawn: declaredDrawn.filter((h) => drawnNow.includes(h)),
          extensionOld: connected && this.#version !== null && this.#protocol < DRAWN_PROTOCOL,
          acting: grant.hosts.filter((h) => this.#actingNow().includes(h)),
          actOld: connected && this.#version !== null && this.#protocol < ACT_PROTOCOL,
          // As its last hello or state said: the owner's switch, kept while the browser is away.
          paused: linked && this.#paused,
          lastSeenAt: this.#lastSeen === null ? null : new Date(this.#lastSeen).toISOString(),
        }
        return Promise.resolve(state)
      },
      get: (url, opts) => this.#get(id, declared, url, signalOf(opts), causeId, null),
      getDrawn: (url, opts) =>
        this.#get(id, declared, url, signalOf(opts), causeId, { declaredDrawn, opts }),
      act: (steps, opts) => this.#act(id, grant, steps, opts, signalOf(opts), causeId),
      place: (ticket, opts) => this.#place(id, grant, ticket, opts, signalOf(opts), causeId),
      release: (ticket, how, opts) => this.#release(id, grant, ticket, how, signalOf(opts)),
      open: (host) => this.#openSwitch(id, grant, host, causeId),
      wake: (opts) => this.#wake(id, grant, signalOf(opts), causeId),
    }
  }

  /**
   * A portal's ask for the extension's page at its acting switch (ADR-0079 point 10): only for
   * one of its act hosts, only in a chain the owner started, audited as an act is. It opens a
   * page and changes nothing: the switch stays the owner's own press.
   */
  async #openSwitch(
    plugin: string,
    grant: ActGrant,
    host: string,
    causeId: string,
  ): Promise<OpenResult> {
    const t0 = this.#now()
    const declared = typeof host === 'string' && grant.hosts.includes(host)
    const finish = (outcome: string) =>
      this.#audit({
        plugin,
        host: declared ? host : 'undeclared',
        kind: 'open',
        outcome,
        t0,
        at: t0,
        causeId,
        bytes: 0,
      })
    if (!declared) {
      await finish('act-not-declared')
      throw new BrowserError('act-not-declared', "That host isn't one the portal acts on.")
    }
    if (!grant.owners) {
      await finish('not-owners')
      throw new BrowserError(
        'not-owners',
        "The switch's page opens only in a chain the owner started.",
      )
    }
    const out = this.#openPage(host, true)
    await finish(out)
    return out
  }

  /**
   * Starts the linked browser when it is away, for a fill the owner asked for (ADR-0079 point 9),
   * and waits up to BROWSER_WAKE_MS for the extension's hello: only for a portal that acts, only
   * in a chain the owner started, audited. One wake at a time: a second caller joins the first,
   * and each stops waiting with its own signal. True when connected; false when no browser is
   * linked, none could be started, or no hello came.
   */
  async #wake(
    plugin: string,
    grant: ActGrant,
    signal: AbortSignal,
    causeId: string,
  ): Promise<boolean> {
    const t0 = this.#now()
    const finish = (outcome: string) =>
      this.#audit({ plugin, host: 'browser', kind: 'wake', outcome, t0, at: t0, causeId, bytes: 0 })
    if (grant.hosts.length === 0) {
      await finish('act-not-declared')
      throw new BrowserError('act-not-declared', 'The portal acts on no site.')
    }
    if (!grant.owners) {
      await finish('not-owners')
      throw new BrowserError('not-owners', 'The browser is started only for the owner.')
    }
    if (this.#link !== null && this.#version !== null) return true
    if (!this.#linked()) {
      await finish('not-linked')
      return false
    }
    this.#waking ??= this.#startAndWait().finally(() => {
      this.#waking = null
    })
    const up = await abortable(this.#waking, signal).catch(async (err: unknown) => {
      await finish('aborted')
      throw err
    })
    await finish(up ? 'connected' : 'no-hello')
    return up
  }

  /** Starts the browser through the launcher, then waits for a hello, BROWSER_WAKE_MS at most. */
  async #startAndWait(): Promise<boolean> {
    let heard: () => void = () => undefined
    const hello = new Promise<boolean>((resolve) => {
      heard = () => {
        resolve(true)
      }
    })
    this.#helloWaiters.add(heard)
    const stop = new AbortController()
    try {
      const started = await (this.#launch?.() ?? Promise.resolve(false)).catch(() => false)
      if (!started) {
        this.#log.info({}, 'the browser could not be started')
        return false
      }
      if (this.#link !== null && this.#version !== null) return true
      const waited = this.#sleep(BROWSER_WAKE_MS, stop.signal).then(
        () => false,
        () => false,
      )
      const up = await Promise.race([hello, waited])
      this.#log.info({ connected: up }, 'started the browser for a wake')
      return up && this.#link !== null
    } finally {
      stop.abort()
      this.#helloWaiters.delete(heard)
    }
  }

  async #get(
    plugin: string,
    declared: readonly string[],
    url: string,
    signal: AbortSignal,
    causeId: string,
    drawnAsk: { declaredDrawn: readonly string[]; opts: DrawnOptions | undefined } | null,
  ): Promise<BrowserPage> {
    const t0 = this.#now()
    const drawn = drawnAsk !== null
    const checked = checkAsk(url, declared)
    // A refused host is audited by what the portal declared, never by the URL it asked for.
    const host = checked instanceof BrowserError ? 'undeclared' : checked.host
    /** Logs and audits one outcome; `at` is when the ask left, for the pace after a restart. */
    const finish = async (outcome: string, bytes: number, at = t0) => {
      const ms = this.#now() - t0
      this.#log.info({ plugin, host, drawn, outcome, bytes, ms }, 'browser page')
      if (this.#record === null) return
      try {
        await this.#record({
          at: new Date(at).toISOString(),
          plugin,
          host,
          drawn,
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
    let draw: DrawnAsk | null = null
    if (drawnAsk !== null) {
      if (!drawnAsk.declaredDrawn.includes(host)) {
        return refuse(
          new BrowserError('drawn-not-declared', "That host isn't one the portal declared drawn."),
        )
      }
      const selectors = checkSelectors(drawnAsk.opts)
      if (selectors instanceof BrowserError) return refuse(selectors)
      draw = selectors
    }
    signal.throwIfAborted()
    const ready = this.#ready(host, drawn)
    if (ready !== null) return refuse(ready)
    const waiting = this.#waiting.get(plugin) ?? 0
    if (waiting >= PACE.waitingPerPortal) {
      return refuse(new BrowserError('too-many', 'Too many pages are already waiting.'))
    }
    this.#waiting.set(plugin, waiting + 1)
    try {
      const startAt = await this.#paced(host, signal)
      if (startAt instanceof BrowserError) return await refuse(startAt)
      // One drawn read at a time, whichever host: the extension opens one tab at a time.
      const release = draw === null ? null : await this.#drawTurn(signal)
      try {
        // The browser may have gone, paused or taken a grant back while this ask waited its turn.
        const still = this.#ready(host, drawn)
        if (still !== null) return await refuse(still)
        let page: BrowserPage
        try {
          page = await this.#ask(host, checked.href, signal, draw)
        } catch (err) {
          // It left, so it counts toward the pace even when the browser went away under it.
          const code = err instanceof BrowserError ? err.code : 'aborted'
          await finish(
            BEFORE_LEAVING.includes(code as BrowserErrorCode) ? 'gone' : code,
            0,
            startAt,
          )
          throw err
        }
        await finish(String(page.status), Buffer.byteLength(page.html, 'utf8'), startAt)
        return page
      } finally {
        release?.()
      }
    } finally {
      this.#waiting.set(plugin, (this.#waiting.get(plugin) ?? 1) - 1)
    }
  }

  /** Waits for the drawn read before this one; answers the call that lets the next one go. */
  async #drawTurn(signal: AbortSignal): Promise<() => void> {
    const before = this.#drawTail
    let release: () => void = () => undefined
    const mine = new Promise<void>((resolve) => {
      release = resolve
    })
    // The next one waits for the read before this one too, even when this one gives up waiting.
    this.#drawTail = before.then(() => mine)
    let giveUp: (err: Error) => void = () => undefined
    const onAbort = () => {
      giveUp(signal.reason as Error)
    }
    try {
      await Promise.race([
        before,
        new Promise<never>((_, reject) => {
          giveUp = reject
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }),
      ])
    } catch (err) {
      release()
      throw err
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    return release
  }

  /**
   * One act (ADR-0054): checked here (the owner's chain, the steps' shape, the host declared for
   * acting, the owner's switch, the protocol), then sent in the host's queue at the pace of a
   * page, one at a time with drawn reads, and audited once with its result and step count.
   */
  async #act(
    plugin: string,
    grant: ActGrant,
    steps: readonly ActStep[],
    opts: ActOptions | undefined,
    signal: AbortSignal,
    causeId: string,
  ): Promise<ActResult> {
    const t0 = this.#now()
    const shape = actStepsProblem(steps, grant.hosts)
    const host = 'host' in shape ? shape.host : 'undeclared'
    const count = Array.isArray(steps) ? steps.length : 0
    const finish = (outcome: string, at = t0) =>
      this.#audit({ plugin, host, kind: 'act', outcome, t0, at, causeId, bytes: 0 })
    const refuse = async (err: BrowserError): Promise<never> => {
      await finish(err.code)
      throw err
    }
    if (!grant.owners) {
      return refuse(
        new BrowserError('not-owners', 'An act runs only in a chain the owner started.'),
      )
    }
    if ('problem' in shape) {
      return refuse(new BrowserError(shape.code, `The act's steps were refused: ${shape.problem}.`))
    }
    const lists = actListsProblem(opts?.never, undefined) ?? actPaceProblem(opts?.pace)
    if (lists !== null)
      return refuse(new BrowserError('bad-step', `The act was refused: ${lists}.`))
    signal.throwIfAborted()
    // ADR-0079's steps go only to an extension that takes them; any other act runs on protocol 4.
    const unattended = actNeedsUnattended(steps, opts)
    const readyFor = () => this.#ready(host, false, true) ?? this.#tooOldFor(unattended)
    const ready = readyFor()
    if (ready !== null) return refuse(ready)
    const waiting = this.#waiting.get(plugin) ?? 0
    if (waiting >= PACE.waitingPerPortal) {
      return refuse(new BrowserError('too-many', 'Too many pages are already waiting.'))
    }
    this.#waiting.set(plugin, waiting + 1)
    try {
      const startAt = await this.#paced(host, signal)
      if (startAt instanceof BrowserError) return await refuse(startAt)
      const release = await this.#drawTurn(signal)
      try {
        const still = readyFor()
        if (still !== null) return await refuse(still)
        const pace = opts?.pace ?? 0
        let answer: { acted: Acted; page: BrowserPage | null }
        try {
          answer = await this.#exchange(
            host,
            (id) => ({
              type: 'act',
              id,
              steps,
              never: opts?.never ?? [],
              end: opts?.end ?? 'close',
              onStop: opts?.onStop ?? 'close',
              ...(pace > 0 ? { pace } : {}),
            }),
            ACT_TIMEOUT_MS,
            signal,
          )
        } catch (err) {
          const code = err instanceof BrowserError ? err.code : 'aborted'
          await finish(`${code} 0/${String(count)}`, startAt)
          throw err
        }
        const { acted, page } = answer
        if (acted.code !== null && acted.ran === 0 && BEFORE_OPENING.has(acted.code)) {
          await finish(acted.code, startAt)
          throw new BrowserError(acted.code, actedText(acted.code))
        }
        const stop: ActStopCode | null =
          acted.code === null
            ? null
            : (ACT_STOP_CODES as readonly string[]).includes(acted.code)
              ? (acted.code as ActStopCode)
              : 'timeout'
        await finish(`${stop ?? acted.end} ${String(acted.ran)}/${String(count)}`, startAt)
        const ticket = stop === null && acted.end === 'held' ? acted.ticket : null
        if (ticket !== null) {
          this.#tickets.set(ticket, { plugin, host, at: this.#now() })
        }
        return { ran: acted.ran, end: acted.end, ticket, page, stop }
      } finally {
        release()
      }
    } finally {
      this.#waiting.set(plugin, (this.#waiting.get(plugin) ?? 1) - 1)
    }
  }

  /** The hold a ticket names, for this portal, or null once it is gone or past its time. */
  #held(plugin: string, ticket: string): { host: string } | null {
    const now = this.#now()
    for (const [t, h] of this.#tickets) if (now - h.at > ACT_HOLD_MS) this.#tickets.delete(t)
    const h = this.#tickets.get(ticket)
    return h?.plugin === plugin ? { host: h.host } : null
  }

  /**
   * The owner's Buy now (ADR-0054 point 7): only for code that runs for the owner's press, only
   * under a ticket this portal's act was given, with the control and the texts checked here and
   * again in the extension, which presses only a place-order control it knows, once.
   */
  async #place(
    plugin: string,
    grant: ActGrant,
    ticket: string,
    opts: PlaceOptions,
    signal: AbortSignal,
    causeId: string,
  ): Promise<PlaceResult> {
    const t0 = this.#now()
    const held = typeof ticket === 'string' ? this.#held(plugin, ticket) : null
    const host = held?.host ?? 'undeclared'
    const finish = (outcome: string) =>
      this.#audit({ plugin, host, kind: 'place', outcome, t0, at: t0, causeId, bytes: 0 })
    const refuse = async (err: BrowserError): Promise<never> => {
      await finish(err.code)
      throw err
    }
    if (!grant.pressed || !grant.owners) {
      return refuse(
        new BrowserError('not-pressed', "Only the owner's own Buy now press places an order."),
      )
    }
    if (held === null) {
      return refuse(new BrowserError('not-held', 'That checkout is no longer held.'))
    }
    const control = opts.control
    if (
      typeof control !== 'string' ||
      drawnSelectorProblem(control) !== null ||
      !Array.isArray(opts.expect) ||
      opts.expect.length === 0 ||
      actListsProblem(undefined, opts.expect) !== null
    ) {
      return refuse(new BrowserError('bad-step', 'The place was refused: its selectors.'))
    }
    signal.throwIfAborted()
    const ready = this.#ready(host, false, true)
    if (ready !== null) return refuse(ready)
    const release = await this.#drawTurn(signal)
    try {
      const still = this.#ready(host, false, true)
      if (still !== null) return await refuse(still)
      const { acted, page } = await this.#exchange(
        host,
        (id) => ({ type: 'place', id, ticket, control, expect: [...opts.expect] }),
        PLACE_TIMEOUT_MS,
        signal,
      ).catch(async (err: unknown) => {
        await finish(err instanceof BrowserError ? err.code : 'aborted')
        throw err
      })
      if (acted.code !== null) {
        // Only a press, or a hold that is gone, ends the ticket: else the owner may Edit or Cancel.
        if (acted.end !== 'held') this.#tickets.delete(ticket)
        return await refuse(new BrowserError(acted.code, actedText(acted.code)))
      }
      this.#tickets.delete(ticket)
      await finish('placed')
      return { page }
    } finally {
      release()
    }
  }

  /** Edit (`hand-over`) or Cancel (`close`) for a hold this portal's act was given. */
  async #release(
    plugin: string,
    grant: ActGrant,
    ticket: string,
    how: 'hand-over' | 'close',
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!grant.owners) {
      throw new BrowserError('not-owners', 'A checkout is released only for the owner.')
    }
    const held = typeof ticket === 'string' ? this.#held(plugin, ticket) : null
    if (held === null) return false
    // A portal's code could pass anything: only the two are sent.
    if (!(['hand-over', 'close'] as readonly string[]).includes(how)) {
      throw new BrowserError('bad-step', 'A release hands over or closes.')
    }
    if (this.#link === null) throw new BrowserError('away', 'The browser is not running.')
    const { acted } = await this.#exchange(
      held.host,
      (id) => ({ type: 'release', id, ticket, how }),
      BROWSER_TIMEOUT_MS,
      signal,
    )
    this.#tickets.delete(ticket)
    this.#log.info({ plugin, host: held.host, how, code: acted.code }, 'browser hold released')
    if (acted.code === 'not-held') return false
    if (acted.code !== null) throw new BrowserError(acted.code, actedText(acted.code))
    return true
  }

  /** Waits for the host's turn at a person's pace: when it may start, or the ceiling's refusal. */
  async #paced(host: string, signal: AbortSignal): Promise<number | BrowserError> {
    const queue = await this.#queue(host)
    const now = this.#now()
    queue.starts = queue.starts.filter((t) => t > now - DAY_MS)
    const lastHour = queue.starts.filter((t) => t > now - HOUR_MS).length
    if (lastHour >= PACE.perHour || queue.starts.length >= PACE.perDay) {
      return new BrowserError('too-many', "The host's page ceiling is reached.")
    }
    const startAt = Math.max(now, queue.next)
    queue.next = startAt + PACE.gapMs
    queue.starts.push(startAt)
    await this.#sleep(startAt - now, signal)
    return startAt
  }

  /** Sends an act, a place or a release, and waits for its answer (and the page it read). */
  #exchange(
    host: string,
    message: (id: string) => ToExtension,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<{ acted: Acted; page: BrowserPage | null }> {
    const link = this.#link
    if (link === null) return Promise.reject(new BrowserError('away', 'The browser went away.'))
    if (signal.aborted) return Promise.reject(signal.reason as Error)
    const id = randomBytes(16).toString('hex')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        done()
        reject(new BrowserError('timeout', 'The browser gave no answer in time.'))
      }, timeoutMs)
      timer.unref()
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        this.#acts.delete(id)
        this.#pending.delete(id)
      }
      const onAbort = () => {
        done()
        reject(signal.reason as Error)
      }
      this.#acts.set(id, {
        host,
        resolve: (a) => {
          done()
          resolve(a)
        },
        reject: (err) => {
          done()
          reject(err)
        },
      })
      signal.addEventListener('abort', onAbort, { once: true })
      link.send(message(id))
    })
  }

  /** Logs and audits one act, place, open or wake: never a selector, a typed value or the page. */
  async #audit(row: {
    plugin: string
    host: string
    kind: 'act' | 'place' | 'open' | 'wake'
    outcome: string
    t0: number
    at: number
    causeId: string
    bytes: number
  }): Promise<void> {
    const ms = this.#now() - row.t0
    const { plugin, host, kind, outcome } = row
    this.#log.info({ plugin, host, kind, outcome, ms }, `browser ${kind}`)
    if (this.#record === null) return
    try {
      await this.#record({
        at: new Date(row.at).toISOString(),
        plugin,
        host,
        drawn: false,
        kind,
        outcome,
        ms,
        causeId: row.causeId,
      })
    } catch (err) {
      this.#log.error({ plugin, err: err instanceof Error ? err.name : 'unknown' }, 'audit')
    }
  }

  /** The refusal for a host right now, or null when an ask may leave. */
  #ready(host: string, drawn: boolean, act = false): BrowserError | null {
    if (!this.#linked()) return new BrowserError('not-linked', 'No browser is linked.')
    if (this.#link === null) return new BrowserError('away', 'The browser is not running.')
    if (this.#paused) return new BrowserError('paused', 'The owner paused the extension.')
    if (!this.#allowed.includes(host)) {
      return new BrowserError('host-not-allowed', "The owner hasn't allowed that host.")
    }
    if (drawn && this.#protocol < DRAWN_PROTOCOL) {
      return new BrowserError(
        'extension-too-old',
        "The browser's extension is too old to draw pages: press Reload on its extensions page.",
      )
    }
    if (drawn && !this.#drawn.includes(host)) {
      return new BrowserError(
        'drawn-not-granted',
        "The owner hasn't turned on reading drawn pages for that site in the extension.",
      )
    }
    if (act && this.#protocol < ACT_PROTOCOL) {
      return new BrowserError(
        'extension-too-old',
        "The browser's extension is too old to click and type: press Reload on its extensions page.",
      )
    }
    if (act && !this.#actingNow().includes(host)) {
      return new BrowserError(
        'act-not-granted',
        "The owner hasn't let Silas click and type on that site in the extension.",
      )
    }
    return null
  }

  /** An act with ADR-0079's steps, for an extension from before them: Reload brings one. */
  #tooOldFor(unattended: boolean): BrowserError | null {
    return unattended && this.#protocol < UNATTENDED_PROTOCOL
      ? new BrowserError(
          'extension-too-old',
          "The browser's extension is too old to fill a cart by itself: press Reload on its extensions page.",
        )
      : null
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

  #ask(
    host: string,
    url: string,
    signal: AbortSignal,
    draw: DrawnAsk | null,
  ): Promise<BrowserPage> {
    const link = this.#link
    if (link === null) return Promise.reject(new BrowserError('away', 'The browser went away.'))
    if (signal.aborted) return Promise.reject(signal.reason as Error)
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
      link.send(
        draw === null
          ? { type: 'ask', id, url }
          : { type: 'draw', id, url, ready: draw.ready, gone: draw.gone },
      )
    })
  }
}

const refusedText: Record<RefusedCode, string> = {
  'host-not-allowed': "The owner hasn't allowed that host in the browser.",
  paused: 'The owner paused the extension.',
  timeout: "The browser couldn't fetch the page.",
  'too-big': 'The page is bigger than core takes.',
  'drawn-not-granted': "The owner hasn't turned on reading drawn pages for that site.",
  'too-many': 'The extension is already reading a drawn page.',
  'bad-selector': "The extension refused the drawn read's selectors.",
}

/** Core's own words for what an act's, a place's or a release's answer said. */
const actedText = (code: Acted['code'] & string): string =>
  ({
    'host-not-allowed': "The owner hasn't allowed that host in the browser.",
    paused: 'The owner paused the extension.',
    'act-not-granted': "The owner hasn't let Silas click and type on that site.",
    'too-many': 'The extension is already busy with another page.',
    'bad-step': "The extension refused the act's steps.",
    timeout: 'The browser gave no answer in time.',
    'too-big': 'The page is bigger than core takes.',
    'left-host': 'The tab left the site.',
    'needs-sign-in': 'The site wants the owner to sign in or prove they are a person.',
    'control-not-found': "A step's control wasn't on the page.",
    'buy-control': 'The extension refused to press a buy, payment or address control.',
    'refused-field': 'The extension refused to type into that field.',
    'not-held': 'That checkout is no longer held.',
    changed: 'The page no longer shows what was checked: nothing was pressed.',
    'place-limit': 'The extension placed its most orders for today.',
    'not-a-place-control': "That control isn't a place-order control the extension knows.",
    'not-confirmed': "The page didn't confirm what the click was for.",
  })[code]
