// A PluginContext for plugin server tests: a fixed clock, a UTC owner, no logging, and records
// of what the code emitted, called and asked Claude.
//
// ctx.timeline (#105, ADR-0086) is core's in memory: the same rules and the same refusals, read
// from the portal's own `knows.data`, so a portal's timeline tests need nothing of core's. Pass
// the manifest (`fakeContext({ manifest, db })`; without one every ctx.timeline call rejects),
// then read back what the portal holds now with `fake.timeline.metrics` and `fake.timeline.events`
// (sorted copies). A write whose `<id>.<name>` entry is missing or of the wrong kind, a value
// that isn't a finite number, a malformed day, subject or time, and a metric written twice in one
// `rewriteDay` throw as core's do. `rewriteDay` replaces the day whole; `read` sees only the
// portal's own rows. Run a backfill twice on one fake and compare `fake.timeline` to prove it
// leaves the same rows. Its event rows carry no id.
import type { z } from 'zod'
import { ActionError } from '../action.ts'
import type { AiEstimate, AiModel, AiReply, AiRequest, AiUsageStatus, PluginAi } from '../ai.ts'
import type { AlertMessage, AlertStatus, PluginAlerts } from '../alert.ts'
import {
  blobTypeFor,
  blobTypesMessage,
  DEFAULT_BLOB_TYPES,
  MAX_BLOB_BYTES,
  sniffBlobType,
  type BlobType,
  type PluginBlobs,
} from '../blobs.ts'
import {
  actListsProblem,
  actNeedsUnattended,
  actPaceProblem,
  actStepsProblem,
  BrowserError,
  drawnSelectorProblem,
  type BrowserErrorCode,
  type BrowserPage,
  type BrowserState,
  type ActOptions,
  type ActResult,
  type ActStep,
  type PlaceOptions,
  type PlaceResult,
  type PluginBrowser,
} from '../browser.ts'
import type { JobContext, PluginContext, PluginDb, PluginLogger, StartedBy } from '../context.ts'
import { checkPayload, PayloadError } from '../event.ts'
import { exportPathSegments, type PluginExports } from '../exports.ts'
import type { ListenerEvent } from '../listener.ts'
import type { PluginLoopback } from '../loopback.ts'
import type { PluginManifest } from '../manifest.ts'
import type { PortalFact } from '../memory.ts'
import { MAX_NUDGE_KEY_CHARS, type NudgeStartAnswer } from '../nudge.ts'
import type { OwnerInfo } from '../profile.ts'
import type { ProposalInput } from '../proposals.ts'
import { SECRET_NAME, type PluginSecrets } from '../secrets.ts'
import { fakeTimeline, type FakeTimeline } from './fake-timeline.ts'

