// A signed-in page from the owner's own browser (ADR-0051, #1015). A portal declares the exact
// https hosts it reads in its manifest's `browserHosts`; once the owner linked a browser and
// allowed a host in the Silas extension, `ctx.browser.get(url)` has the extension fetch that page
// with the browser's own cookies and hand back its HTML. Core checks every ask before it leaves
// (https, a declared host, no user info, GET only), keeps a person's pace per host, and never
// stores or logs the page: the HTML goes to the caller and nowhere else. Parse it and drop it.
// Core itself never fetches a signed-in page and never holds a session or a cookie.
//
// A drawn page (ADR-0052): some sites fill their pages in with their own scripts after the page
// loads, so a fetch gets empty placeholders. A portal that lists such a host in its manifest's
// `browserDrawnHosts` may call `ctx.browser.getDrawn(url)`: the extension opens the page in a
// background tab of its own, waits until the browser drew it, reads its HTML once and closes the
// tab. Only once the owner turned on "Read pages after the browser draws them" for that site in
// the extension; it ships off. Same checks, queue and pace as a fetch: a drawn read is one page.

/** Why a page didn't come back. Every code is the portal's to handle; none of them is a bug. */
export const BROWSER_ERROR_CODES = [
  /** No browser is linked to this home (`cli browser link`, or the hub's Settings page). */
  'not-linked',
  /** A browser is linked but isn't running now, or its extension isn't connected. */
  'away',
  /** The URL's host isn't one of the portal's `browserHosts`, or the URL isn't plain https. */
  'host-not-declared',
  /** The owner hasn't allowed this host in the extension (the browser's own permission). */
  'host-not-allowed',
  /** The owner paused the extension. */
  'paused',
  /** Past the pace: too many asks waiting, or the host's hourly or daily ceiling is reached. */
  'too-many',
  /** The page is bigger than MAX_BROWSER_PAGE_BYTES. */
  'too-big',
  /** The page redirected to another host. */
  'left-host',
  /** No answer within BROWSER_TIMEOUT_MS, or the fetch failed in the browser. */
  'timeout',
  /** A drawn read of a host the portal's manifest doesn't list in `browserDrawnHosts`. */
  'drawn-not-declared',
  /**
   * The owner hasn't turned on "Read pages after the browser draws them" for this site in the
   * extension (or took the browser's `scripting` permission back). Their switch, never forced.
   */
  'drawn-not-granted',
  /**
   * The extension the browser runs is from before drawn reading: the owner presses Reload on the
   * browser's extensions page. Plain fetches still work.
   */
  'extension-too-old',
  /** A drawn read's `ready` or `gone` selector is empty, too long or holds a control character. */
  'bad-selector',
  // An act (ADR-0054): clicking and typing in the owner's browser, and the owner's Buy now.
  /** An act on a host the portal's manifest doesn't list in `browserActHosts`. */
  'act-not-declared',
  /** The owner hasn't turned on "Let Silas click and type on this site" for the site. */
  'act-not-granted',
  /** An act outside a chain the owner started: a job, an automation, a nudge, a listener, MCP. */
  'not-owners',
  /** A place outside the owner's press: a press in the body or a Telegram button, nothing else. */
  'not-pressed',
  /** An act's steps aren't ones the extension takes (see ActStep and the caps). */
  'bad-step',
  /** A sign-in, one-time code or robot check showed: the owner's to do. */
  'needs-sign-in',
  /** A step's control, or what a `wait` waited for, wasn't on the page. */
  'control-not-found',
  /** A click on a buy, payment, address, gift card, membership or sign-in control was refused. */
  'buy-control',
  /** Typing into a password, one-time code or card field was refused. */
  'refused-field',
  /** The ticket is no checkout the extension holds now (it was placed, released or expired). */
  'not-held',
  /** The page no longer shows what the check saw: nothing was pressed. */
  'changed',
  /** The extension placed its most orders for today. */
  'place-limit',
  /** The control a place named isn't one the extension knows as a place-order control. */
  'not-a-place-control',
  /** A click's `expect` never showed: the page didn't confirm what the click was for (ADR-0079). */
  'not-confirmed',
] as const
export type BrowserErrorCode = (typeof BROWSER_ERROR_CODES)[number]

/** The largest page core hands back: 5 MB of text. */
export const MAX_BROWSER_PAGE_BYTES = 5 * 1024 * 1024
/** How long one page may take once it left, before it is `timeout`. */
export const BROWSER_TIMEOUT_MS = 30_000
/** The longest `ready` or `gone` selector a drawn read may carry. */
export const MAX_DRAWN_SELECTOR_CHARS = 200

