// The dev and test stand-in for the owner's browser (ADR-0051, #1015), chosen by
// SILAS_BROWSER=fake the way the fake AI and Telegram clients are: it serves fixture pages from
// a folder, so a portal's reading runs end to end with no extension. The folder holds a
// `pages.json` that maps each URL (or the URL without its query) to a file beside it:
//   { "https://shop.example.com/orders": "orders.html" }
// or, for a page a portal also reads drawn (ADR-0052), to the file a fetch gets and the file a
// drawn read gets, so the fake shows the empty placeholders a fetch sees and the filled page:
//   { "https://shop.example.com/orders": { "fetched": "orders.html", "drawn": "orders-drawn.html" } }
// A plain file name serves both; an object without one of its keys answers that kind 404. Asks
// are checked as the real service checks them (https, a declared host, no user or port; a drawn
// read's host in `browserDrawnHosts` and its selectors), every declared host counts as allowed and
// every declared drawn host as turned on, and a URL the folder doesn't list answers 404.
//
// SILAS_BROWSER=fake-setup (ADR-0053) starts it where a new owner starts, so a portal's Set-up
// can be walked on a dev home: linked only once the home's link is made (`setup.linked`), its
// extension connected only once the fake launcher "opened" the guide (`extensionLoaded`), and a
// site allowed only once `open(host)` showed its page (the owner's Allow). Then pages read as in
// `fake`, drawn reading on for every allowed drawn site.
//
// An act (ADR-0054, ADR-0079) runs over the same pages as the extension at protocol 5 runs one,
// each page read with fake-page.ts (what its selectors can't match is in its header):
//   - `open` shows a listed page (404 stops `control-not-found`); a page that holds a password
//     field, or whose address or a form's action is a sign-in or a robot check, stops
//     `needs-sign-in`, before and after every step;
//   - `wait` needs an element the page shows (no `hidden`, no inline `display: none`), or with
//     `unseen` one that is there at all; a page without it runs out the wait's 20 s and stops
//     `control-not-found`;
//   - `click` tries `selector`, then each of `or`, and presses the first element that can be seen
//     and that no refusal covers (with `unseen`, then one that can't be seen): none to see stops
//     `control-not-found`, and every one seen refused stops `buy-control`. A refusal is a click
//     inside or holding one of the act's `never` selectors, or a selector that names a buy
//     control, as the extension refuses them. `expect` must then match, or the step stops
//     `not-confirmed` once its time ran out. The click follows `acts.json`'s `clicks` (a selector
//     to the address it leads to; any other click stays on the page);
//   - `type` passes, but into a field whose selector names a secret (`refused-field`); `read`
//     reads the page as it is now. A held act's `place` follows `clicks` for its control and
//     reads the page there; nothing is ever bought.
// A local-market store (#1330): `acts.json`'s `localMarket` says what a store's own add form posts
// to (`addAction`, then the store's brand). A click whose element sits in such a form adds one of
// the page's product (its address's last path segment) to that brand's cart in memory, up to a
// test's `stock`, and the page shows `added` after it. The store's cart page (`cartPath`, the
// brand in `brandParam`) is then drawn from that cart: `cartFile` with each row (`row`, from
// `products`' names and prices) and `subtotal` where its `<!-- ROWS -->` is; an empty cart serves
// what `pages.json` maps. `mainStore` is the store's main cart the same way, for the form its
// product page's main row posts to, with no brand.
//
// A test sets switches (`set`): no browser linked, acting off per host, paused, away (every ask answers `away`
// until `wake` launches the browser, whose hello comes `helloAfterMs` later on the fake clock, or
// never), the act's tab hidden (its timers fire once a second), a wall page (a sign-in or a robot
// check) in place of every page an act opens, a delay per act, the store's stock, whether it
// confirms an add, and the protocol it says. Every wait runs on the fake clock (`clockMs`), with
// no real time unless `scale` asks for some. Logs hold hosts, codes and counts only.
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  actListsProblem,
  actNeedsUnattended,
  actPaceProblem,
  actStepsProblem,
  BROWSER_WAKE_MS,
  BrowserError,
  type ActResult,
  type ActStep,
  type BrowserErrorCode,
  type BrowserPage,
  type BrowserState,
  type PluginBrowser,
} from '@silas/sdk'
import { z } from 'zod'
import { abortable } from '../abort.ts'
import type { Logger } from '../log.ts'
import {
  checkAsk,
  checkSelectors,
  ACT_PROTOCOL,
  DRAWN_PROTOCOL,
  NO_ACT,
  OPEN_PROTOCOL,
  UNATTENDED_PROTOCOL,
  type ActGrant,
  type BrowserLinkView,
  type BrowserSource,
  type OpenResult,
} from './browser.ts'
import { closest, parsePage, queryAll, seen, type PageNode } from './fake-page.ts'