export interface FakeContextOptions {
  now?: Date
  /**
   * The portal's manifest: ctx.timeline (#105) writes as its id and refuses what its master's
   * `knows.data` doesn't declare, as core does. Without it every ctx.timeline call rejects.
   */
  manifest?: Pick<PluginManifest, 'id' | 'master'>
  /**
   * The portal's own timeline rows, from another fakeContext's `timeline`: a second context (a
   * job's after an action's) then sees and changes the same rows. A new, empty store by default.
   */
  timeline?: FakeTimeline
  owner?: Partial<OwnerInfo>
  /** What ctx.wants() answers (#683): the portal's wants as the owner set them. `{}` by default. */
  wants?: Record<string, unknown>
  /** ctx.dataHome; null by default. */
  dataHome?: string | null
  /** ctx.automation (ADR-0068): the automation whose run makes the call; null by default. */
  automation?: string | null
  /** What ctx.ai.ask answers; a short fixed reply by default. */
  reply?: (request: AiRequest) => Partial<AiReply>
  /** What ctx.ai.askJson answers, before the schema checks it; askJson rejects when unset. */
  json?: (request: AiRequest) => unknown
  /** What ctx.ai.usage() reports; nothing spent by default. */
  usage?: Partial<AiUsageStatus>
  /**
   * What ctx.ai.estimateUsd() answers, in US dollars. By default it prices the estimate with
   * FAKE_PRICES, core's prices of 2026-11-22: a test that a price change moves stubs this.
   */
  estimate?: (estimate: AiEstimate) => number
  signal?: AbortSignal
  /**
   * What ctx.startedBy says (ADR-0067): `other` by default, as in a job, so a test of a write
   * that needs the owner's press or Silas's tool says which it is.
   */
  startedBy?: StartedBy
  /** Where ctx.log goes; nowhere by default. A test can collect lines to check what's logged. */
  log?: PluginLogger
  /** The plugin's database (testDb() from "@silas/sdk/testing/db"). None by default. */
  db?: PluginDb
  /**
   * The plugin's export folder, as a map from "/"-separated path to bytes: ctx.exports reads
   * from it and writes into it. A new, empty one by default (FakeContext.files).
   */
  files?: Map<string, Uint8Array>
  /**
   * The plugin's secrets, by their short name ("tokens"): ctx.secrets reads and writes this map.
   * A new, empty one by default (FakeContext.secrets).
   */
  secrets?: Map<string, string>
  /** The plugin's blobs, by id: ctx.blobs reads and writes this map. Empty by default. */
  blobs?: Map<string, Uint8Array>
  /**
   * Plays the provider for ctx.loopback: gets the sign-in URL (with the state "fake-state")
   * and returns the callback's query; `state` is filled in when left out. Return null for a
   * sign-in nobody finishes (a 409 "timeout"). ctx.loopback.receive rejects when unset.
   */
  loopback?: (url: string) => Record<string, string> | null
  /** Alerts the owner switched off, by name: raise answers "off" for them. */
  alertsOff?: readonly string[]
  /** Alert options the owner changed, by alert name; the alert's defaults fill in the rest. */
  alertOptions?: Record<string, Record<string, unknown>>
  /**
   * Other portals' actions for ctx.call, by name: each gets the input and answers the output, or
   * throws an ActionError as the target would. A name with no handler throws, as core does for a
   * name the manifest doesn't list in `uses`.
   */
  calls?: Record<string, (input: unknown) => unknown>
  /** What ctx.nudges.start answers (#525); `{ started: true }` by default. */
  nudges?: (nudge: string, key: string) => NudgeStartAnswer
  /** The portal's nudges ctx.nudges.on answers true for (#1127); none by default. */
  nudgesOn?: readonly string[]
  /**
   * The portal's own memory facts ctx.memory reads (#151), as core would hand them over: none by
   * default, as for a portal whose master doesn't learn memory. `search` keeps the facts whose
   * text holds any of the words, ignoring case.
   */
  memory?: readonly PortalFact[]
  /**
   * Plays the owner's browser for ctx.browser (ADR-0051): `state` is what `state()` answers
   * (not linked by default), and `page` answers each URL `get()` and `getDrawn()` ask for, with a
   * page, a BrowserError code to reject with, or null for `timeout`. Its second argument says
   * which: `drawn` is false for `get` and true for `getDrawn` (ADR-0052), with the selectors
   * the portal passed, so a test can answer a fetch with the empty cards and a drawn read with
   * the full ones. A drawn read reaches `page` only for a host in `state.drawn` (else
   * `drawn-not-granted`) and not with `state.extensionOld`. Unset, both reject `not-linked`.
   */
  browser?: {
    state?: Partial<BrowserState>
    page?: (url: string, how: FakeBrowserAsk) => Partial<BrowserPage> | BrowserErrorCode | null
    /**
     * Plays an act (ADR-0054): answers its steps with a result (filled in: every step ran, the tab
     * closed) or a BrowserError code to reject with. It is reached only as core lets an act go:
     * in the owner's chain (`owners`), with steps of the right shape, on a host in `state.acting`
     * and not with `state.actOld`. Unset, an act rejects `not-linked`.
     */
    act?: (steps: readonly ActStep[], opts: ActOptions) => Partial<ActResult> | BrowserErrorCode
    /** Plays the owner's Buy now: reached only for the owner's press (`pressed`). */
    place?: (ticket: string, opts: PlaceOptions) => Partial<PlaceResult> | BrowserErrorCode
    /** Plays Edit and Cancel: whether the hold was there (true unless it says). */
    release?: (ticket: string, how: 'hand-over' | 'close') => boolean | BrowserErrorCode
    /** The code runs in a chain the owner started (an act may go): true unless set. */
    owners?: boolean
    /** The code runs for the owner's press (a place may go): true unless set. */
    pressed?: boolean
    /**
     * Plays `wake` for a browser whose state says `away` (ADR-0079): the state the hello brings
     * (merged in, with `away` false), or null when no hello came. Unset, an away browser stays
     * away. Every call is counted in `wakes`.
     */
    wake?: () => Partial<BrowserState> | null
    /** The connected extension is from before ADR-0079's steps: an act that needs them is refused. */
    stepsOld?: boolean
  }
}

