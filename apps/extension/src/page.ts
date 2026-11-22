// What the extension's page says. Opened as the toolbar popup it lists every site; opened in a tab
// with `?host=<site>` (core's `open`, ADR-0053) it shows that one site: what Silas may do there, a
// big Allow (the browser's own prompt, from that click), then the drawn switch when a portal reads
// the site drawn, and "You can close this tab". While the owner paused the extension, both say so
// at their top, with Resume reading as the main button (#1031); while another browser holds the
// link, both say so and how to move it here (#1033). This file holds the words, the
// one-site page and the popup's order as data, with no chrome.* and no DOM, so the tests run it in
// Node; popup.ts draws it.

/** A site as the worker reports it. */
export interface HostRow {
  host: string
  allowed: boolean
  lastFetchedAt: string | null
  drawnDeclared: boolean
  drawnOn: boolean
}

/** The worker's answer to the page's `view`. */
export interface View {
  connected: boolean
  /** Another browser holds the link (#1033): core refused this one, which tries each minute. */
  elsewhere?: boolean
  paused: boolean
  hosts: HostRow[]
}

/** The switch's words: what drawn reading is, in one sentence. */
export const DRAWN_LABEL = 'Read pages after the browser draws them'
export const DRAWN_SENTENCE =
  'The extension opens the page in a background tab of its own, reads its text once the browser drew it and closes the tab; it still never clicks, types or posts.'

/** While the worker gives no answer (it is starting, or was just reloaded). */
export const STARTING = 'The extension is starting, try again.'

/** The page's line while no core answers: where the link is made. */
export const NOT_LINKED =
  'Not linked yet: press Connect in a portal’s Set-up (the Amazon portal’s, say), or Link a browser on the hub’s Settings page.'

/**
 * The page's line while another browser holds the link (#1033): Silas reads through one browser
 * at a time, the first to connect, and how to move it here.
 */
export const HELD_ELSEWHERE =
  'Another browser holds the link: Silas reads through one browser at a time. To read through this one, turn Silas Portals off on the other browser’s extensions page, or quit that browser; this one takes the link within a minute.'

/** The status line while linked: reading on, or (the paused notice says the rest) only linked. */
export const LINKED_ON = 'Linked to Silas Portals. Reading is on.'
export const LINKED = 'Linked to Silas Portals.'

/** The quiet control at the foot of the popup while reading is on (#1031). */
export const PAUSE_BUTTON = 'Pause all reading'
export const PAUSE_LINE =
  'Stops every read through this browser until you resume. Your sites and switches stay as they are.'

/** The notice at the top of the popup and the one-site page while paused (#1031). */
export const PAUSED_TITLE = 'Reading is paused'
export const PAUSED_LINE = 'Silas reads nothing through this browser until you resume.'
export const RESUME_BUTTON = 'Resume reading'

/** The popup's line when no portal declares a site. */
export const NO_SITES = 'No portal asks for a page yet.'

export interface PausedNotice {
  title: string
  line: string
  resume: string
}

/** The pause control: the notice with Resume while paused, else the labelled Pause at the foot. */
export type PauseControl =
  ({ kind: 'paused' } & PausedNotice) | { kind: 'pause'; button: string; line: string }

const PAUSED: PausedNotice = { title: PAUSED_TITLE, line: PAUSED_LINE, resume: RESUME_BUTTON }

export function pauseControl(view: View): PauseControl {
  return view.paused
    ? { kind: 'paused', ...PAUSED }
    : { kind: 'pause', button: PAUSE_BUTTON, line: PAUSE_LINE }
}

/** The popup's status line. */
export function statusLine(view: View): string {
  if (!view.connected) return NOT_LINKED
  if (view.elsewhere === true) return HELD_ELSEWHERE
  return view.paused ? LINKED : LINKED_ON
}

/** When a site was last read, in the browser's own date and time. */
export const lastReadText = (at: string | null): string =>
  at === null ? 'never read' : `read ${new Date(at).toLocaleString()}`

/**
 * The popup's sites: the allowed ones first, each shown whole; the rest folded under one line,
 * open only while none is allowed (so the first Allow is in sight).
 */
export function siteList(view: View): {
  allowed: HostRow[]
  others: HostRow[]
  othersSummary: string
  othersOpen: boolean
} {
  const allowed = view.hosts.filter((h) => h.allowed)
  const others = view.hosts.filter((h) => !h.allowed)
  const n = others.length
  return {
    allowed,
    others,
    othersSummary: `${String(n)} other ${n === 1 ? 'site' : 'sites'} a portal can ask for`,
    othersOpen: allowed.length === 0,
  }
}

/** The extension's own page for one site. */
export const pageUrl = (getURL: (path: string) => string, host: string): string =>
  getURL(`popup.html?host=${encodeURIComponent(host)}`)

/** The site a page was opened for (`?host=`), or null for the full list. */
export function hostOfPage(search: string): string | null {
  const host = new URLSearchParams(search).get('host')
  return host === null || host === '' ? null : host
}

/** Whether a worker's answer is a view (it may give none while it starts). */
export const isView = (v: unknown): v is View =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as View).connected === 'boolean' &&
  Array.isArray((v as View).hosts)

/** Every one-site page but `starting` carries the paused notice at its top, or null. */
export type HostPage =
  | { kind: 'starting'; text: string }
  | { kind: 'unknown'; text: string; paused: PausedNotice | null }
  | {
      kind: 'ask'
      title: string
      lines: string[]
      allow: string
      note: string | null
      paused: PausedNotice | null
    }
  | {
      kind: 'allowed'
      title: string
      drawn: { on: boolean; label: string; sentence: string } | null
      done: string
      note: string | null
      paused: PausedNotice | null
    }

/** The one-site page for `host`, from the worker's view. */
export function hostPage(view: unknown, host: string): HostPage {
  if (!isView(view)) return { kind: 'starting', text: STARTING }
  const paused = view.paused ? PAUSED : null
  const row = view.hosts.find((h) => h.host === host)
  if (row === undefined) {
    return {
      kind: 'unknown',
      text: `No portal reads ${host}, so there is nothing to allow there.`,
      paused,
    }
  }
  const note = !view.connected ? NOT_LINKED : view.elsewhere === true ? HELD_ELSEWHERE : null
  if (!row.allowed) {
    return {
      kind: 'ask',
      title: `Allow Silas Portals on ${host}`,
      lines: [
        `Silas reads pages on ${host} with your sign-in, at a person’s pace, for the portal that asked.`,
        'It never clicks, types, posts or buys.',
      ],
      allow: 'Allow',
      note,
      paused,
    }
  }
  return {
    kind: 'allowed',
    title: `${host} is allowed`,
    drawn: row.drawnDeclared
      ? { on: row.drawnOn, label: DRAWN_LABEL, sentence: DRAWN_SENTENCE }
      : null,
    done: 'You can close this tab.',
    note,
    paused,
  }
}