const FileName = z.string().regex(/^[\w.-]+$/)
const StoreFile = z.strictObject({
  /** What the store's own add form posts to (a local-market one's: before its brand). */
  addAction: z.string().min(1),
  /** The path of the store's own cart page. */
  cartPath: z.string().min(1),
  /** A local-market store's: the cart page's query parameter that names its brand. */
  brandParam: z.string().min(1).optional(),
  /** The cart page with goods in it; `<!-- ROWS -->` takes the rows and the subtotal. */
  cartFile: FileName,
  /** One cart row: `{id}`, `{name}`, `{price}` and `{quantity}` are filled in, escaped. */
  row: z.string().min(1),
  /** The cart's subtotal: `{subtotal}` is filled in. */
  subtotal: z.string().min(1),
  /** What the product page shows once an add went in, put at the end of its body. */
  added: z.string().min(1),
})
type StoreFile = z.output<typeof StoreFile>
const ActsFile = z.object({
  clicks: z.record(z.string(), z.string()).default({}),
  localMarket: StoreFile.extend({ brandParam: z.string().min(1) }).optional(),
  /** The store's main cart, filled from a product page's main row (#1332). */
  mainStore: StoreFile.omit({ brandParam: true }).optional(),
  /** The stores' products, by id: their names and today's prices. */
  products: z
    .record(
      z.string(),
      z.strictObject({ name: z.string(), price: z.string().regex(/^\d+(\.\d{1,2})?$/) }),
    )
    .default({}),
})
type ActsFile = z.output<typeof ActsFile>

/** The key of the main store's cart among the carts, which local-market brands never are. */
const MAIN_CART = ''

/** The stores acts.json describes, each with how it names a cart: a brand, or the main one. */
const storesOf = (acts: ActsFile): { def: StoreFile; local: boolean }[] => [
  ...(acts.localMarket === undefined ? [] : [{ def: acts.localMarket, local: true }]),
  ...(acts.mainStore === undefined ? [] : [{ def: acts.mainStore, local: false }]),
]

/** A click on a selector that names one of these is a buy control, as the extension says. */
const FAKE_BUY = /place|buy|pyo|one-?click|1-?click|payment|address|prime|gift/i
const FAKE_SECRET = /pass|otp|card|cvv|cvc|code/i
/** Addresses and form actions that mean a sign-in, a one-time code or a robot check. */
const SIGN_IN = /\/ap\/(signin|mfa|cvf|challenge|forgotpassword)|captcha/i

// The extension's own act timing (apps/extension/src/act.ts), on the fake clock.
/** How long an act may take in the extension. */
const FAKE_ACT_MS = 90_000
/** How long one `wait`, or a click's `expect`, waits. */
const WAIT_MS = 20_000
/** Between a page's load and its first look, and between looks. */
const POLL_MS = 250
/** After a click, before the page is looked at again. */
const SETTLE_MS = 500
/** A hidden tab's timers fire at most this often (Chrome's throttling). */
const HIDDEN_TICK_MS = 1_000

const PagesFile = z.record(
  z.string(),
  z.union([FileName, z.strictObject({ fetched: FileName.optional(), drawn: FileName.optional() })]),
)