/** How the fake browser was asked for a page. */
export interface FakeBrowserAsk {
  drawn: boolean
  ready: string | null
  gone: string | null
}

export interface FakeRaise {
  alert: string
  key: string
  message: AlertMessage
  status: AlertStatus
}

export interface FakeContext {
  ctx: PluginContext
  /** For jobs: ctx plus the scheduled time (now). */
  job: JobContext
  emitted: { topic: string; payload: unknown }[]
  /** The topics ctx.dropRetained dropped, in order. */
  dropped: string[]
  /** Every ctx.call that reached a handler, in order. */
  called: { name: string; input: unknown }[]
  asked: AiRequest[]
  /** The fake export folder: what ctx.exports.read finds and ctx.exports.write left. */
  files: Map<string, Uint8Array>
  /** The plugin's secrets by short name, as ctx.secrets left them. */
  secrets: Map<string, string>
  /** The plugin's blobs by id, as ctx.blobs left them. */
  blobs: Map<string, Uint8Array>
  /** The sign-in URLs ctx.loopback opened. */
  opened: string[]
  /** Every ctx.alerts.raise, with what it answered. */
  raised: FakeRaise[]
  /** Every ctx.alerts.resolve that ended an alert. */
  resolved: { alert: string; key: string; text: string | null }[]
  /** Every ctx.proposals.propose, in order; each answers a pending row with the next id. */
  proposed: ProposalInput[]
  /** Every ctx.nudges.start with a key in range, in order, with what it answered. */
  nudgesStarted: { nudge: string; key: string; answer: NudgeStartAnswer }[]
  /** Every ctx.nudges.end with a key in range, in order (#1216). */
  nudgesEnded: { nudge: string; key: string }[]
  /** Every URL ctx.browser.get asked for, in order. */
  fetched: string[]
  /** Every URL ctx.browser.getDrawn asked for, in order (not in `fetched`). */
  drawnReads: string[]
  /** Every act that reached the fake browser, in order (ADR-0054). */
  acts: { steps: readonly ActStep[]; opts: ActOptions }[]
  /** Every place (the owner's Buy now) that reached it, in order. */
  places: { ticket: string; opts: PlaceOptions }[]
  /** Every release (Edit, Cancel) that reached it, in order. */
  releases: { ticket: string; how: 'hand-over' | 'close' }[]
  /** Every host ctx.browser.open asked the extension's switch page for, in order (ADR-0079). */
  switchOpens: string[]
  /** How many times ctx.browser.wake tried to start an away browser. */
  wakes: { count: number }
  /** The work ctx.after handed over and `runAfter` hasn't run yet, with its time limit. */
  handed: { timeoutMs: number | null }[]
  /**
   * The portal's rows on the timeline now (#105), as core would hold them: `metrics` and
   * `events`, sorted copies. Pass it as another fakeContext's `timeline` option to share them.
   */
  timeline: FakeTimeline
  /**
   * Runs the work ctx.after handed over, in order, as core does once the action answered: each
   * with a context of its own whose browser may act and may never place. Call it after the
   * action's promise resolved. That context's own `after` throws, as core's does.
   */
  runAfter(): Promise<void>
}

const noop = () => undefined

/** Stands in for ctx.db when a test gave none, so a plugin that needs one fails clearly. */
const noDb = new Proxy({} as PluginDb, {
  get: () => {
    throw new Error('fakeContext: no database; pass { db: testDb(migrations) }')
  },
})

