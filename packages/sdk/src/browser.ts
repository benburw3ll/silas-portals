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