/** What a test may switch on the fake (#1330). */
export interface FakeSwitches {
  /** A browser is linked to this home: off, every ask answers `not-linked`. */
  linked: boolean
  /** Hosts the owner switched "Let Silas click and type on this site" off for. */
  actingOff: readonly string[]
  /** The owner paused the extension. */
  paused: boolean
  /** The browser is closed: every ask answers `away` until `wake` launches it. */
  away: boolean
  /** How long after a launch the extension says hello, on the fake clock; null: it never does. */
  helloAfterMs: number | null
  /** The act's tab is hidden: its timers fire at most once a second. */
  hidden: boolean
  /** A page of the folder served in place of every page an act opens (a sign-in), or null. */
  wall: string | null
  /**
   * How long each act takes on top of its steps, on the fake clock: taken before its first step,
   * so an act cut short (core stopping) pressed nothing.
   */
  actDelayMs: number
  /** The most of a product a local-market cart takes, by product id. */
  stock: Readonly<Record<string, number>>
  /** Whether the store shows its confirmation once an add went in. */
  confirms: boolean
  /** The protocol the fake extension's hello says. */
  protocol: number
  /** Real milliseconds per fake one: 0 (the default) waits no real time. */
  scale: number
}

const SWITCHES: FakeSwitches = Object.freeze({
  linked: true,
  actingOff: [],
  paused: false,
  away: false,
  helloAfterMs: 5_000,
  hidden: false,
  wall: null,
  actDelayMs: 0,
  stock: {},
  confirms: true,
  protocol: UNATTENDED_PROTOCOL,
  scale: 0,
})

/** The Set-up walk's state: what the owner has done so far. */
interface Walk {
  linked: () => boolean
  loaded: boolean
  allowed: Set<string>
  opening: string | null
  /** How long each step the owner would take waits, so the screens between can be seen. */
  stepMs: number
}

/** The page an act's tab shows now. */
interface Shown {
  url: string
  status: number
  html: string
  doc: PageNode
}

type ClickStep = Extract<ActStep, { kind: 'click' }>

const escape = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

const filled = (template: string, values: Record<string, string>): string =>
  Object.entries(values).reduce((t, [k, v]) => t.replaceAll(`{${k}}`, escape(v)), template)

/** `html` with `more` put at the end of its body. */
function withAtEnd(html: string, more: string): string {
  const at = html.toLowerCase().lastIndexOf('</body>')
  return at === -1 ? html + more : html.slice(0, at) + more + html.slice(at)
}

