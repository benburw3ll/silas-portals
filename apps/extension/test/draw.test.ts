// A drawn read in the extension (ADR-0052), with a fake `chrome` and a fake clock: every refusal
// opens no tab; the extension's own tab is closed on success, on a timeout and off the host;
// scripts run only in that tab, main frame, isolated, and only this extension's constant
// functions; the switch ships off; a dead worker's leftover tab is closed. Synthetic hosts only.
import { describe, expect, it } from 'vitest'
import {
  drawer,
  drawnSites,
  OPENED_KEY,
  probePage,
  readPage,
  setSwitch,
  switchesOn,
  type DrawChrome,
} from '../src/draw.ts'
import { originOf } from '../src/fetch.ts'
import { manifestOf, OPTIONAL_PERMISSIONS, PERMISSIONS } from '../src/manifest.ts'

const HOST = 'shop.example.com'
const FULL = '<html><body><div class="card">Zorbulon lamp</div></body></html>'
/** The owner's own tab, which no drawn read may touch. */
const OWNER_TAB = 7

interface Play {
  allowed?: string[]
  scripting?: boolean
  /** The tab never finishes loading. */
  neverLoads?: boolean
  /** The ready selectors never hold. */
  neverReady?: boolean
  /** Where the page ends up. */
  href?: string
}

function fakeChrome(play: Play = {}) {
  const store = (m: Map<string, unknown>): ChromeStorageArea => ({
    get: (k) => Promise.resolve(m.has(k) ? { [k]: m.get(k) } : {}),
    set: (items) => {
      for (const [k, v] of Object.entries(items)) m.set(k, v)
      return Promise.resolve()
    },
  })
  const local = new Map<string, unknown>()
  const session = new Map<string, unknown>()
  const origins = new Set((play.allowed ?? [HOST]).map(originOf))
  let scripting = play.scripting ?? true
  const tabs = new Map<number, { url: string; status: string; active: boolean }>([
    [OWNER_TAB, { url: `https://${HOST}/cart`, status: 'complete', active: true }],
  ])
  const created: number[] = []
  const removed: number[] = []
  const injected: { tabId: number; frameIds: number[]; world: string; func: unknown }[] = []
  let next = 100
  const api: ChromeScripting = {
    executeScript: (inj) => {
      const func: unknown = inj.func
      injected.push({ ...inj.target, world: inj.world, func })
      const tab = tabs.get(inj.target.tabId)
      if (tab === undefined) return Promise.reject(new Error('No tab with id'))
      const href = play.href ?? tab.url
      const result: unknown =
        func === probePage
          ? { href, matched: play.neverReady !== true, count: 12 }
          : func === readPage
            ? { href, status: 200, html: FULL }
            : undefined
      if (result === undefined) return Promise.reject(new Error('not a constant of draw.ts'))
      return Promise.resolve([{ frameId: 0, result }] as never)
    },
  }
  const c: DrawChrome = {
    permissions: {
      contains: (p) =>
        Promise.resolve(
          p.permissions !== undefined ? scripting : (p.origins ?? []).every((o) => origins.has(o)),
        ),
      remove: (p) => {
        if (p.permissions?.includes('scripting') === true) scripting = false
        return Promise.resolve(true)
      },
    },
    storage: { local: store(local), session: store(session) },
    tabs: {
      create: ({ url, active }) => {
        const id = next++
        created.push(id)
        tabs.set(id, { url, active, status: play.neverLoads === true ? 'loading' : 'complete' })
        return Promise.resolve({ id })
      },
      get: (id) => {
        const t = tabs.get(id)
        return t === undefined
          ? Promise.reject(new Error('No tab with id'))
          : Promise.resolve({ id, status: t.status, url: t.url })
      },
      remove: (id) => {
        removed.push(id)
        tabs.delete(id)
        return Promise.resolve()
      },
    },
    get scripting() {
      return scripting ? api : undefined
    },
  }
  let clock = Date.parse('2026-01-01T09:00:00.000Z')
  const reader = drawer(c, {
    declared: [HOST],
    paused: () => false,
    now: () => clock,
    sleep: (ms) => {
      clock += ms
      return Promise.resolve()
    },
  })
  return { c, reader, tabs, created, removed, injected, session }
}

const ask = (url: string, extra: object = {}) => ({
  type: 'draw',
  id: 'd1',
  url,
  ready: null,
  gone: null,
  ...extra,
})

