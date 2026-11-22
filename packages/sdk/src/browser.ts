// A signed-in page from the owner's own browser (ADR-0051, #1015). A portal declares the exact
// https hosts it reads in its manifest's `browserHosts`; once the owner linked a browser and
// allowed a host in the Silas extension, `ctx.browser.get(url)` has the extension fetch that page
// with the browser's own cookies and hand back its HTML. Core checks every ask before it leaves
// (https, a declared host, no user info, GET only), keeps a person's pace per host, and never
// stores or logs the page: the HTML goes to the caller and nowhere else. Parse it and drop it.
// Core itself never fetches a signed-in page and never holds a session or a cookie.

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
] as const
export type BrowserErrorCode = (typeof BROWSER_ERROR_CODES)[number]

/** The largest page core hands back: 5 MB of text. */
export const MAX_BROWSER_PAGE_BYTES = 5 * 1024 * 1024
/** How long one page may take once it left, before it is `timeout`. */
export const BROWSER_TIMEOUT_MS = 30_000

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
  /** When the extension last answered, or null. */
  lastSeenAt: string | null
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