/** Whether the page is a sign-in, a one-time code or a robot check, as the extension tells. */
function signsIn(page: Shown): boolean {
  let where = ''
  try {
    const u = new URL(page.url)
    where = u.pathname + u.search
  } catch {
    // An address that doesn't parse says nothing.
  }
  return (
    queryAll(page.doc, 'input[type=password]').length > 0 ||
    SIGN_IN.test(where) ||
    queryAll(page.doc, 'form').some((f) => SIGN_IN.test(f.attrs.get('action') ?? ''))
  )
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
  /** Each local-market store's cart, by its brand: how many of each product. */
  readonly #carts = new Map<string, Map<string, number>>()
  #switches: FakeSwitches = { ...SWITCHES }
  #seen: Date | null = null
  #clockMs = 0
  #waking: Promise<boolean> | null = null
  /** The switch page an `open` asked for while the browser was away: it shows at the hello. */
  #queuedSwitch: string | null = null
  /** How many times `wake` started the browser. */
  launches = 0
  /** The hosts whose page the extension showed at the acting switch (ctx.browser.open). */
  readonly switchOpens: string[] = []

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

  /** Changes what a test switches (#1330); a browser no longer away says hello at once. */
  set(switches: Partial<FakeSwitches>): void {
    const was = this.#connected()
    this.#switches = { ...this.#switches, ...switches }
    if (!was && this.#connected()) this.#hello()
  }

  get switches(): Readonly<FakeSwitches> {
    return this.#switches
  }

  /** How much time the fake clock ran: every wait an act or a wake took, in milliseconds. */
  get clockMs(): number {
    return this.#clockMs
  }

  /** A local-market store's cart now, by product id. */
  cart(brand: string | null): ReadonlyMap<string, number> {
    return new Map(this.#carts.get(brand ?? MAIN_CART) ?? [])
  }

  /**
   * Sets how many of a product a cart holds, as the owner changing it on Amazon would (0 takes it
   * out): a local-market store's by its brand, the main one's with null.
   */
  setCart(brand: string | null, product: string, quantity: number): void {
    const cart = this.#carts.get(brand ?? MAIN_CART) ?? new Map<string, number>()
    this.#carts.set(brand ?? MAIN_CART, cart)
    if (quantity > 0) cart.set(product, quantity)
    else cart.delete(product)
  }

  /** Runs a step the owner would take: at once, or after the walk's wait. */
  #step(w: Walk, act: () => void): void {
    if (w.stepMs <= 0) act()
    else setTimeout(act, w.stepMs).unref()
  }

  /** Whether the fake extension is connected: unless away, or walking the Set-up. */
  #connected(): boolean {
    const w = this.#walk
    return w === null ? this.#switches.linked && !this.#switches.away : w.linked() && w.loaded
  }

  #linked(): boolean {
    return this.#walk === null ? this.#switches.linked : this.#walk.linked()
  }

  /** The sites acting is on for, of those allowed: every act site the owner didn't switch off. */
  #actingOf(allowed: readonly string[]): string[] {
    const off = this.#switches.actingOff
    return allowed.filter((h) => this.#actSites.includes(h) && !off.includes(h))
  }

  view(): BrowserLinkView {
    const w = this.#walk
    const allowed = w === null ? [] : [...w.allowed].sort()
    return {
      linked: this.#linked(),
      connected: this.#connected(),
      version: 'fake',
      protocol: this.#switches.protocol,
      paused: this.#switches.paused,
      allowed,
      drawn: allowed.filter((h) => this.#drawnSites.includes(h)),
      drawnSites: [...this.#drawnSites],
      acting: this.#actingOf(allowed),
      actSites: [...this.#actSites],
      lastSeenAt: this.#seen?.toISOString() ?? null,
      opening: w?.opening ?? this.#queuedSwitch,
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

  /** The extension said hello: a switch page asked for while it was away shows now. */
  #hello(): void {
    this.#seen = this.#now()
    const host = this.#queuedSwitch
    this.#queuedSwitch = null
    if (host !== null) this.switchOpens.push(host)
    this.#log.info({ opened: host !== null }, 'fake extension said hello')
  }

  /** Waits `ms` on the fake clock (and `scale` times that in real time), or until `signal`. */
  #sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve()
    this.#clockMs += ms
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(signal.reason as Error)
        return
      }
      const onAbort = () => {
        clearTimeout(timer)
        reject(signal?.reason as Error)
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, ms * this.#switches.scale)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * Starts the browser for a wake, once: its hello comes `helloAfterMs` later on the fake clock,
   * or none within BROWSER_WAKE_MS. Answers whether it is connected then.
   */
  async #launch(): Promise<boolean> {
    this.launches += 1
    const after = this.#switches.helloAfterMs
    this.#log.info({ hello: after !== null }, 'fake browser started')
    await this.#sleep(after === null ? BROWSER_WAKE_MS : Math.min(after, BROWSER_WAKE_MS))
    if (after === null || after > BROWSER_WAKE_MS) return this.#connected()
    this.#switches = { ...this.#switches, away: false }
    this.#hello()
    return true
  }

  forPlugin(
    id: string,
    hosts: readonly string[],
    signal?: AbortSignal,
    _causeId?: string,
    drawnHosts: readonly string[] = [],
    act: ActGrant = NO_ACT,
  ): PluginBrowser {
    const declared = [...hosts]
    const declaredDrawn = drawnHosts.filter((h) => declared.includes(h))
    const declaredAct = act.hosts.filter((h) => declaredDrawn.includes(h))
    const signalOf = (opts: { signal?: AbortSignal } | undefined) => {
      const all = [signal, opts?.signal].filter((s): s is AbortSignal => s !== undefined)
      return all.length === 0 ? undefined : AbortSignal.any(all)
    }
    const allowedNow = () => {
      const w = this.#walk
      return w === null ? declared : declared.filter((h) => w.allowed.has(h))
    }
    /** The refusal for an ask on `host` now, as the real service's #ready decides it, or null. */
    const ready = (host: string, acting: boolean): BrowserError | null => {
      const no = (code: BrowserErrorCode, message: string) => new BrowserError(code, message)
      if (!this.#linked()) return no('not-linked', 'No browser is linked.')
      if (!this.#connected()) return no('away', 'The browser is not running.')
      if (this.#switches.paused) return no('paused', 'The owner paused the extension.')
      if (!allowedNow().includes(host)) return no('host-not-allowed', "That host isn't allowed.")
      if (acting && this.#switches.protocol < ACT_PROTOCOL) {
        return no('extension-too-old', "The browser's extension is too old to click and type.")
      }
      if (acting && !this.#actingOf(allowedNow()).includes(host)) {
        return no('act-not-granted', "The owner hasn't let Silas act there.")
      }
      return null
    }
    const serve = async (url: string, drawn: boolean): Promise<BrowserPage> => {
      const checked = checkAsk(url, declared)
      if (checked instanceof BrowserError) throw checked
      const { host } = checked
      const refused = ready(host, false)
      if (refused !== null) throw refused
      this.#seen = this.#now()
      const page = await this.#page(url, drawn)
      this.#log.info({ plugin: id, host, drawn, status: page.status }, 'fake browser page')
      return page
    }
    return {
      state: () => {
        const linked = this.#linked()
        const allowed = allowedNow()
        const connected = this.#connected()
        const protocol = this.#switches.protocol
        const state: BrowserState = {
          linked,
          away: linked && !connected,
          allowed,
          drawn: declaredDrawn.filter((h) => allowed.includes(h)),
          extensionOld: connected && protocol < DRAWN_PROTOCOL,
          acting: this.#actingOf(allowed).filter((h) => declaredAct.includes(h)),
          actOld: connected && protocol < ACT_PROTOCOL,
          paused: linked && this.#switches.paused,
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
        const lists = actListsProblem(opts.never, undefined) ?? actPaceProblem(opts.pace)
        if (lists !== null) throw new BrowserError('bad-step', lists)
        const refused = ready(shape.host, true)
        if (refused !== null) throw refused
        if (actNeedsUnattended(steps, opts) && this.#switches.protocol < UNATTENDED_PROTOCOL) {
          throw new BrowserError('extension-too-old', "The browser's extension takes no such act.")
        }
        this.#seen = this.#now()
        const out = await this.#run(steps, opts.never ?? [], opts.pace ?? 0, signalOf(opts))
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
        const next = (await this.#acts()).clicks[opts.control] ?? held.url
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
      open: (host) => {
        if (!declaredAct.includes(host)) {
          return Promise.reject(
            new BrowserError('act-not-declared', "The portal doesn't act there."),
          )
        }
        if (!act.owners) {
          return Promise.reject(
            new BrowserError('not-owners', 'Only in a chain the owner started.'),
          )
        }
        if (!this.#connected()) {
          this.#queuedSwitch = host
          return Promise.resolve('waiting')
        }
        if (this.#switches.protocol < OPEN_PROTOCOL) return Promise.resolve('too-old')
        this.switchOpens.push(host)
        return Promise.resolve('sent')
      },
      wake: (opts) => {
        if (declaredAct.length === 0) {
          return Promise.reject(new BrowserError('act-not-declared', 'The portal acts nowhere.'))
        }
        if (!act.owners) {
          return Promise.reject(
            new BrowserError('not-owners', 'Only in a chain the owner started.'),
          )
        }
        // The Set-up walk starts no browser: the owner opens it.
        if (this.#walk !== null || !this.#linked() || this.#connected()) {
          return Promise.resolve(this.#connected())
        }
        // One wake at a time: a second caller waits for the first.
        this.#waking ??= this.#launch().finally(() => {
          this.#waking = null
        })
        return opts?.signal === undefined ? this.#waking : abortable(this.#waking, opts.signal)
      },
    }
  }

  /** `acts.json` beside `pages.json`: where clicks lead and the local-market store, or none. */
  async #acts(): Promise<ActsFile> {
    if (this.#dir === null) return ActsFile.parse({})
    const raw = await readFile(join(this.#dir, 'acts.json'), 'utf8').catch(() => null)
    return ActsFile.parse(raw === null ? {} : (JSON.parse(raw) as unknown))
  }

  /** Runs an act's steps over the fixture pages, as the extension would stop them. */
  async #run(
    steps: readonly ActStep[],
    never: readonly string[],
    pace: number,
    signal: AbortSignal | undefined,
  ): Promise<{ ran: number; page: BrowserPage | null; stop: ActResult['stop']; url: string }> {
    const acts = await this.#acts()
    const switches = this.#switches
    // A slow act's time goes first, outside the extension's own limit: one cut short pressed nothing.
    await this.#sleep(switches.actDelayMs, signal)
    const started = this.#clockMs
    const left = () => FAKE_ACT_MS - (this.#clockMs - started)
    // A hidden tab's timers fire at most once a second.
    const tick = (ms: number) =>
      this.#sleep(
        switches.hidden
          ? Math.max(HIDDEN_TICK_MS, Math.ceil(ms / HIDDEN_TICK_MS) * HIDDEN_TICK_MS)
          : ms,
        signal,
      )
    let shown: Shown | null = null
    let ran = 0
    let page: BrowserPage | null = null
    let opens = 0
    const stop = (code: NonNullable<ActResult['stop']>) => ({
      ran,
      page: null,
      stop: code,
      url: shown?.url ?? '',
    })
    /** Runs out a wait's time on a page that won't change by itself, then stops `code`. */
    const runOut = async (code: 'control-not-found' | 'not-confirmed') => {
      await tick(Math.max(0, Math.min(WAIT_MS, left())))
      return stop(left() <= 0 ? 'timeout' : code)
    }
    for (const step of steps) {
      if (left() <= 0) return stop('timeout')
      if (step.kind === 'open') {
        if (opens > 0 && pace > 0) await tick(pace)
        opens += 1
        shown = await this.#show(step.url, switches.wall)
        await tick(POLL_MS)
        if (shown.status !== 200) return stop('control-not-found')
        if (signsIn(shown)) return stop('needs-sign-in')
      } else if (shown === null) {
        return stop('control-not-found')
      } else if (signsIn(shown)) {
        return stop('needs-sign-in')
      } else if (step.kind === 'wait') {
        const unseen = step.unseen === true
        if (!queryAll(shown.doc, step.selector).some((el) => unseen || seen(el))) {
          return await runOut('control-not-found')
        }
        await tick(POLL_MS)
      } else if (step.kind === 'click') {
        const chosen = this.#choose(shown, step, never)
        if (typeof chosen === 'string') return stop(chosen)
        this.#press(shown, chosen, acts)
        const next = acts.clicks[chosen.selector]
        if (next !== undefined) shown = await this.#show(next, null)
        await tick(SETTLE_MS)
        if (step.expect !== undefined && !queryAll(shown.doc, step.expect).some(seen)) {
          return await runOut('not-confirmed')
        }
      } else if (step.kind === 'type') {
        if (FAKE_SECRET.test(step.selector)) return stop('refused-field')
      } else {
        page = { status: shown.status, url: shown.url, html: shown.html }
      }
      ran += 1
    }
    return { ran, page, stop: null, url: shown?.url ?? '' }
  }

  /**
   * What a click presses: `selector`, then each of `or`, the first element that can be seen and
   * that no refusal covers; with `unseen`, then one that can't be seen. Or why none.
   */
  #choose(
    shown: Shown,
    step: ClickStep,
    never: readonly string[],
  ): { el: PageNode; selector: string } | 'control-not-found' | 'buy-control' {
    const candidates = [step.selector, ...(step.or ?? [])]
    /** Whether a refusal covered an element a candidate matched. */
    const met = { refused: false }
    const pick = (fits: (el: PageNode) => boolean) => {
      for (const selector of candidates) {
        for (const el of queryAll(shown.doc, selector)) {
          if (!fits(el)) continue
          const covered =
            FAKE_BUY.test(selector) ||
            never.some((n) => closest(el, n) !== null || queryAll(el, n).length > 0)
          if (covered) {
            met.refused = true
            continue
          }
          return { el, selector }
        }
      }
      return null
    }
    const chosen = pick(seen) ?? (step.unseen === true ? pick((el) => !seen(el)) : null)
    return chosen ?? (met.refused ? 'buy-control' : 'control-not-found')
  }

  /**
   * A press on a local-market store's own add control (its form posts to `addAction` and the
   * brand): one more of the page's product in that brand's cart, up to the stock, and the page
   * shows the store's confirmation when it confirms.
   */
  #press(shown: Shown, chosen: { el: PageNode }, acts: ActsFile): void {
    const action = closest(chosen.el, 'form')?.attrs.get('action') ?? ''
    const found = storesOf(acts).find(({ def }) => action.includes(def.addAction))
    if (found === undefined) return
    const { def: store, local } = found
    const brand = local
      ? (action.slice(action.indexOf(store.addAction) + store.addAction.length).split('/')[0] ?? '')
      : MAIN_CART
    const product = new URL(shown.url).pathname.split('/').filter(Boolean).at(-1) ?? ''
    if ((local && brand === '') || product === '') return
    const cart = this.#carts.get(brand) ?? new Map<string, number>()
    this.#carts.set(brand, cart)
    const had = cart.get(product) ?? 0
    if (had < (this.#switches.stock[product] ?? Number.POSITIVE_INFINITY)) {
      cart.set(product, had + 1)
    }
    if (this.#switches.confirms) {
      shown.html = withAtEnd(shown.html, store.added)
      shown.doc = parsePage(shown.html)
    }
    const units = [...cart.values()].reduce((n, q) => n + q, 0)
    this.#log.info({ local, units, products: cart.size }, 'fake cart add')
  }

  /** The page an act's `open` or click shows: the wall when a test set one, else the folder's. */
  async #show(url: string, wall: string | null): Promise<Shown> {
    const page =
      wall === null
        ? await this.#page(url, true)
        : { status: 200, url, html: await this.#file(wall) }
    return { ...page, doc: parsePage(page.html) }
  }

  async #file(name: string): Promise<string> {
    if (this.#dir === null) throw new BrowserError('away', 'The fake browser has no pages folder.')
    return await readFile(join(this.#dir, FileName.parse(name)), 'utf8')
  }

  async #page(url: string, drawn: boolean): Promise<BrowserPage> {
    if (this.#dir === null) throw new BrowserError('away', 'The fake browser has no pages folder.')
    const cart = await this.#cartPage(url)
    if (cart !== null) return { status: 200, url, html: cart }
    const pages = PagesFile.parse(
      JSON.parse(await readFile(join(this.#dir, 'pages.json'), 'utf8')) as unknown,
    )
    const bare = url.split('?')[0] ?? url
    const entry = pages[url] ?? pages[bare]
    // A plain name serves both kinds; an object serves each kind its own file, or 404.
    const file =
      entry === undefined || typeof entry === 'string' ? entry : drawn ? entry.drawn : entry.fetched
    if (file === undefined) return { status: 404, url, html: '<html><body></body></html>' }
    return { status: 200, url, html: await this.#file(file) }
  }

  /** A local-market store's cart page drawn from its cart, or null (none, or it is empty). */
  async #cartPage(url: string): Promise<string | null> {
    const acts = await this.#acts()
    let u: URL
    try {
      u = new URL(url)
    } catch {
      return null
    }
    const found = storesOf(acts).find(({ def }) => u.pathname === def.cartPath)
    if (found === undefined) return null
    const { def: store, local } = found
    const brand =
      local && store.brandParam !== undefined
        ? (u.searchParams.get(store.brandParam) ?? '')
        : MAIN_CART
    if (local && brand === '') return null
    const cart = this.#carts.get(brand)
    if (cart === undefined || cart.size === 0) return null
    let cents = 0
    const rows = [...cart].map(([id, quantity]) => {
      const product = acts.products[id]
      cents += Math.round(Number(product?.price ?? '0') * 100) * quantity
      return filled(store.row, {
        id,
        name: product?.name ?? '',
        price: product?.price ?? '',
        quantity: String(quantity),
      })
    })
    const subtotal = filled(store.subtotal, { subtotal: (cents / 100).toFixed(2) })
    const template = await this.#file(store.cartFile)
    return template.replace('<!-- ROWS -->', rows.join('') + subtotal)
  }
}
