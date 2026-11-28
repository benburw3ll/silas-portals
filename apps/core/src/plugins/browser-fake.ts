// The dev and test stand-in for the owner's browser (ADR-0051, #1015), chosen by
// SILAS_BROWSER=fake the way the fake AI and Telegram clients are: it serves fixture pages from
// a folder, so a portal's reading runs end to end with no extension. The folder holds a
// `pages.json` that maps each URL (or the URL without its query) to a file beside it:
//   { "https://shop.example.com/orders": "orders.html" }
// or, for a page a portal also reads drawn (ADR-0052), to the file a fetch gets and the file a
// drawn read gets, so the fake shows the empty placeholders a fetch sees and the filled page:
//   { "https://shop.example.com/orders": { "fetched": "orders.html", "drawn": "orders-drawn.html" } }
// A plain file name serves both; an object without one of its keys answers that kind 404. Asks are checked as the real service checks them (https, a
// declared host, no user or port; a drawn read's host in `browserDrawnHosts` and its selectors),
// every declared host counts as allowed and every declared drawn host as turned on, and a URL the
// folder doesn't list answers 404.
//
// SILAS_BROWSER=fake-setup (ADR-0053) starts it where a new owner starts, so a portal's Set-up
// can be walked on a dev home: linked only once the home's link is made (`setup.linked`), its
// extension connected only once the fake launcher "opened" the guide (`extensionLoaded`), and a
// site allowed only once `open(host)` showed its page (the owner's Allow). Then pages read as in
// `fake`, drawn reading on for every allowed drawn site.
//
// An act (ADR-0054) runs over the same pages, acting on for every allowed act site: `open` goes to
// a listed page, `click` follows `acts.json`'s `clicks` (a selector to the address it leads to;
// any other click stays on the page), `wait` and `type` pass, `read` reads the current page's drawn
// file. As the extension does, a click on a portal's `never` selector, or on one that names a buy
// control, stops it (`buy-control`), and typing into a secret field is refused. A held act's
// `place` follows `clicks` for its control and reads the page there; nothing is ever bought.
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  actListsProblem,
  actStepsProblem,
  BrowserError,
  type ActResult,
  type ActStep,
  type BrowserPage,
  type BrowserState,
  type PluginBrowser,
} from '@silas/sdk'
import { z } from 'zod'
import type { Logger } from '../log.ts'
import {
  checkAsk,
  checkSelectors,
  ACT_PROTOCOL,
  NO_ACT,
  type ActGrant,
  type BrowserLinkView,
  type BrowserSource,
  type OpenResult,
} from './browser.ts'

const FileName = z.string().regex(/^[\w.-]+$/)
const ActsFile = z.object({ clicks: z.record(z.string(), z.string()).default({}) })
/** A click on a selector that names one of these is a buy control, as the extension says. */
const FAKE_BUY = /place|buy|pyo|one-?click|1-?click|payment|address|prime|gift/i
const FAKE_SECRET = /pass|otp|card|cvv|cvc|code/i

const PagesFile = z.record(
  z.string(),
  z.union([FileName, z.strictObject({ fetched: FileName.optional(), drawn: FileName.optional() })]),
)

/** The Set-up walk's state: what the owner has done so far. */
interface Walk {
  linked: () => boolean
  loaded: boolean
  allowed: Set<string>
  opening: string | null
  /** How long each step the owner would take waits, so the screens between can be seen. */
  stepMs: number
}

export class FakeBrowser implements BrowserSource {
  readonly #dir: string | null
  readonly #log: Logger
  readonly #now: () => Date
  readonly #drawnSites: readonly string[]
  readonly #actSites: readonly string[]
  readonly #walk: Walk | null
  /** The checkouts an act held, by ticket. */
  readonly #holds = new Map<string, { plugin: string; url: string }>()
  #seen: Date | null = null

  constructor(opts: {
    dir: string | null
    log: Logger
    now?: () => Date
    drawnSites?: readonly string[]
    actSites?: readonly string[]
    /** Start not linked and walk the Set-up (SILAS_BROWSER=fake-setup). */
    setup?: { linked: () => boolean; stepMs?: number }
  }) {
    this.#dir = opts.dir
    this.#log = opts.log.child({ part: 'browser-fake' })
    this.#now = opts.now ?? (() => new Date())
    this.#drawnSites = [...(opts.drawnSites ?? [])]
    this.#actSites = [...(opts.actSites ?? [])]
    this.#walk =
      opts.setup === undefined
        ? null
        : {
            linked: opts.setup.linked,
            loaded: false,
            allowed: new Set(),
            opening: null,
            stepMs: opts.setup.stepMs ?? 0,
          }
  }