interface FakeRates {
  /** US dollars per million plain input tokens. */
  input: number
  /** US dollars per million output tokens. */
  output: number
}

/**
 * The fake ctx.ai's prices: core's (apps/core/src/ai/pricing.ts) on 2026-11-22, the input and
 * output rates and Haiku's long-context ones, so a plugin's tests see today's estimates. Core's
 * own test holds them equal to core's; a test that needs another price passes `estimate`.
 */
const FAKE_PRICES: Readonly<Record<AiModel, FakeRates & { long?: FakeRates & { above: number } }>> =
  {
    'claude-opus-5-5': { input: 4, output: 20 },
    'claude-sonnet-5-5': { input: 2, output: 10 },
    'claude-haiku-5-5': {
      input: 0.1,
      output: 0.5,
      long: { above: 100_000, input: 0.5, output: 2.5 },
    },
  }
/** Each web search's fee, as core's. */
const FAKE_SEARCH_USD = 0.01

/** An estimate at FAKE_PRICES. */
const fakeEstimate = ({ model, promptTokens, outputTokens, searches }: AiEstimate): number => {
  const price = FAKE_PRICES[model]
  const r = price.long !== undefined && promptTokens > price.long.above ? price.long : price
  return (
    (promptTokens * r.input + outputTokens * r.output) / 1e6 + (searches ?? 0) * FAKE_SEARCH_USD
  )
}

/** ctx.exports over a map, with one folder and the same checks. */
function fakeExports(files: Map<string, Uint8Array>): PluginExports {
  const key = (path: string) => exportPathSegments(path).join('/')
  return {
    write: (path, data) => {
      const k = key(path)
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
      const old = files.get(k)
      if (old?.length === bytes.length && old.every((b, i) => b === bytes[i])) {
        return Promise.resolve([{ folder: 0, status: 'unchanged' }])
      }
      files.set(k, bytes)
      return Promise.resolve([{ folder: 0, status: 'written' }])
    },
    read: (path) => Promise.resolve(files.get(key(path)) ?? null),
    remove: (path) => {
      files.delete(key(path))
      return Promise.resolve()
    },
  }
}

/** ctx.secrets over a map, with core's name check. */
function fakeSecrets(secrets: Map<string, string>): PluginSecrets {
  const named = (name: string) => {
    if (!SECRET_NAME.test(name)) throw new Error(`"${name}" is not a valid secret name.`)
    return name
  }
  // A bad name rejects, as core's async methods do, rather than throwing.
  const later = <T>(run: () => T) =>
    new Promise<T>((resolve) => {
      resolve(run())
    })
  return {
    get: (name) => later(() => secrets.get(named(name)) ?? null),
    has: (name) => later(() => secrets.has(named(name))),
    set: (name, value) =>
      later(() => {
        secrets.set(named(name), value)
      }),
    delete: (name) => later(() => secrets.delete(named(name))),
    rotate: async (name, refresh) => {
      const next = await refresh(secrets.get(named(name)) ?? null)
      secrets.set(name, next)
      return next
    },
  }
}

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')

/**
 * ctx.blobs over a map, with core's checks: images and MP4s, and other files for a caller that
 * names FILE_BLOB_TYPE, named by their SHA-256.
 */
