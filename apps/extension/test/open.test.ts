// The extension's own page for one site (ADR-0053), with a fake chrome: core's `open` shows it only
// for a declared site, in a foreground tab whose window comes forward, reusing one already open,
// and ignores a second within 5 seconds; only the extension's own pages reach the worker; and the
// one-site page asks, then shows the drawn switch and "You can close this tab"; and the paused
// notice and the popup's order (#1031), and the line while another browser holds the link (#1033);
// and an open at the acting switch (ADR-0079), which marks it and changes nothing. Synthetic hosts.
import { describe, expect, it } from 'vitest'
import { opener, OPEN_GAP_MS, type OpenChrome } from '../src/open.ts'
import {
  ACT_ASKED,
  HELD_ELSEWHERE,
  hostOfPage,
  hostPage,
  lastReadText,
  LINKED_ON,
  NOT_LINKED,
  pauseControl,
  siteList,
  STARTING,
  statusLine,
  switchOfPage,
  type HostRow,
  type View,
} from '../src/page.ts'
import { fromOwnPage } from '../src/sender.ts'

const HOST = 'shop.example.com'
const ID = 'a'.repeat(32)
const BASE = `chrome-extension://${ID}/`
const runtime = { id: ID, getURL: (path: string) => `${BASE}${path}` }

function fakeChrome(open: ChromeContext[] = []) {
  const calls: string[] = []
  const c: OpenChrome = {
    runtime: {
      getURL: runtime.getURL,
      getContexts: () => Promise.resolve(open),
    },
    tabs: {
      create: (p) => {
        calls.push(`create ${p.url} ${String(p.active)}`)
        return Promise.resolve({ id: 7, windowId: 3 })
      },
      update: (tabId, p) => {
        calls.push(`update ${String(tabId)} ${p.url ?? ''} ${String(p.active)}`)
        return Promise.resolve({ id: tabId })
      },
    },
    windows: {
      update: (windowId, p) => {
        calls.push(`focus ${String(windowId)} ${String(p.focused)}`)
        return Promise.resolve()
      },
      create: (p) => {
        calls.push(`window ${p.url}`)
        return Promise.resolve()
      },
    },
  }
  return { c, calls }
}

describe('core’s open', () => {
  it('opens only the extension’s own page, for a declared site, in front, once in 5 seconds', async () => {
    let now = 1_000_000
    const { c, calls } = fakeChrome()
    const open = opener(c, { declared: [HOST], now: () => now })
    expect(await open({ type: 'open', host: 'other.example.net' })).toBe(false)
    expect(await open({ type: 'open', host: 'https://evil.example.org/' })).toBe(false)
    expect(calls).toEqual([])

    expect(await open({ type: 'open', host: HOST })).toBe(true)
    expect(calls).toEqual([`create ${BASE}popup.html?host=${HOST} true`, 'focus 3 true'])
    now += OPEN_GAP_MS - 1
    expect(await open({ type: 'open', host: HOST })).toBe(false)
    expect(calls).toHaveLength(2)
    now += 1
    expect(await open({ type: 'open', host: HOST })).toBe(true)
  })

  it('opens the page at the acting switch, which it marks and never changes (ADR-0079)', async () => {
    const { c, calls } = fakeChrome()
    const open = opener(c, { declared: [HOST] })
    expect(await open({ type: 'open', host: HOST, switch: 'act' })).toBe(true)
    const url = `${BASE}popup.html?host=${HOST}&switch=act`
    // The page and its window, and nothing else: the opener has no hold on a switch at all.
    expect(calls).toEqual([`create ${url} true`, 'focus 3 true'])
    expect(switchOfPage(new URL(url).search)).toBe('act')
    // Any other word opens the page as before.
    const other = fakeChrome()
    await opener(other.c, { declared: [HOST] })({ type: 'open', host: HOST, switch: 'drawn' })
    expect(other.calls[0]).toBe(`create ${BASE}popup.html?host=${HOST} true`)
    expect(switchOfPage(`?host=${HOST}`)).toBeNull()

    // The page marks the act switch while it is off, and shows it as it is.
    const row: HostRow = {
      host: HOST,
      allowed: true,
      lastFetchedAt: null,
      drawnDeclared: true,
      drawnOn: true,
      actDeclared: true,
      actOn: false,
    }
    const view: View = { connected: true, paused: false, hosts: [row] }
    expect(hostPage(view, HOST, 'act')).toMatchObject({
      kind: 'allowed',
      act: { on: false, usable: true, asked: ACT_ASKED },
    })
    expect(hostPage(view, HOST)).toMatchObject({ act: { asked: null } })
    expect(hostPage({ ...view, hosts: [{ ...row, actOn: true }] }, HOST, 'act')).toMatchObject({
      act: { on: true, asked: null },
    })
  })

  it('brings the page already open to the front instead of opening another', async () => {
    const shown: ChromeContext = {
      contextType: 'TAB',
      documentUrl: `${BASE}popup.html?host=${HOST}`,
      tabId: 12,
      windowId: 4,
    }
    const { c, calls } = fakeChrome([shown])
    expect(await opener(c, { declared: [HOST] })({ type: 'open', host: HOST })).toBe(true)
    expect(calls).toEqual([`update 12 ${BASE}popup.html?host=${HOST} true`, 'focus 4 true'])
  })
})