describe('a drawn read in the extension', () => {
  it('ships off: no site is switched on until the owner turns one on', async () => {
    const f = fakeChrome()
    expect(await switchesOn(f.c)).toEqual([])
    expect(await drawnSites(f.c, [HOST])).toEqual([])
    expect(await f.reader.answer(ask(`https://${HOST}/orders`))).toEqual({
      type: 'refused',
      id: 'd1',
      code: 'drawn-not-granted',
    })
    await setSwitch(f.c, [HOST], HOST, true)
    expect(await drawnSites(f.c, [HOST])).toEqual([HOST])
    // The last switch off gives `scripting` back.
    await setSwitch(f.c, [HOST], HOST, false)
    expect(f.c.scripting).toBeUndefined()
    expect(f.created).toEqual([])
  })

  it('refuses every ask it must not read, and opens no tab for any of them', async () => {
    const cases: [Play, object, string][] = [
      [{}, ask('https://other.example.com/x'), 'host-not-allowed'],
      [{}, ask(`http://${HOST}/x`), 'host-not-allowed'],
      [{}, ask(`https://${HOST}:8443/x`), 'host-not-allowed'],
      [{ allowed: [] }, ask(`https://${HOST}/x`), 'host-not-allowed'],
      [{ scripting: false }, ask(`https://${HOST}/x`), 'drawn-not-granted'],
      [{}, ask(`https://${HOST}/x`, { ready: 'x'.repeat(201) }), 'bad-selector'],
      [{}, ask(`https://${HOST}/x`, { gone: 'a\nb' }), 'bad-selector'],
    ]
    for (const [play, message, code] of cases) {
      const f = fakeChrome(play)
      // The switch is on where a test needs it: the refusal must come from the ask itself.
      await f.c.storage.local.set({ drawnSites: [HOST] })
      expect(await f.reader.answer(message), JSON.stringify(message)).toMatchObject({ code })
      expect(f.created).toEqual([])
      expect(f.injected).toEqual([])
    }
  })

  it('reads its own background tab once drawn, only there, and closes it', async () => {
    const f = fakeChrome()
    await setSwitch(f.c, [HOST], HOST, true)
    const out = await f.reader.answer(ask(`https://${HOST}/orders`, { gone: '.card:empty' }))
    expect(out).toEqual({
      type: 'page',
      id: 'd1',
      status: 200,
      url: `https://${HOST}/orders`,
      html: FULL,
    })
    expect(f.created).toHaveLength(1)
    const own = f.created[0]
    expect(f.removed).toEqual([own])
    expect(f.injected.length).toBeGreaterThanOrEqual(2)
    for (const i of f.injected) {
      expect(i).toMatchObject({ tabId: own, frameIds: [0], world: 'ISOLATED' })
      expect([probePage, readPage]).toContain(i.func)
    }
    // The owner's tab was never touched, and nothing is left to sweep.
    expect(f.tabs.has(OWNER_TAB)).toBe(true)
    expect(f.session.get(OPENED_KEY)).toEqual([])
  })

  it('closes its tab when the page never loads or never gets ready', async () => {
    for (const play of [{ neverLoads: true }, { neverReady: true }]) {
      const f = fakeChrome(play)
      await setSwitch(f.c, [HOST], HOST, true)
      expect(await f.reader.answer(ask(`https://${HOST}/orders`, { ready: '.list' }))).toEqual({
        type: 'refused',
        id: 'd1',
        code: 'timeout',
      })
      expect(f.created).toHaveLength(1)
      expect(f.removed).toEqual(f.created)
    }
  })

  it('answers a page that left the host with no text, and closes its tab', async () => {
    const f = fakeChrome({ href: 'https://elsewhere.example.net/signin' })
    await setSwitch(f.c, [HOST], HOST, true)
    expect(await f.reader.answer(ask(`https://${HOST}/orders`))).toMatchObject({
      type: 'page',
      url: 'https://elsewhere.example.net/signin',
      html: '',
    })
    expect(f.removed).toEqual(f.created)
    expect(f.injected.every((i) => i.func !== readPage)).toBe(true)
  })

  it('closes the tabs a worker that died mid-read left open, and only those', async () => {
    const f = fakeChrome()
    f.tabs.set(55, { url: `https://${HOST}/orders`, status: 'complete', active: false })
    await f.c.storage.session.set({ [OPENED_KEY]: [55] })
    await f.reader.sweep()
    expect(f.removed).toEqual([55])
    expect(f.tabs.has(OWNER_TAB)).toBe(true)
    expect(f.session.get(OPENED_KEY)).toEqual([])
  })
})

describe('the extension manifest', () => {
  it('has scripting only as an optional permission, and none of the forbidden ones', () => {
    const forbidden = ['tabs', 'cookies', 'webRequest', 'history', 'declarativeNetRequest']
    const m = manifestOf({ version: '0.2.0', key: 'example', hosts: [HOST], drawnHosts: [HOST] })
    expect(m.permissions).toEqual([...PERMISSIONS])
    expect(m.optional_permissions).toEqual([...OPTIONAL_PERMISSIONS])
    expect(m.optional_permissions).toEqual(['scripting'])
    for (const p of [...forbidden, 'scripting']) expect(m.permissions).not.toContain(p)
    for (const p of forbidden) expect(m.optional_permissions).not.toContain(p)
    expect(m).not.toHaveProperty('host_permissions')
    expect(m).not.toHaveProperty('content_scripts')
    expect(m).not.toHaveProperty('externally_connectable')
    // With no portal reading drawn, scripting isn't even optional.
    expect(manifestOf({ version: '0.2.0', key: 'example', hosts: [HOST] })).not.toHaveProperty(
      'optional_permissions',
    )
  })
})