/** A refused or failed page. Its message is core's own words, never the page or its URL. */
export class BrowserError extends Error {
  override name = 'BrowserError'
  readonly code: BrowserErrorCode

  constructor(code: BrowserErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export const isBrowserError = (err: unknown): err is BrowserError =>
  err instanceof Error && err.name === 'BrowserError' && 'code' in err

/** What the portal sees of the link. */
export interface BrowserState {
  /** Whether a browser is linked to this home. */
  linked: boolean
  /** Whether it is linked but not connected now (closed, or the extension is off). */
  away: boolean
  /** Which of this portal's `browserHosts` the owner allowed in the extension. */
  allowed: readonly string[]
  /**
   * Which of this portal's `browserDrawnHosts` the owner turned drawn reading on for (and
   * allowed): `getDrawn` reads only these.
   */
  drawn: readonly string[]
  /**
   * The connected extension is from before drawn reading, so `getDrawn` answers
   * `extension-too-old` until the owner presses Reload on the browser's extensions page.
   */
  extensionOld: boolean
  /**
   * Which of this portal's `browserActHosts` the owner let Silas click and type on (and turned
   * drawn reading on for): `act` runs only on these (ADR-0054).
   */
  acting: readonly string[]
  /**
   * The connected extension is from before acting, so `act` answers `extension-too-old` until the
   * owner presses Reload on the browser's extensions page.
   */
  actOld: boolean
  /**
   * The owner paused the extension (its last hello or state said so): every ask answers `paused`
   * until they press Resume reading on its page. Their switch, in the browser; core can't resume.
   */
  paused: boolean
  /** When the extension last answered, or null. */
  lastSeenAt: string | null
}

/**
 * What a drawn read waits for before the page is read. With neither selector, the page is read
 * once its element count stayed the same for a short quiet period. Either way the extension gives
 * up at its hard timeout (`timeout`).
 */
export interface DrawnOptions {
  /**
   * A CSS selector the page must match before it is read, such as the list that holds the
   * filled cards. A selector list ("a, b") is fine, so a sign-in form can end the wait too.
   * Data only: it goes to `querySelector`, never run as code. At most MAX_DRAWN_SELECTOR_CHARS.
   */
  ready?: string
  /** A CSS selector the page must no longer match, such as an empty placeholder (`.card:empty`). */
  gone?: string
  signal?: AbortSignal
}

/** One page, as the browser fetched it. */
export interface BrowserPage {
  /** The HTTP status of the final response. */
  status: number
  /** The final URL, after redirects: always on the host that was asked for. */
  url: string
  /** The page's text. Parse it and drop it: never store or log it. */
  html: string
}

export interface PluginBrowser {
  /** The link as this portal sees it. Never fails: with no link it says `linked: false`. */
  state(): Promise<BrowserState>
  /**
   * Fetches one page with GET through the owner's browser. Waits its turn on the host's queue
   * (a person's pace), then up to BROWSER_TIMEOUT_MS. Rejects with a BrowserError.
   */
  get(url: string, opts?: { signal?: AbortSignal }): Promise<BrowserPage>
  /**
   * Reads one page after the owner's browser drew it (ADR-0052): the extension opens it in a
   * background tab of its own, waits for `ready`/`gone` (or a quiet period), reads its HTML once
   * and closes the tab. Only on a host in `browserDrawnHosts` that the owner turned drawn reading
   * on for (`state().drawn`). Same queue and pace as `get`; rejects with a BrowserError. A drawn
   * page's `status` is the navigation's, or 200 when the browser doesn't say.
   */
  getDrawn(url: string, opts?: DrawnOptions): Promise<BrowserPage>
  /**
   * Clicks and types in the owner's browser (ADR-0054): the extension runs `steps` in a
   * background tab of its own on one host of `browserActHosts` the owner switched acting on for
   * (`state().acting`). Only from code that runs for the owner (an action their press or message
   * called, a Telegram command or button): never a job, a listener or an automation
   * (`not-owners`). Rejects with a BrowserError when nothing ran (a refusal); resolves with how
   * far it got, its `stop` code when a step stopped it, and how its tab ended. The extension
   * itself never types a secret or presses a buy control, whatever the steps say.
   */
  act(steps: readonly ActStep[], opts?: ActOptions): Promise<ActResult>
  /**
   * The owner's Buy now (ADR-0054): presses the place-order control `control` names in the tab
   * an act held under `ticket`, once, only while every `expect` still reads exactly so, and only
   * from code that runs for the owner's press (a press in the body or a Telegram button under
   * the portal's own message; `not-pressed` otherwise). Answers the page the press led to; the
   * tab comes to the front. Rejects with a BrowserError when nothing was pressed.
   */
  place(ticket: string, opts: PlaceOptions): Promise<PlaceResult>
  /**
   * Ends a hold: `hand-over` brings the tab to the front for the owner (Edit), `close` closes it
   * (Cancel). Answers false when the hold was already gone. Only from code that runs for the owner.
   */
  release(
    ticket: string,
    how: 'hand-over' | 'close',
    opts?: { signal?: AbortSignal },
  ): Promise<boolean>
  /**
   * Asks the extension to show its own page for `host` at the switch "Let Silas click and type on
   * this site" (ADR-0079): `sent` when it went now, `waiting` when the browser is away (it goes
   * at the next hello, for 15 minutes, also for a site already allowed), `too-old` when the
   * extension must be reloaded first. Only for a host in `browserActHosts` (`act-not-declared`)
   * and only in a chain the owner started (`not-owners`). It opens a page and changes nothing:
   * the switch is the owner's own press.
   */
  open(host: string): Promise<'sent' | 'waiting' | 'too-old'>
  /**
   * Starts the linked browser when it is away, for a fill the owner asked for (ADR-0079): core
   * starts it through Explorer, never as its own child, waits up to BROWSER_WAKE_MS for the
   * extension's hello, and answers whether the link is connected now. True at once when it
   * already is; false when no browser is linked, nothing could be started, or no hello came.
   * Only for a portal that declares `browserActHosts` and only in a chain the owner started
   * (`not-owners`). Read `state()` again afterwards: the hello says what the owner allows.
   */
  wake(opts?: { signal?: AbortSignal }): Promise<boolean>
}

/** How long `wake` waits for the extension's hello after starting the browser. */
export const BROWSER_WAKE_MS = 90_000

/** The most steps one act may have. */
export const MAX_ACT_STEPS = 12
/** The longest text one `type` step may type. */
export const MAX_ACT_TEXT_CHARS = 200
/** The most `never` selectors one act may carry. */
export const MAX_ACT_NEVER = 20
/** The most `expect` texts one place may check. */
export const MAX_PLACE_EXPECT = 4
/** The most selectors a click's `or` may list after its first. */
export const MAX_ACT_OR = 8
/** The longest `pace` an act may ask for between its pages. */
export const MAX_ACT_PACE_MS = 5_000
/** How long an act may take once it left, before it is `timeout`: the extension's 90 s and some. */
export const ACT_TIMEOUT_MS = 100_000
/** How long a held tab waits for the owner's Buy now, Edit or Cancel, in the extension. */
export const ACT_HOLD_MS = 15 * 60_000

/** One step of an act: data the extension's own constant functions run, never code. */
export type ActStep =
  /** Opens an https address on the act's host: the first step always does. */
  | { kind: 'open'; url: string }
  /**
   * Waits until a CSS selector matches an element that can be seen: one with a box, not hidden
   * (about 20 seconds at most). An extension from before ADR-0079 only asks that it is there.
   * With `unseen`, an element that is there but can't be seen ends the wait too: a control in
   * a row of the page that is folded shut.
   */
  | { kind: 'wait'; selector: string; unseen?: true }
  /**
   * Clicks the first element a selector matches, then lets its page load. With `or` (ADR-0079),
   * `selector` and then each of `or` is tried in that order, and the first one that matches an
   * element that can be seen and that no refusal covers (the extension's lists, the act's `never`)
   * is clicked; with none to see the step stops `control-not-found`, and when every one seen was
   * refused, `buy-control`. With `expect`, a selector (or list) that shows the click did what
   * it was for must match within the step's time, else the step stops `not-confirmed`. With
   * `unseen`, when none of them can be seen, the first that is there and that no refusal covers
   * is clicked all the same (a folded row's own form still takes the press); one that can be
   * seen always goes first.
   */
  | { kind: 'click'; selector: string; or?: readonly string[]; expect?: string; unseen?: true }
  /** Types text into the first input a selector matches (never a password, code or card field). */
  | { kind: 'type'; selector: string; text: string }
  /** Reads the page's HTML: the last step only. Parse it and drop it. */
  | { kind: 'read' }

export interface ActOptions {
  /** Selectors no click may touch, on top of the extension's own list: the portal's buy buttons. */
  never?: readonly string[]
  /** How the tab ends when every step ran: closed (the default), handed over, or held. */
  end?: 'close' | 'hand-over' | 'hold'
  /** How the tab ends when a step stopped it: closed (the default) or handed over as it is. */
  onStop?: 'close' | 'hand-over'
  /**
   * A fixed wait in milliseconds before each `open` after the first, so an act takes its pages
   * at a steady pace (ADR-0079): at most MAX_ACT_PACE_MS, never random.
   */
  pace?: number
  signal?: AbortSignal
}

/**
 * Whether an act needs an extension that knows ADR-0079's steps (protocol 5): a click with `or`
 * or `expect`, a wait or click with `unseen`, or a `pace`. Core answers `extension-too-old` for
 * one sent to an older extension; an act with none of them runs on protocol 4 as before.
 */
export const actNeedsUnattended = (steps: readonly ActStep[], opts?: ActOptions): boolean =>
  (opts?.pace ?? 0) > 0 ||
  steps.some(
    (s) =>
      (s.kind === 'click' && (s.or !== undefined || s.expect !== undefined)) ||
      ((s.kind === 'click' || s.kind === 'wait') && s.unseen !== undefined),
  )

/** Why an act's `pace` can't be sent, or null when it can. */
export function actPaceProblem(pace: number | undefined): string | null {
  if (pace === undefined) return null
  return Number.isInteger(pace) && pace >= 0 && pace <= MAX_ACT_PACE_MS
    ? null
    : `a pace is a whole number of milliseconds, at most ${String(MAX_ACT_PACE_MS)}`
}

/** What a stop of an act may say: the act ran, then this stopped it. */
export const ACT_STOP_CODES = [
  'needs-sign-in',
  'control-not-found',
  'buy-control',
  'refused-field',
  'left-host',
  'timeout',
  'too-big',
  'paused',
  'act-not-granted',
  'host-not-allowed',
  'not-confirmed',
] as const satisfies readonly BrowserErrorCode[]
export type ActStopCode = (typeof ACT_STOP_CODES)[number]

export interface ActResult {
  /** How many steps ran (the first `open` included). */
  ran: number
  /** How its tab ended. */
  end: 'closed' | 'handed-over' | 'held'
  /** The hold's ticket, for `place` or `release`, when `end` is `held`. */
  ticket: string | null
  /** The page a last `read` step read, or null. Parse it and drop it. */
  page: BrowserPage | null
  /** What stopped it, or null when every step ran. */
  stop: ActStopCode | null
}

export interface PlaceOptions {
  /** The place-order control's selector; the extension presses it only if it knows it as one. */
  control: string
  /** Texts the page must still show exactly (spaces folded): the total, the card's last four. */
  expect: readonly { selector: string; text: string }[]
  signal?: AbortSignal
}

export interface PlaceResult {
  /** The page the press led to (the store's own "order placed" page), or null when none came. */
  page: BrowserPage | null
}

const plainText = (text: string, max: number): boolean => {
  if (text.length > max) return false
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

/**
 * The act's host and the address of each `open`, or why its steps can't be sent: at most
 * MAX_ACT_STEPS, the first an `open`, every `open` an https address of one host the portal
 * declares for acting, a `read` only last, selectors as a drawn read's, text of at most
 * MAX_ACT_TEXT_CHARS with no control characters.
 */
export function actStepsProblem(
  steps: readonly ActStep[],
  actHosts: readonly string[],
): { host: string } | { problem: string; code: 'bad-step' | 'act-not-declared' } {
  const bad = (problem: string) => ({ problem, code: 'bad-step' as const })
  if (!Array.isArray(steps) || steps.length === 0) return bad('an act needs steps')
  if (steps.length > MAX_ACT_STEPS) return bad(`at most ${String(MAX_ACT_STEPS)} steps`)
  let host: string | null = null
  for (const [i, step] of steps.entries()) {
    const kind = (step as { kind?: unknown }).kind
    if (i === 0 && kind !== 'open') return bad('the first step opens an address')
    if (kind === 'open') {
      let u: URL
      try {
        u = new URL((step as { url: string }).url)
      } catch {
        return bad('an open step needs an https address')
      }
      if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '') {
        return bad('an open step needs a plain https address')
      }
      if (!actHosts.includes(u.hostname)) {
        return { problem: "that host isn't one the portal acts on", code: 'act-not-declared' }
      }
      if (host !== null && u.hostname !== host) return bad('an act stays on one host')
      host = u.hostname
    } else if (kind === 'wait' || kind === 'click' || kind === 'type') {
      const { selector } = step as { selector?: unknown }
      if (typeof selector !== 'string' || drawnSelectorProblem(selector) !== null) {
        return bad('a selector must be plain text of at most 200 characters')
      }
      const { unseen } = step as { unseen?: unknown }
      if (unseen !== undefined && (unseen !== true || kind === 'type')) {
        return bad('"unseen" is true on a wait or a click, or left out')
      }
      if (kind === 'click') {
        const { or, expect } = step as { or?: unknown; expect?: unknown }
        if (
          or !== undefined &&
          (!Array.isArray(or) ||
            or.length === 0 ||
            or.length > MAX_ACT_OR ||
            or.some((s) => typeof s !== 'string' || drawnSelectorProblem(s) !== null))
        ) {
          return bad(`a click's "or" is 1 to ${String(MAX_ACT_OR)} plain selectors`)
        }
        if (
          expect !== undefined &&
          (typeof expect !== 'string' || drawnSelectorProblem(expect) !== null)
        ) {
          return bad('a click\'s "expect" is a plain selector of at most 200 characters')
        }
      }
      if (kind === 'type') {
        const { text } = step as { text?: unknown }
        if (typeof text !== 'string' || !plainText(text, MAX_ACT_TEXT_CHARS)) {
          return bad(`typed text is plain and at most ${String(MAX_ACT_TEXT_CHARS)} characters`)
        }
      }
    } else if (kind === 'read') {
      if (i !== steps.length - 1) return bad('a read step comes last')
    } else {
      return bad('a step is open, wait, click, type or read')
    }
  }
  return host === null ? bad('an act needs an address') : { host }
}

/** Why an act's `never` list or a place's `expect` list can't be sent, or null when it can. */
export function actListsProblem(
  never: readonly string[] | undefined,
  expect: readonly { selector: string; text: string }[] | undefined,
): string | null {
  const neverList = never ?? []
  if (neverList.length > MAX_ACT_NEVER) return `at most ${String(MAX_ACT_NEVER)} never selectors`
  if (neverList.some((s) => typeof s !== 'string' || drawnSelectorProblem(s) !== null)) {
    return 'a never selector must be plain text of at most 200 characters'
  }
  const expectList = expect ?? []
  if (expectList.length > MAX_PLACE_EXPECT)
    return `at most ${String(MAX_PLACE_EXPECT)} expect texts`
  for (const e of expectList) {
    if (typeof e.selector !== 'string' || drawnSelectorProblem(e.selector) !== null) {
      return 'an expect selector must be plain text of at most 200 characters'
    }
    if (typeof e.text !== 'string' || !plainText(e.text, MAX_ACT_TEXT_CHARS)) {
      return 'an expect text is plain and at most 200 characters'
    }
  }
  return null
}

/** Why a drawn read's selector can't be sent, or null when it can. */
export function drawnSelectorProblem(selector: string): string | null {
  if (selector.trim() === '') return 'empty'
  if (selector.length > MAX_DRAWN_SELECTOR_CHARS) {
    return `longer than ${String(MAX_DRAWN_SELECTOR_CHARS)} characters`
  }
  for (const ch of selector) {
    const code = ch.charCodeAt(0)
    if (code < 0x20 || code === 0x7f) return 'a control character'
  }
  return null
}

/** An exact host name a manifest may declare: lower-case labels, a dot, no port, no wildcard. */
const HOST =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** Why a `browserHosts` entry can't be declared, or null when it can. */
export function browserHostProblem(host: string): string | null {
  if (host.includes('*')) return 'a wildcard'
  if (/[/?#]/.test(host)) return 'a path'
  if (host.includes(':')) return 'a port or a scheme'
  if (host !== host.toLowerCase()) return 'upper-case letters'
  if (!HOST.test(host)) return 'not a host name'
  return null
}

/** Problems with a list of hosts that must each be one of a wider list, once. */
function subsetProblems(
  field: string,
  wider: string,
  list: readonly string[],
  of: readonly string[],
): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const host of list) {
    if (!of.includes(host)) {
      problems.push(`"${host}" in ${field} isn't in ${wider}; declare it there too`)
    } else if (seen.has(host)) {
      problems.push(`"${host}" is in ${field} twice`)
    }
    seen.add(host)
  }
  return problems
}

/** Problems with a manifest's `browserDrawnHosts`: each one of its `browserHosts`, once. */
export const browserDrawnHostsProblems = (
  drawn: readonly string[],
  hosts: readonly string[],
): string[] => subsetProblems('browserDrawnHosts', 'browserHosts', drawn, hosts)

/**
 * Problems with a manifest's `browserActHosts` (ADR-0054): each one of its `browserDrawnHosts`,
 * once, so an act is never wider than the drawn read the owner turned on.
 */
export const browserActHostsProblems = (
  act: readonly string[],
  drawn: readonly string[],
): string[] => subsetProblems('browserActHosts', 'browserDrawnHosts', act, drawn)