  /** Runs a step the owner would take: at once, or after the walk's wait. */
  #step(w: Walk, act: () => void): void {
    if (w.stepMs <= 0) act()
    else setTimeout(act, w.stepMs).unref()
  }

  /** Whether the fake extension is connected: always, unless walking the Set-up. */
  #connected(): boolean {
    const w = this.#walk
    return w === null || (w.linked() && w.loaded)
  }

  view(): BrowserLinkView {
    const w = this.#walk
    const allowed = w === null ? [] : [...w.allowed].sort()
    return {
      linked: w === null ? true : w.linked(),
      connected: this.#connected(),
      version: 'fake',
      protocol: ACT_PROTOCOL,
      paused: false,
      allowed,
      drawn: allowed.filter((h) => this.#drawnSites.includes(h)),
      drawnSites: [...this.#drawnSites],
      acting: allowed.filter((h) => this.#actSites.includes(h)),
      actSites: [...this.#actSites],
      lastSeenAt: this.#seen?.toISOString() ?? null,
      opening: w?.opening ?? null,
    }
  }

  /** The fake launcher opened the guide: the owner loaded the extension, which connects. */
  extensionLoaded(): void {
    const w = this.#walk
    if (w?.linked() !== true) return
    this.#step(w, () => {
      w.loaded = true
      this.#log.info({}, 'fake extension connected')
      // Its page opens on the waiting site, and the owner presses Allow there.
      const host = w.opening
      if (host !== null) {
        this.#step(w, () => {
          this.#allow(w, host)
        })
      }
    })
  }

  open(host: string): OpenResult {
    const w = this.#walk
    if (w === null) return 'sent'
    if (!this.#connected()) {
      w.opening = host
      return 'waiting'
    }
    // Its page opened, and the owner presses Allow there.
    w.opening = host
    this.#step(w, () => {
      this.#allow(w, host)
    })
    return 'sent'
  }

  #allow(w: Walk, host: string): void {
    w.allowed.add(host)
    if (w.opening === host) w.opening = null
  }

  forPlugin(
    id: string,
    hosts: readonly string[],
    _signal?: AbortSignal,
    _causeId?: string,
    drawnHosts: readonly string[] = [],
    act: ActGrant = NO_ACT,
  ): PluginBrowser {
    const declared = [...hosts]
    const declaredDrawn = drawnHosts.filter((h) => declared.includes(h))
    const declaredAct = act.hosts.filter((h) => declaredDrawn.includes(h))
    const allowedNow = () => {
      const w = this.#walk
      return w === null ? declared : declared.filter((h) => w.allowed.has(h))
    }
    const serve = async (url: string, drawn: boolean): Promise<BrowserPage> => {
      const checked = checkAsk(url, declared)
      if (checked instanceof BrowserError) throw checked
      const { host } = checked
      const w = this.#walk
      if (w !== null) {
        if (!w.linked()) throw new BrowserError('not-linked', 'No browser is linked.')
        if (!this.#connected()) throw new BrowserError('away', 'The browser is not running.')
        if (!w.allowed.has(host)) {
          throw new BrowserError('host-not-allowed', "The owner hasn't allowed that host.")
        }
      }
      this.#seen = this.#now()
      const page = await this.#page(url, drawn)
      this.#log.info({ plugin: id, host, drawn, status: page.status }, 'fake browser page')
      return page
    }
    return {
      state: () => {
        const linked = this.#walk === null ? true : this.#walk.linked()
        const allowed = allowedNow()
        const state: BrowserState = {
          linked,
          away: linked && !this.#connected(),
          allowed,
          drawn: declaredDrawn.filter((h) => allowed.includes(h)),
          extensionOld: false,
          acting: declaredAct.filter((h) => allowed.includes(h)),
          actOld: false,
          paused: false,
          lastSeenAt: this.#seen?.toISOString() ?? null,
        }
        return Promise.resolve(state)
      },
      get: (url) => serve(url, false),
      getDrawn: async (url, opts) => {
        const checked = checkAsk(url, declared)
        if (checked instanceof BrowserError) throw checked
        if (!declaredDrawn.includes(checked.host)) {
          throw new BrowserError(
            'drawn-not-declared',
            "That host isn't one the portal declared drawn.",
          )
        }
        const selectors = checkSelectors(opts)
        if (selectors instanceof BrowserError) throw selectors
        return serve(url, true)
      },
      act: async (steps, opts = {}) => {
        if (!act.owners) {
          throw new BrowserError('not-owners', 'An act runs only in a chain the owner started.')
        }
        const shape = actStepsProblem(steps, declaredAct)
        if ('problem' in shape) throw new BrowserError(shape.code, shape.problem)
        const lists = actListsProblem(opts.never, undefined)
        if (lists !== null) throw new BrowserError('bad-step', lists)
        if (!allowedNow().includes(shape.host)) {
          throw new BrowserError('act-not-granted', "The owner hasn't let Silas act there.")
        }
        this.#seen = this.#now()
        const out = await this.#run(steps, opts.never ?? [])
        const ended = (how: 'close' | 'hand-over' | 'hold') =>
          how === 'hold' ? 'held' : how === 'hand-over' ? 'handed-over' : 'closed'
        const result: ActResult =
          out.stop === null
            ? {
                ran: out.ran,
                page: out.page,
                stop: null,
                end: ended(opts.end ?? 'close'),
                ticket: null,
              }
            : {
                ran: out.ran,
                page: null,
                stop: out.stop,
                end: ended(opts.onStop ?? 'close'),
                ticket: null,
              }
        if (result.end === 'held') {
          const ticket = randomBytes(16).toString('hex')
          this.#holds.set(ticket, { plugin: id, url: out.url })
          result.ticket = ticket
        }
        this.#log.info(
          { plugin: id, host: shape.host, outcome: result.stop ?? result.end, ran: result.ran },
          'fake browser act',
        )
        return result
      },
      place: async (ticket, opts) => {
        if (!act.pressed || !act.owners) {
          throw new BrowserError('not-pressed', "Only the owner's own Buy now places an order.")
        }
        const held = this.#holds.get(ticket)
        if (held?.plugin !== id) throw new BrowserError('not-held', 'That checkout is not held.')
        if (actListsProblem(undefined, opts.expect) !== null) {
          throw new BrowserError('bad-step', 'The place was refused: its selectors.')
        }
        this.#holds.delete(ticket)
        const next = (await this.#clicks())[opts.control] ?? held.url
        this.#log.info({ plugin: id }, 'fake browser place: nothing is bought')
        return { page: await this.#page(next, true) }
      },
      release: (ticket) => {
        if (!act.owners) {
          return Promise.reject(new BrowserError('not-owners', 'Only for the owner.'))
        }
        const held = this.#holds.get(ticket)
        this.#holds.delete(ticket)
        return Promise.resolve(held?.plugin === id)
      },
      // The contract's stubs (ADR-0079, #1330 and #1334): the core lane builds both.
      open: () => Promise.resolve('sent'),
      wake: () => Promise.resolve(this.#connected()),
    }
  }

  /** Where the fake's clicks lead: `acts.json` beside `pages.json`, or none. */
  async #clicks(): Promise<Record<string, string>> {
    if (this.#dir === null) return {}
    const raw = await readFile(join(this.#dir, 'acts.json'), 'utf8').catch(() => null)
    return raw === null ? {} : ActsFile.parse(JSON.parse(raw) as unknown).clicks
  }

  /** Runs an act's steps over the fixture pages, as the extension would stop them. */
  async #run(
    steps: readonly ActStep[],
    never: readonly string[],
  ): Promise<{ ran: number; page: BrowserPage | null; stop: ActResult['stop']; url: string }> {
    const clicks = await this.#clicks()
    let url = ''
    let ran = 0
    let page: BrowserPage | null = null
    const stop = (code: NonNullable<ActResult['stop']>) => ({ ran, page: null, stop: code, url })
    for (const step of steps) {
      if (step.kind === 'open') {
        url = step.url
        if ((await this.#page(url, true)).status !== 200) return stop('control-not-found')
      } else if (step.kind === 'click') {
        if (never.includes(step.selector) || FAKE_BUY.test(step.selector))
          return stop('buy-control')
        url = clicks[step.selector] ?? url
      } else if (step.kind === 'type') {
        if (FAKE_SECRET.test(step.selector)) return stop('refused-field')
      } else if (step.kind === 'read') {
        page = await this.#page(url, true)
      }
      ran += 1
    }
    return { ran, page, stop: null, url }
  }

  async #page(url: string, drawn: boolean): Promise<BrowserPage> {
    if (this.#dir === null) throw new BrowserError('away', 'The fake browser has no pages folder.')
    const pages = PagesFile.parse(
      JSON.parse(await readFile(join(this.#dir, 'pages.json'), 'utf8')) as unknown,
    )
    const bare = url.split('?')[0] ?? url
    const entry = pages[url] ?? pages[bare]
    // A plain name serves both kinds; an object serves each kind its own file, or 404.
    const file =
      entry === undefined || typeof entry === 'string' ? entry : drawn ? entry.drawn : entry.fetched
    if (file === undefined) return { status: 404, url, html: '<html><body></body></html>' }
    return { status: 200, url, html: await readFile(join(this.#dir, file), 'utf8') }
  }
}