function fakeBlobs(blobs: Map<string, Uint8Array>): PluginBlobs {
  const types = new Map<string, BlobType>()
  return {
    put: async (data, opts) => {
      const allowed = opts?.types ?? DEFAULT_BLOB_TYPES
      const type = blobTypeFor(data, allowed)
      if (data.length === 0 || data.length > MAX_BLOB_BYTES || type === null) {
        throw new ActionError('invalid_blob', blobTypesMessage(allowed), 400)
      }
      const id = hex(await crypto.subtle.digest('SHA-256', new Uint8Array(data)))
      blobs.set(id, data)
      types.set(id, type)
      return { id, type, bytes: data.length }
    },
    get: (id) => {
      const data = blobs.get(id)
      // A blob a test put in the map itself has no type kept: told from its bytes, as core does.
      const type = types.get(id) ?? (data === undefined ? null : sniffBlobType(data))
      if (data === undefined || type === null) return Promise.resolve(null)
      return Promise.resolve({ id, type, bytes: data.length, data })
    },
    delete: (id) => {
      types.delete(id)
      return Promise.resolve(blobs.delete(id))
    },
  }
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/**
 * ctx.browser with the test playing the browser: no pace, no host checks beyond https, and a
 * drawn read refused as core refuses it: `bad-selector`, `extension-too-old` when the state says
 * `extensionOld`, and `drawn-not-granted` for a host not in the state's `drawn`.
 */
function fakeBrowser(
  play: FakeContextOptions['browser'],
  fetched: string[],
  drawnReads: string[],
  done: Pick<FakeContext, 'acts' | 'places' | 'releases' | 'switchOpens' | 'wakes'>,
  // One state for the action's browser and its handed-over work's: a wake changes both.
  shared: { state: BrowserState | null },
  pressedHere = true,
): PluginBrowser {
  shared.state ??= {
    linked: false,
    away: false,
    allowed: [],
    drawn: [],
    extensionOld: false,
    acting: [],
    actOld: false,
    paused: false,
    lastSeenAt: null,
    ...play?.state,
  }
  const state = shared.state
  const owners = play?.owners ?? true
  const pressed = pressedHere && (play?.pressed ?? true)
  const refuse = (code: BrowserErrorCode, why: string) =>
    Promise.reject(new BrowserError(code, `fakeContext: ${why}`))
  const answer = (url: string, how: FakeBrowserAsk): Promise<BrowserPage> =>
    new Promise((resolve, reject) => {
      if (play?.page === undefined) {
        reject(new BrowserError('not-linked', 'fakeContext: no browser (pass browser.page)'))
        return
      }
      if (!url.startsWith('https://')) {
        reject(new BrowserError('host-not-declared', 'Only https pages can be read.'))
        return
      }
      for (const selector of [how.ready, how.gone]) {
        if (selector !== null && drawnSelectorProblem(selector) !== null) {
          reject(new BrowserError('bad-selector', 'fakeContext: a selector core would refuse'))
          return
        }
      }
      // As core does: a drawn read needs an extension that can draw and the owner's grant.
      if (how.drawn && state.extensionOld) {
        reject(new BrowserError('extension-too-old', 'fakeContext: the extension is too old'))
        return
      }
      if (how.drawn && !state.drawn.includes(hostOf(url))) {
        reject(new BrowserError('drawn-not-granted', 'fakeContext: drawn reading is off there'))
        return
      }
      const page = play.page(url, how)
      if (page === null) {
        reject(new BrowserError('timeout', 'The browser gave no answer in time.'))
      } else if (typeof page === 'string') {
        reject(new BrowserError(page, `fakeContext: ${page}`))
      } else {
        resolve({ status: 200, url, html: '', ...page })
      }
    })
  return {
    state: () => Promise.resolve({ ...state }),
    get: (url) => {
      fetched.push(url)
      return answer(url, { drawn: false, ready: null, gone: null })
    },
    getDrawn: (url, opts) => {
      drawnReads.push(url)
      return answer(url, { drawn: true, ready: opts?.ready ?? null, gone: opts?.gone ?? null })
    },
    act: (steps, opts = {}) => {
      // As core does: the owner's chain, the steps' shape, the owner's switch, the extension.
      if (!owners) return refuse('not-owners', 'an act outside the owner chain')
      const shape = actStepsProblem(steps, state.acting)
      if ('problem' in shape) {
        return shape.code === 'act-not-declared'
          ? refuse('act-not-granted', 'acting is off there (state.acting)')
          : refuse('bad-step', shape.problem)
      }
      if (actListsProblem(opts.never, undefined) !== null) return refuse('bad-step', 'never list')
      if (actPaceProblem(opts.pace) !== null) return refuse('bad-step', 'pace')
      if (state.actOld) return refuse('extension-too-old', 'the extension is too old')
      if (play?.stepsOld === true && actNeedsUnattended(steps, opts)) {
        return refuse('extension-too-old', 'the extension is from before ADR-0079 steps')
      }
      if (play?.act === undefined) return refuse('not-linked', 'no browser (pass browser.act)')
      done.acts.push({ steps, opts })
      const out = play.act(steps, opts)
      if (typeof out === 'string') return refuse(out, out)
      return Promise.resolve({
        ran: steps.length,
        end: 'closed',
        ticket: null,
        page: null,
        stop: null,
        ...out,
      })
    },
    place: (ticket, opts) => {
      if (!pressed || !owners) return refuse('not-pressed', 'a place outside the owner press')
      if (actListsProblem(undefined, opts.expect) !== null) return refuse('bad-step', 'expect')
      if (play?.place === undefined) return refuse('not-held', 'no browser (pass browser.place)')
      done.places.push({ ticket, opts })
      const out = play.place(ticket, opts)
      if (typeof out === 'string') return refuse(out, out)
      return Promise.resolve({ page: null, ...out })
    },
    release: (ticket, how) => {
      if (!owners) return refuse('not-owners', 'a release outside the owner chain')
      done.releases.push({ ticket, how })
      const out = play?.release?.(ticket, how) ?? true
      if (typeof out === 'string') return refuse(out, out)
      return Promise.resolve(out)
    },
    open: (host) => {
      // As core does: the owner's chain, and a host the portal acts on (here: any https host name).
      if (!owners) return refuse('not-owners', 'an open outside the owner chain')
      done.switchOpens.push(host)
      return Promise.resolve(state.linked && !state.away ? 'sent' : 'waiting')
    },
    wake: () => {
      if (!owners) return refuse('not-owners', 'a wake outside the owner chain')
      if (!state.linked) return Promise.resolve(false)
      if (!state.away) return Promise.resolve(true)
      done.wakes.count += 1
      const hello = play?.wake?.() ?? null
      if (hello === null) return Promise.resolve(false)
      Object.assign(state, hello, { away: false })
      return Promise.resolve(true)
    },
  }
}

/** ctx.loopback with the test playing the provider. */
function fakeLoopback(provider: FakeContextOptions['loopback'], opened: string[]): PluginLoopback {
  return {
    receive: async (request) => {
      if (provider === undefined) {
        throw new Error('fakeContext: loopback is not set up (pass loopback)')
      }
      const url = request.url('fake-state')
      opened.push(url)
      const answer = provider(url)
      const query = new URLSearchParams(answer ?? {})
      if (!query.has('state')) query.set('state', 'fake-state')
      if (answer === null || query.get('state') !== 'fake-state') {
        throw new ActionError('timeout', 'Nobody finished the sign-in in time.', 409)
      }
      return request.handle(query)
    },
  }
}

/**
 * ctx.alerts as core keeps them, minus Telegram: one open alert per name and key until it's
 * resolved, and "off" for switched-off alerts. Holds (snooze, mute) come from button presses,
 * which tests call through alert.onButton directly.
 */
function fakeAlerts(
  opts: FakeContextOptions,
  raised: FakeRaise[],
  resolved: FakeContext['resolved'],
): PluginAlerts {
  const open = new Set<string>()
  const id = (alert: string, key: string) => JSON.stringify([alert, key])
  return {
    raise: (alert, key, message) => {
      const status: AlertStatus = (opts.alertsOff ?? []).includes(alert.name)
        ? 'off'
        : open.has(id(alert.name, key))
          ? 'open'
          : 'sent'
      // One closed on send (#1191) never stays open.
      if (status === 'sent' && alert.closeOnSend !== true) open.add(id(alert.name, key))
      raised.push({ alert: alert.name, key, message, status })
      return Promise.resolve(status)
    },
    resolve: (alert, key, message) => {
      if (!open.delete(id(alert.name, key))) return Promise.resolve(false)
      resolved.push({ alert: alert.name, key, text: message?.text ?? null })
      return Promise.resolve(true)
    },
    options: (alert) => Promise.resolve(alert.options.parse(opts.alertOptions?.[alert.name] ?? {})),
  }
}

let fakeSeq = 0

/**
 * An event as core hands it to a listener (#156), for a listener test:
 * `await listener.run(fakeEvent('other.done', { id: 'x1' }), fake.ctx)`. The payload goes as
 * given: core has checked it against the emitter's contract, and the listener parses it itself.
 */
export function fakeEvent(
  topic: string,
  payload: unknown,
  opts: { at?: Date; seq?: number } = {},
): ListenerEvent {
  return {
    topic,
    payload,
    at: (opts.at ?? new Date('2026-01-02T03:04:05.000Z')).toISOString(),
    seq: opts.seq ?? ++fakeSeq,
  }
}

export function fakeContext(opts: FakeContextOptions = {}): FakeContext {
  const now = opts.now ?? new Date('2026-01-02T03:04:05.000Z')
  const files = opts.files ?? new Map<string, Uint8Array>()
  const secrets = opts.secrets ?? new Map<string, string>()
  const blobs = opts.blobs ?? new Map<string, Uint8Array>()
  const opened: string[] = []
  const fetched: string[] = []
  const drawnReads: string[] = []
  const acts: FakeContext['acts'] = []
  const places: FakeContext['places'] = []
  const releases: FakeContext['releases'] = []
  const owner: OwnerInfo = {
    name: 'Sam',
    timeZone: 'UTC',
    units: { weight: 'kg', length: 'cm', temperature: 'c' },
    ...opts.owner,
  }
  const emitted: FakeContext['emitted'] = []
  const dropped: string[] = []
  const called: FakeContext['called'] = []
  const asked: AiRequest[] = []
  const raised: FakeRaise[] = []
  const resolved: FakeContext['resolved'] = []
  const proposed: ProposalInput[] = []
  const nudgesStarted: FakeContext['nudgesStarted'] = []
  const nudgesEnded: FakeContext['nudgesEnded'] = []
  const ai: PluginAi = {
    ask: (request) => {
      asked.push(request)
      return Promise.resolve({
        text: 'ok',
        stopReason: 'end_turn',
        model: request.model ?? 'claude-opus-5-5',
        usd: 0,
        usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        ...opts.reply?.(request),
      })
    },
    askJson: (schema, request) => {
      if (opts.json === undefined) {
        return Promise.reject(new Error('fakeContext: askJson is not set up (pass json)'))
      }
      asked.push(request)
      const answer = opts.json(request)
      return Promise.resolve({
        text: JSON.stringify(answer),
        stopReason: 'end_turn',
        model: request.model ?? 'claude-opus-5-5',
        usd: 0,
        usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        output: schema.parse(answer),
      })
    },
    usage: () =>
      Promise.resolve({
        today: 0,
        month: 0,
        total: 0,
        todayCalls: 0,
        todayBySource: {},
        caps: { dailyUsd: 1, monthlyUsd: 15, totalUsd: null, callerDailyUsd: 0.5, warnPct: 80 },
        ...opts.usage,
      }),
    estimateUsd: (estimate) => Promise.resolve((opts.estimate ?? fakeEstimate)(estimate)),
  }
  const switchOpens: string[] = []
  const wakes = { count: 0 }
  const handed: { run: (ctx: PluginContext) => Promise<void>; timeoutMs: number | null }[] = []
  const browserState: { state: BrowserState | null } = { state: null }
  const browserDone = { acts, places, releases, switchOpens, wakes }
  const dayOf = (at = now) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: owner.timeZone }).format(at)
  const timeline = fakeTimeline({
    id: opts.manifest?.id ?? null,
    entries: opts.manifest?.master?.knows?.data ?? [],
    dayOf,
    now: () => now,
    ...(opts.timeline === undefined ? {} : { shared: opts.timeline }),
  })
  const ctx: PluginContext = {
    log: opts.log ?? { debug: noop, info: noop, warn: noop, error: noop },
    startedBy: opts.startedBy ?? 'other',
    signal: opts.signal ?? new AbortController().signal,
    now: () => now,
    owner: () => owner,
    dayOf,
    wants: () => Promise.resolve({ ...opts.wants }),
    // Checked as core checks it. Core logs and drops a payload outside its schema; this throws, so
    // the plugin's tests catch it.
    emit: (event, payload) => {
      const checked = checkPayload(event, payload)
      if (!checked.ok) throw new PayloadError(event.topic, checked.problems)
      emitted.push({ topic: event.topic, payload: checked.payload })
    },
    dropRetained: (event) => {
      dropped.push(event.topic)
    },
    call: async (name: string, input: object, callOpts?: { output?: z.ZodType }) => {
      const handler = opts.calls?.[name]
      if (handler === undefined) {
        throw new Error(`fakeContext: "${name}" isn't in calls (core refuses a name not in uses)`)
      }
      called.push({ name, input })
      const output: unknown = await handler(input)
      return callOpts?.output === undefined ? output : callOpts.output.parse(output)
    },
    after: (run, afterOpts) => {
      handed.push({ run, timeoutMs: afterOpts?.timeoutMs ?? null })
    },
    ai,
    db: opts.db ?? noDb,
    exports: fakeExports(files),
    secrets: fakeSecrets(secrets),
    blobs: fakeBlobs(blobs),
    loopback: fakeLoopback(opts.loopback, opened),
    browser: fakeBrowser(opts.browser, fetched, drawnReads, browserDone, browserState),
    alerts: fakeAlerts(opts, raised, resolved),
    proposals: {
      propose: (input) => {
        proposed.push(input)
        return Promise.resolve({
          id: proposed.length,
          state: 'pending',
          expires: new Date(now.getTime() + 7 * 24 * 60 * 60_000).toISOString(),
        })
      },
    },
    nudges: {
      // The key's range as core checks it; whose nudge it is, core checks against the manifest.
      start: (nudge, key) => {
        if (key.length < 1 || key.length > MAX_NUDGE_KEY_CHARS) {
          const most = String(MAX_NUDGE_KEY_CHARS)
          return Promise.reject(new Error(`fakeContext: a nudge's key is 1 to ${most} characters`))
        }
        const answer = opts.nudges?.(nudge, key) ?? { started: true }
        nudgesStarted.push({ nudge, key, answer })
        return Promise.resolve(answer)
      },
      on: (nudge) => Promise.resolve(opts.nudgesOn?.includes(nudge) ?? false),
      // A run ends only in core; here each call is recorded and answers that one ended.
      end: (nudge, key) => {
        if (key.length < 1 || key.length > MAX_NUDGE_KEY_CHARS) {
          const most = String(MAX_NUDGE_KEY_CHARS)
          return Promise.reject(new Error(`fakeContext: a nudge's key is 1 to ${most} characters`))
        }
        nudgesEnded.push({ nudge, key })
        return Promise.resolve(true)
      },
    },
    memory: {
      list: () => Promise.resolve([...(opts.memory ?? [])]),
      search: (words) => {
        const wanted = words
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w !== '')
        return Promise.resolve(
          (opts.memory ?? []).filter((f) => wanted.some((w) => f.text.toLowerCase().includes(w))),
        )
      },
    },
    timeline: timeline.timeline,
    dataHome: opts.dataHome ?? null,
    automation: opts.automation ?? null,
  }
  return {
    ctx,
    job: { ...ctx, scheduledFor: now },
    emitted,
    dropped,
    called,
    asked,
    files,
    secrets,
    blobs,
    opened,
    raised,
    resolved,
    proposed,
    nudgesStarted,
    nudgesEnded,
    fetched,
    drawnReads,
    acts,
    places,
    releases,
    switchOpens,
    wakes,
    handed,
    timeline: timeline.rows,
    runAfter: async () => {
      // As core runs it: a context of its own that may act and may never place, a fresh signal.
      const later: PluginContext = {
        ...ctx,
        startedBy: 'other',
        signal: new AbortController().signal,
        browser: fakeBrowser(opts.browser, fetched, drawnReads, browserDone, browserState, false),
        after: () => {
          throw new Error('fakeContext: work that was handed over can hand none over itself')
        },
      }
      for (let work = handed.shift(); work !== undefined; work = handed.shift()) {
        await work.run(later)
      }
    },
  }
}
