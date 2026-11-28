// What the extension's page says. Opened as the toolbar popup it lists every site; opened in a tab
// with `?host=<site>` (core's `open`, ADR-0053) it shows that one site: what Silas may do there, a
// big Allow (the browser's own prompt, from that click), then the drawn switch when a portal reads
// the site drawn, under it the act switch when a portal acts there (ADR-0054), and "You can close
// this tab". Opened at the act switch (`&switch=act`, core's `open` for a fill while acting is
// off, ADR-0079), the page marks that switch and scrolls to it, and changes nothing. While the
// owner paused the extension, both say so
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
  /** A portal clicks and types on this site (ADR-0054), and whether the owner let it. */
  actDeclared?: boolean
  actOn?: boolean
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
  'The extension opens the page in a background tab of its own, reads its text once the browser drew it and closes the tab. Reading never clicks or types.'

/** The third switch's words (ADR-0054): what acting is, and what is never done. */
export const ACT_LABEL = 'Let Silas click and type on this site'
export const ACT_SENTENCE =
  'When you ask, Silas opens pages here and clicks and types for you, such as filling your cart, also while nobody is at the PC: in a background tab of its own, or a minimized window of its own when none is open, never taking your screen. It never types a password, code or card number, never changes a card or an address, never gets past a sign-in or robot check, and never presses buy, place order or one-click: only your own Buy now places an order.'
/** Under the act switch while drawn reading is off for the site. */
export const ACT_NEEDS_DRAWN = 'Turn on reading pages after the browser draws them first.'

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

/** The one switch core's `open` may point the page at (ADR-0079): the act switch. */
export type PageSwitch = 'act'

/** The extension's own page for one site, at a switch when core's `open` named one. */
export const pageUrl = (
  getURL: (path: string) => string,
  host: string,
  at: PageSwitch | null = null,
): string =>
  getURL(`popup.html?host=${encodeURIComponent(host)}${at === null ? '' : `&switch=${at}`}`)

/** The site a page was opened for (`?host=`), or null for the full list. */
export function hostOfPage(search: string): string | null {
  const host = new URLSearchParams(search).get('host')
  return host === null || host === '' ? null : host
}

/** The switch a page was opened at (`&switch=act`), or null: it only marks it, never sets it. */
export function switchOfPage(search: string): PageSwitch | null {
  return new URLSearchParams(search).get('switch') === 'act' ? 'act' : null
}

/** Above the act switch when the page was opened at it: why it opened, and that it is the owner's. */
export const ACT_ASKED =
  'Silas asked to click and type on this site for you, and this switch is off. It stays off until you turn it on here: Silas can’t turn it on.'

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
      /** The act switch, when a portal acts on the site; usable only while drawn reading is on. */
      act: ActSwitch | null
      done: string
      note: string | null
      paused: PausedNotice | null
    }

/**
 * The one-site page for `host`, from the worker's view; `at` is the switch core's `open` pointed
 * at, which the page marks and scrolls to and never changes.
 */
export function hostPage(view: unknown, host: string, at: PageSwitch | null = null): HostPage {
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
        'Reading never clicks or types. Clicking and typing have a switch of their own, and no order is placed without your own Buy now.',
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
    act: actSwitch(row, at === 'act'),
    done: 'You can close this tab.',
    note,
    paused,
  }
}

/** The act switch as the page draws it. */
export interface ActSwitch {
  on: boolean
  label: string
  sentence: string
  usable: boolean
  note: string | null
  /** Core's `open` pointed the page here (ADR-0079): marked and scrolled to, never switched. */
  asked: string | null
}

/** The act switch of an allowed site, or null when no portal acts there (ADR-0054). */
export function actSwitch(row: HostRow, asked = false): ActSwitch | null {
  if (row.actDeclared !== true) return null
  const on = row.actOn === true
  return {
    on,
    label: ACT_LABEL,
    sentence: ACT_SENTENCE,
    usable: row.drawnOn,
    note: row.drawnOn ? null : ACT_NEEDS_DRAWN,
    asked: asked && !on ? ACT_ASKED : null,
  }
}
