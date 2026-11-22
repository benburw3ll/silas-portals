// What the extension's page says. Opened as the toolbar popup it lists every site; opened in a tab
// with `?host=<site>` (core's `open`, ADR-0053) it shows that one site: what Silas may do there, a
// big Allow (the browser's own prompt, from that click), then the drawn switch when a portal reads
// the site drawn, and "You can close this tab". This file holds the words and the one-site page as
// data, with no chrome.* and no DOM, so the tests run it in Node; popup.ts draws it.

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

export type HostPage =
  | { kind: 'starting'; text: string }
  | { kind: 'unknown'; text: string }
  | { kind: 'ask'; title: string; lines: string[]; allow: string; note: string | null }
  | {
      kind: 'allowed'
      title: string
      drawn: { on: boolean; label: string; sentence: string } | null
      done: string
      note: string | null
    }

/** The one-site page for `host`, from the worker's view. */
export function hostPage(view: unknown, host: string): HostPage {
  if (!isView(view)) return { kind: 'starting', text: STARTING }
  const row = view.hosts.find((h) => h.host === host)
  if (row === undefined) {
    return { kind: 'unknown', text: `No portal reads ${host}, so there is nothing to allow there.` }
  }
  const note = view.connected ? null : NOT_LINKED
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
  }
}