describe('who may change a switch', () => {
  it('takes the popup and the extension’s page in a tab, never a script in a site’s tab', () => {
    // The toolbar popup: no tab.
    expect(
      fromOwnPage({ id: ID, url: `${BASE}popup.html`, origin: BASE.slice(0, -1) }, runtime),
    ).toBe(true)
    // Its page opened in a tab by core's open.
    const inTab = { id: ID, url: `${BASE}popup.html?host=${HOST}`, tab: { id: 12 } }
    expect(fromOwnPage({ ...inTab, origin: BASE.slice(0, -1) }, runtime)).toBe(true)
    // A script the extension ran in a site's tab: its id, the site's address.
    const injected = {
      id: ID,
      url: `https://${HOST}/orders`,
      origin: `https://${HOST}`,
      tab: { id: 13 },
    }
    expect(fromOwnPage(injected, runtime)).toBe(false)
    expect(fromOwnPage({ ...inTab, origin: `https://${HOST}` }, runtime)).toBe(false)
    expect(fromOwnPage({ ...inTab, id: 'b'.repeat(32) }, runtime)).toBe(false)
    expect(fromOwnPage(undefined, runtime)).toBe(false)
  })
})

describe('the page for one site', () => {
  const view = (allowed: boolean, drawnDeclared = true): View => ({
    connected: true,
    paused: false,
    hosts: [{ host: HOST, allowed, lastFetchedAt: null, drawnDeclared, drawnOn: false }],
  })

  it('asks with a big Allow, then shows the drawn switch and that the tab can close', () => {
    expect(hostOfPage(`?host=${HOST}`)).toBe(HOST)
    expect(hostOfPage('')).toBeNull()
    const ask = hostPage(view(false), HOST)
    expect(ask).toMatchObject({ kind: 'ask', allow: 'Allow', note: null })
    expect(ask.kind === 'ask' && ask.lines.join(' ')).toMatch(
      /Reading never clicks or types.*no order is placed without your own Buy now/,
    )
    const allowed = hostPage(view(true), HOST)
    expect(allowed).toMatchObject({
      kind: 'allowed',
      drawn: { on: false },
      done: 'You can close this tab.',
    })
    expect(hostPage(view(true, false), HOST)).toMatchObject({ kind: 'allowed', drawn: null })
  })

  it('says a site no portal reads, a worker still starting, and a browser not linked yet', () => {
    expect(hostPage(view(false), 'other.example.net').kind).toBe('unknown')
    expect(hostPage(undefined, HOST)).toEqual({ kind: 'starting', text: STARTING })
    expect(hostPage({ ...view(false), connected: false }, HOST)).toMatchObject({ note: NOT_LINKED })
  })

  it('says at its top that reading is paused, with Resume reading, and nothing while on (#1031)', () => {
    const paused = { title: 'Reading is paused', resume: 'Resume reading' }
    for (const allowed of [false, true]) {
      expect(hostPage({ ...view(allowed), paused: true }, HOST)).toMatchObject({ paused })
      expect(hostPage(view(allowed), HOST)).toMatchObject({ paused: null })
    }
  })
})

describe('the popup (#1031)', () => {
  const row = (host: string, allowed: boolean, lastFetchedAt: string | null = null): HostRow => ({
    host,
    allowed,
    lastFetchedAt,
    drawnDeclared: false,
    drawnOn: false,
  })
  const popup = (paused: boolean, hosts: HostRow[]): View => ({ connected: true, paused, hosts })

  it('shows Resume reading at the top while paused, and a labelled Pause all reading while on', () => {
    expect(pauseControl(popup(true, []))).toEqual({
      kind: 'paused',
      title: 'Reading is paused',
      line: 'Silas reads nothing through this browser until you resume.',
      resume: 'Resume reading',
    })
    const on = pauseControl(popup(false, []))
    expect(on).toMatchObject({ kind: 'pause', button: 'Pause all reading' })
    expect(on.kind === 'pause' && on.line).toMatch(/^Stops every read through this browser/)
    expect(statusLine(popup(false, []))).toBe('Linked to Silas Portals. Reading is on.')
    expect(statusLine(popup(true, []))).toBe('Linked to Silas Portals.')
    expect(statusLine({ ...popup(false, []), connected: false })).toBe(NOT_LINKED)
  })

  it('says another browser holds the link, and how to move it here (#1033)', () => {
    const refused = { ...popup(false, [row(HOST, false)]), elsewhere: true }
    expect(statusLine(refused)).toBe(HELD_ELSEWHERE)
    expect(HELD_ELSEWHERE).toMatch(/^Another browser holds the link/)
    expect(HELD_ELSEWHERE).toMatch(/turn Silas Portals off .* or quit that browser/)
    expect(hostPage(refused, HOST)).toMatchObject({ kind: 'ask', note: HELD_ELSEWHERE })
    expect(statusLine({ ...refused, elsewhere: false })).toBe(LINKED_ON)
  })

  it('lists the allowed sites first and folds the rest, open only while none is allowed', () => {
    const at = '2026-01-01T09:00:00.000Z'
    const hosts = [
      row('a.example.com', false),
      row(HOST, true, at),
      row('b.example.com', false),
      row('c.example.com', false),
    ]
    const sites = siteList(popup(false, hosts))
    expect(sites.allowed.map((h) => h.host)).toEqual([HOST])
    expect(sites.others.map((h) => h.host)).toEqual([
      'a.example.com',
      'b.example.com',
      'c.example.com',
    ])
    expect(sites).toMatchObject({
      othersSummary: '3 other sites a portal can ask for',
      othersOpen: false,
    })
    expect(siteList(popup(false, [row(HOST, false)]))).toMatchObject({
      othersSummary: '1 other site a portal can ask for',
      othersOpen: true,
    })
    // The browser's own date and time, never the stored ISO string.
    expect(lastReadText(at)).toBe(`read ${new Date(at).toLocaleString()}`)
    expect(lastReadText(at)).not.toContain(at)
    expect(lastReadText(null)).toBe('never read')
  })
})
