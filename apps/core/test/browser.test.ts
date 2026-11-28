// The browser link (ADR-0051, #1015) with a fake extension and a fake clock: what an ask must be
// to leave, the pace, what the log and the audit keep, that one browser holds the link (#1033),
// who the `browser` token reaches, and that linking then unlinking leaves nothing behind.
// Synthetic hosts and pages only.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import {
  BROWSER_WAKE_MS,
  BrowserError,
  defineManifest,
  definePlugin,
  SDK_API_VERSION,
  type BrowserPage,
} from '@silas/sdk'
import { pino } from 'pino'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { BROWSER, HUB_ONLY_SCOPES } from '../src/auth/scopes.ts'
import { fakeLauncher, windowsLauncher, type ProcessRunner } from '../src/ops/browser-launcher.ts'
import {
  browserLink,
  EXTENSION_ID,
  extensionLines,
  formatLinkStatus,
  guidePath,
  hostManifestPath,
  memoryKeys,
  memoryRegistry,
  REGISTRY_KEYS,
  type LinkTokens,
} from '../src/ops/browser-link.ts'
import {
  auditAction,
  BrowserService,
  DRAWN_PROTOCOL,
  OPEN_PROTOCOL,
  PACE,
  PIECE_CHARS,
  type BrowserFetchRow,
  type ExtensionSeen,
  type ToExtension,
} from '../src/plugins/browser.ts'
import { FakeBrowser } from '../src/plugins/browser-fake.ts'
import {
  encodeFrame,
  linkHolder,
  nextHello,
  piecesOf,
  provesCore,
  replaced,
  serveExtension,
} from '../src/tools/browser-host.ts'
import { BUILD_FILE, readBuild } from '../src/version.ts'
import { healthProof } from '../src/core-file.ts'
import { testApp, type TestApp } from './helpers.ts'

const HOST = 'shop.example.com'
const PAGE = '<html><body><p>Zorbulon order list</p></body></html>'
const URL_ASKED = `https://${HOST}/orders/list?filter=zorbulon-words`

/**
 * A fake extension that answers each ask (a fetch or a drawn read) with `answer(url)`. Its hello
 * says `protocol` and `drawn` only when given: without them it is an extension from before
 * drawn reading (ADR-0052).
 */
function setUp(
  opts: {
    linked?: boolean
    allowed?: string[]
    paused?: boolean
    protocol?: number
    drawn?: string[]
    drawnHosts?: string[]
  } = {},
) {
  let clock = Date.parse('2026-01-01T09:00:00.000Z')
  const waits: number[] = []
  const lines: string[] = []
  const rows: BrowserFetchRow[] = []
  const service = new BrowserService({
    log: pino({ level: 'info' }, { write: (s: string) => lines.push(s) }),
    linked: () => opts.linked ?? true,
    record: (row) => {
      rows.push(row)
      return Promise.resolve()
    },
    now: () => clock,
    sleep: (ms) => {
      waits.push(ms)
      clock += Math.max(0, ms)
      return Promise.resolve()
    },
  })
  const asks: string[] = []
  const sent: ToExtension[] = []
  let answer: (url: string) => { status: number; url: string; html: string } = (url) => ({
    status: 200,
    url,
    html: PAGE,
  })
  const handle = { current: null as ReturnType<BrowserService['attach']> | null }
  const connect = () => {
    handle.current = service.attach({
      send: (m: ToExtension) => {
        sent.push(m)
        if (m.type !== 'ask' && m.type !== 'draw') return
        asks.push(m.url)
        const page = answer(m.url)
        queueMicrotask(() => {
          for (const p of piecesOf({ type: 'page', id: m.id, ...page })) {
            handle.current?.receive(JSON.stringify(p))
          }
        })
      },
      close: () => undefined,
    })
    handle.current.receive(
      JSON.stringify({
        type: 'hello',
        version: '0.1.0',
        ...(opts.protocol === undefined ? {} : { protocol: opts.protocol }),
        allowed: opts.allowed ?? [HOST],
        ...(opts.drawn === undefined ? {} : { drawn: opts.drawn }),
        paused: opts.paused ?? false,
      }),
    )
  }
  const browser = service.forPlugin(
    'example',
    [HOST],
    new AbortController().signal,
    'cause-1',
    opts.drawnHosts ?? [],
  )
  return {
    service,
    browser,
    connect,
    asks,
    sent,
    waits,
    lines,
    rows,
    tick: (ms: number) => {
      clock += ms
    },
    answerWith: (f: typeof answer) => {
      answer = f
    },
  }
}

const codeOf = async (p: Promise<BrowserPage>): Promise<string> => {
  try {
    await p
    return 'ok'
  } catch (err) {
    return err instanceof BrowserError ? err.code : String(err)
  }
}

/**
 * A service that keeps what the extension said, and browsers that connect to it (#1033): each
 * connects and says hello with its sites, and answers an ask with PAGE. What core sent each one,
 * and whether it closed it.
 */
function twoBrowsers() {
  const lines: string[] = []
  const kept: ExtensionSeen[] = []
  const service = new BrowserService({
    log: pino({ level: 'info' }, { write: (s: string) => lines.push(s) }),
    linked: () => true,
    stagedVersion: '0.3.0',
    remember: (seen) => {
      kept.push(seen)
      return Promise.resolve()
    },
    sleep: () => Promise.resolve(),
  })
  const browser = (allowed: string[], version = '0.3.0') => {
    const b = {
      sent: [] as ToExtension[],
      closed: false,
      handle: null as ReturnType<BrowserService['attach']> | null,
    }
    b.handle = service.attach({
      send: (m) => {
        b.sent.push(m)
        if (m.type !== 'ask') return
        queueMicrotask(() => {
          for (const p of piecesOf({
            type: 'page',
            id: m.id,
            status: 200,
            url: m.url,
            html: PAGE,
          })) {
            b.handle?.receive(JSON.stringify(p))
          }
        })
      },
      close: () => {
        b.closed = true
      },
    })
    const hello = { type: 'hello', version, protocol: OPEN_PROTOCOL, allowed, paused: false }
    b.handle.receive(JSON.stringify(hello))
    return b
  }
  return { service, kept, lines, browser }
}

describe('ctx.browser through the extension', () => {
  it('returns a declared and allowed page, and refuses every other ask with its code', async () => {
    const t = setUp()
    expect(await codeOf(t.browser.get(URL_ASKED))).toBe('away')
    t.connect()
    const page = await t.browser.get(URL_ASKED)
    expect(page).toEqual({ status: 200, url: URL_ASKED, html: PAGE })
    expect(await t.browser.state()).toMatchObject({ linked: true, away: false, allowed: [HOST] })

    expect(await codeOf(t.browser.get('https://other.example.com/'))).toBe('host-not-declared')
    expect(await codeOf(t.browser.get(`http://${HOST}/`))).toBe('host-not-declared')
    expect(await codeOf(t.browser.get(`https://someone:pw@${HOST}/`))).toBe('host-not-declared')
    expect(await codeOf(t.browser.get(`https://${HOST}:8443/`))).toBe('host-not-declared')

    t.answerWith(() => ({ status: 200, url: 'https://elsewhere.example.net/', html: PAGE }))
    expect(await codeOf(t.browser.get(`https://${HOST}/a`))).toBe('left-host')
    t.answerWith((url) => ({ status: 200, url, html: 'x'.repeat(5 * 1024 * 1024 + 1) }))
    expect(await codeOf(t.browser.get(`https://${HOST}/b`))).toBe('too-big')
    // Only what left reached the extension: never an undeclared, http or user-info URL.
    expect(t.asks.every((u) => u.startsWith(`https://${HOST}/`))).toBe(true)

    expect(await codeOf(setUp({ linked: false }).browser.get(URL_ASKED))).toBe('not-linked')
    const notAllowed = setUp({ allowed: [] })
    notAllowed.connect()
    expect(await codeOf(notAllowed.browser.get(URL_ASKED))).toBe('host-not-allowed')
    const paused = setUp({ paused: true })
    paused.connect()
    expect(await codeOf(paused.browser.get(URL_ASKED))).toBe('paused')
    // The portal sees the owner's pause (#1031); a browser reading is not paused.
    expect(await paused.browser.state()).toMatchObject({ linked: true, paused: true })
    expect(await t.browser.state()).toMatchObject({ paused: false })
  })

  it('keeps a person’s pace: 3 seconds between pages, 60 an hour on a host', async () => {
    const t = setUp()
    t.connect()
    await t.browser.get(`https://${HOST}/1`)
    await t.browser.get(`https://${HOST}/2`)
    expect(t.waits.slice(0, 2)).toEqual([0, PACE.gapMs])
    for (let i = 3; i <= PACE.perHour; i++) await t.browser.get(`https://${HOST}/${String(i)}`)
    expect(t.asks).toHaveLength(PACE.perHour)
    expect(await codeOf(t.browser.get(`https://${HOST}/61`))).toBe('too-many')
    expect(t.asks).toHaveLength(PACE.perHour)
    // A second portal on the same host shares the queue.
    const other = t.service.forPlugin('other', [HOST], new AbortController().signal, 'c-2')
    expect(await codeOf(other.get(`https://${HOST}/62`))).toBe('too-many')
    t.tick(3_600_000)
    expect(await codeOf(t.browser.get(`https://${HOST}/63`))).toBe('ok')
  })

  it('tells an extension older than the staged one to reload itself', () => {
    const sent: ToExtension[] = []
    const service = new BrowserService({
      log: pino({ level: 'silent' }),
      linked: () => true,
      stagedVersion: '0.2.0',
    })
    // Each one says hello and goes away, as a reload closes the old connection first.
    const hello = (version: string) => {
      const h = service.attach({ send: (m) => sent.push(m), close: () => undefined })
      h.receive(JSON.stringify({ type: 'hello', version, allowed: [], paused: false }))
      h.detach()
    }
    const reloads = () => sent.filter((m) => m.type === 'reload')
    hello('0.2.0')
    expect(reloads()).toEqual([])
    hello('0.1.9')
    expect(reloads()).toEqual([{ type: 'reload' }])
  })

  it('keeps the link with the first browser and refuses a second, with the reason (#1033)', async () => {
    const { service, kept, lines, browser } = twoBrowsers()
    const first = browser([HOST])
    // A second browser, older and with nothing allowed: told why, told to reload, and closed.
    const second = browser([], '0.2.0')
    expect(first.closed).toBe(false)
    expect(first.sent).toEqual([{ type: 'link', holder: true }])
    expect(second.sent).toEqual([
      { type: 'link', holder: false, reason: 'another-browser' },
      { type: 'reload' },
    ])
    expect(second.closed).toBe(true)
    expect(linkHolder(second.sent[0])).toBe(false)
    expect(linkHolder(first.sent[0])).toBe(true)
    expect(linkHolder({ type: 'reload' })).toBeNull()
    // The same sites: the first keeps it.
    expect(browser([HOST]).closed).toBe(true)

    // What core keeps and shows stays the first one's word, and reads go through it.
    second.handle?.receive(JSON.stringify({ type: 'state', allowed: [], paused: true }))
    expect(kept.map((k) => [k.allowed, k.paused])).toEqual([[[HOST], false]])
    expect(service.view()).toMatchObject({ connected: true, allowed: [HOST], paused: false })
    const b = service.forPlugin('example', [HOST], new AbortController().signal, 'c')
    expect((await b.get(URL_ASKED)).html).toBe(PAGE)
    expect(second.sent.some((m) => m.type === 'ask')).toBe(false)

    // Once the first goes away, the next to connect takes the link.
    first.handle?.detach()
    const third = browser([])
    expect(third.sent).toEqual([{ type: 'link', holder: true }])
    expect(kept.at(-1)?.allowed).toEqual([])
    // The log names the refusal once and a count, never a site of the refused one.
    const said = lines.map((l) => (JSON.parse(l) as { msg: string }).msg)
    expect(said.filter((m) => m === 'another browser was refused the link')).toHaveLength(1)
    expect(lines.find((l) => l.includes('went away'))).toContain('"refused":2')
  })

  it('hands the link to a browser that allows more sites than the holder (#1033)', async () => {
    const { service, kept, browser } = twoBrowsers()
    // A browser with nothing allowed got there first (a restart, say).
    const bare = browser([])
    const b = service.forPlugin('example', [HOST], new AbortController().signal, 'c')
    expect(await codeOf(b.get(URL_ASKED))).toBe('host-not-allowed')
    // The one the owner allowed the store in takes the link; the first hears so and is closed.
    const owner = browser([HOST])
    expect(bare.sent.at(-1)).toEqual({ type: 'link', holder: false, reason: 'another-browser' })
    expect(bare.closed).toBe(true)
    expect(owner.closed).toBe(false)
    expect(owner.sent.map(linkHolder)).toEqual([false, true])
    // Its hello is the holder's word now, and reads go through it.
    expect(kept.map((k) => k.allowed)).toEqual([[], [HOST]])
    expect((await b.get(URL_ASKED)).html).toBe(PAGE)
    expect(owner.sent.some((m) => m.type === 'ask')).toBe(true)
    // The first comes back a minute later, still allowing less: refused, and nothing of it kept.
    const again = browser([])
    expect(again.closed).toBe(true)
    expect(kept).toHaveLength(2)
    // The old holder's late detach changes nothing.
    bare.handle?.detach()
    expect(service.view()).toMatchObject({ connected: true, allowed: [HOST] })
  })

  it('keeps the count across a restart, from the audit', async () => {
    const now = Date.parse('2026-01-01T09:00:00.000Z')
    const past = Array.from({ length: PACE.perHour }, (_, i) => now - 60_000 + i)
    const service = new BrowserService({
      log: pino({ level: 'silent' }),
      linked: () => true,
      pastFetches: () => Promise.resolve(past),
      now: () => now,
      sleep: () => Promise.resolve(),
    })
    service
      .attach({ send: () => undefined, close: () => undefined })
      .receive(JSON.stringify({ type: 'hello', version: '0.1.0', allowed: [HOST], paused: false }))
    const b = service.forPlugin('example', [HOST], new AbortController().signal, 'c')
    expect(await codeOf(b.get(URL_ASKED))).toBe('too-many')
  })

  it('logs and audits the host, status and bytes, never the path, the query or the page', async () => {
    const t = setUp()
    t.connect()
    await t.browser.get(URL_ASKED)
    await codeOf(t.browser.get('https://other.example.com/secret-path?q=zorbulon'))
    const kept = JSON.stringify([t.lines.map((l) => JSON.parse(l) as unknown), t.rows])
    expect(kept).toContain(HOST)
    expect(kept).toContain('"outcome":"200"')
    expect(kept).toContain(`"bytes":${String(Buffer.byteLength(PAGE))}`)
    for (const leak of [
      '/orders',
      'filter',
      'zorbulon',
      'Zorbulon',
      'secret-path',
      'other.example',
    ]) {
      expect(kept).not.toContain(leak)
    }
  })

  it('cuts a page into pieces under the socket limit', () => {
    const pieces = piecesOf({
      type: 'page',
      id: 'a',
      status: 200,
      url: URL_ASKED,
      html: 'y'.repeat(PIECE_CHARS * 2 + 1),
    })
    expect(pieces).toHaveLength(3)
    expect(pieces.map((p) => JSON.stringify(p).length).every((n) => n < 64 * 1024)).toBe(true)
  })
})

describe('a drawn read through the extension (ADR-0052)', () => {
  const granted = { protocol: DRAWN_PROTOCOL, drawn: [HOST], drawnHosts: [HOST] }

  it('leaves only when declared drawn, granted and asked of an extension that can draw', async () => {
    const t = setUp(granted)
    t.connect()
    const page = await t.browser.getDrawn(URL_ASKED, { gone: '.card:empty' })
    expect(page).toEqual({ status: 200, url: URL_ASKED, html: PAGE })
    expect(t.sent.filter((m) => m.type === 'draw')).toEqual([
      {
        type: 'draw',
        id: expect.any(String) as string,
        url: URL_ASKED,
        ready: null,
        gone: '.card:empty',
      },
    ])
    expect(await t.browser.state()).toMatchObject({ drawn: [HOST], extensionOld: false })

    // Not declared drawn by this portal, though another declares it and the owner granted it.
    const undeclared = t.service.forPlugin('other', [HOST], new AbortController().signal, 'c-2')
    expect(await codeOf(undeclared.getDrawn(URL_ASKED))).toBe('drawn-not-declared')
    expect(await codeOf(t.browser.getDrawn(URL_ASKED, { ready: 'x'.repeat(201) }))).toBe(
      'bad-selector',
    )
    // The owner hasn't turned drawn reading on for the site.
    const off = setUp({ ...granted, drawn: [] })
    off.connect()
    expect(await codeOf(off.browser.getDrawn(URL_ASKED))).toBe('drawn-not-granted')
    expect(off.sent.some((m) => m.type === 'draw')).toBe(false)

    // An extension from before drawn reading: a clean refusal, and its fetches still work.
    const old = setUp({ drawnHosts: [HOST] })
    old.connect()
    expect(await codeOf(old.browser.getDrawn(URL_ASKED))).toBe('extension-too-old')
    expect(await old.browser.state()).toMatchObject({ drawn: [], extensionOld: true })
    expect(old.sent.some((m) => m.type === 'draw')).toBe(false)
    expect(await codeOf(old.browser.get(URL_ASKED))).toBe('ok')
    // An old hello that claims drawn sites anyway is taken as drawing nothing.
    const claims = setUp({ drawn: [HOST], drawnHosts: [HOST] })
    claims.connect()
    expect(await codeOf(claims.browser.getDrawn(URL_ASKED))).toBe('extension-too-old')
  })

  it('keeps what the extension said only while linked', async () => {
    let linked = true
    const kept: ExtensionSeen[] = []
    const service = new BrowserService({
      log: pino({ level: 'silent' }),
      linked: () => linked,
      remember: (seen) => {
        kept.push(seen)
        return Promise.resolve()
      },
    })
    const h = service.attach({ send: () => undefined, close: () => undefined })
    h.receive(
      JSON.stringify({
        type: 'hello',
        version: '0.2.0',
        protocol: 2,
        allowed: [HOST],
        drawn: [HOST],
        paused: false,
      }),
    )
    expect(kept.map((k) => k.drawn)).toEqual([[HOST]])
    // Unlinked while the socket stays open: a later state must not write the cleared row back.
    linked = false
    h.receive(JSON.stringify({ type: 'state', allowed: [HOST], drawn: [], paused: false }))
    await Promise.resolve()
    expect(kept).toHaveLength(1)
  })

  it('shares the pace with fetches, and audits the flag without the path, query or page', async () => {
    const t = setUp(granted)
    t.connect()
    await t.browser.get(`https://${HOST}/1`)
    await t.browser.getDrawn(URL_ASKED, { ready: '.card-list', gone: '.card:empty' })
    expect(t.waits.slice(0, 2)).toEqual([0, PACE.gapMs])
    expect(t.rows.map((r) => [r.host, r.drawn, r.outcome])).toEqual([
      [HOST, false, '200'],
      [HOST, true, '200'],
    ])
    expect(auditAction(HOST, true)).toBe(`browser-drawn:${HOST}`)
    const kept = JSON.stringify([t.lines.map((l) => JSON.parse(l) as unknown), t.rows])
    expect(kept).toContain('"drawn":true')
    for (const leak of ['/orders', 'filter', 'zorbulon', 'Zorbulon', '.card']) {
      expect(kept).not.toContain(leak)
    }
  })
})

describe('the dev fake browser (ADR-0052)', () => {
  let dir: string
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('serves a fetch the empty cards and a drawn read the full ones', async () => {
    dir = await mkdtemp(join(tmpdir(), 'silas-fake-browser-'))
    await writeFile(join(dir, 'orders.html'), '<div class="card"></div>')
    await writeFile(join(dir, 'orders-drawn.html'), '<div class="card">Zorbulon lamp</div>')
    await writeFile(
      join(dir, 'pages.json'),
      JSON.stringify({
        [`https://${HOST}/orders`]: { fetched: 'orders.html', drawn: 'orders-drawn.html' },
      }),
    )
    const fake = new FakeBrowser({ dir, log: pino({ level: 'silent' }) })
    const b = fake.forPlugin('example', [HOST], undefined, undefined, [HOST])
    expect((await b.get(`https://${HOST}/orders`)).html).toBe('<div class="card"></div>')
    expect((await b.getDrawn(`https://${HOST}/orders`)).html).toContain('Zorbulon lamp')
    const plain = fake.forPlugin('example', [HOST])
    expect(await codeOf(plain.getDrawn(`https://${HOST}/orders`))).toBe('drawn-not-declared')
  })
})

describe('the browser token', () => {
  let t: TestApp
  let token: string
  beforeAll(async () => {
    t = await testApp({ automations: true, nudges: true })
    token = (await t.tokens.create('browser-link', [BROWSER])).token
  })

  it('is refused by every route but its socket, the events stream and admin ones included', async () => {
    const routes = t.app.routes.filter(
      (r) => r.method !== 'ALL' && r.path.startsWith('/v1/') && r.path !== '/v1/health',
    )
    expect(routes.length).toBeGreaterThan(50)
    for (const { method, path } of routes) {
      if (path.startsWith('/v1/browser/')) continue
      const res = await t.call(method, path.replace(/:(\w+)/g, 'zorbulon'), {
        token,
        ...(method === 'GET' || method === 'DELETE' ? {} : { body: {} }),
      })
      expect(res.status, `${method} ${path}`).toBe(403)
    }
    expect((await t.call('GET', '/v1/events', { token })).status).toBe(403)
    expect((await t.call('POST', '/v1/actions/example.hello', { token, body: {} })).status).toBe(
      403,
    )
    // Admin can't open the browser socket: only the link's own token answers asks.
    expect((await t.call('GET', '/v1/browser/socket', { token: t.admin })).status).toBe(403)
    // The screens listener (ADR-0019) must refuse it as it refuses admin.
    expect(HUB_ONLY_SCOPES).toEqual(expect.arrayContaining(['admin', BROWSER]))
  })
})

describe('the host program', () => {
  it('sends a reconnected core the latest state, not the first hello (ADR-0052)', () => {
    const hello = {
      type: 'hello',
      version: '0.2.0',
      protocol: 2,
      allowed: [HOST],
      drawn: [HOST],
      paused: false,
    }
    const state = { type: 'state', allowed: [HOST], drawn: [], paused: true }
    expect(nextHello(nextHello(null, hello), state)).toEqual({ ...hello, drawn: [], paused: true })
    expect(nextHello(null, state)).toBeNull()
    expect(nextHello(hello, { type: 'page', id: 'a' })).toBe(hello)
  })

  it('sees when an install replaced the build in its folder, and a run from source never is (#1124)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-host-build-'))
    try {
      const stamp = (id: string) =>
        writeFile(
          join(dir, BUILD_FILE),
          JSON.stringify({ id, commit: null, commitTime: null, dirty: false, builtAt: null }),
        )
      // No stamp: a run from source, never replaced.
      const dev = readBuild(dir)
      expect(replaced(dir, dev)).toBe(false)
      await stamp('aaaaaaaaaa')
      const mine = readBuild(dir)
      expect(replaced(dir, mine)).toBe(false)
      // An install puts another build in the same folder, and while it swaps there is none.
      await stamp('bbbbbbbbbb')
      expect(replaced(dir, mine)).toBe(true)
      await rm(join(dir, BUILD_FILE))
      expect(replaced(dir, mine)).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('ends on its next message once an install replaced its build, and when the browser closes (#1124)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-host-install-'))
    const stamp = (id: string) =>
      writeFile(
        join(dir, BUILD_FILE),
        JSON.stringify({ id, commit: null, commitTime: null, dirty: false, builtAt: null }),
      )
    const tick = () => new Promise((resolve) => setImmediate(resolve))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      // A fake install folder with the build the host started from.
      await stamp('aaaaaaaaaa')
      const input = new PassThrough()
      const sent: object[] = []
      const closed: string[] = []
      const exits: number[] = []
      const side = serveExtension({
        input,
        dir,
        send: (m) => sent.push(m),
        close: (reason) => closed.push(reason),
        exit: (code) => exits.push(code),
      })
      const hello = { type: 'hello', version: '0.2.0', protocol: 2, allowed: [HOST], paused: false }
      input.write(encodeFrame(hello))
      await tick()
      expect(sent).toEqual([hello])
      expect(side.hello).toEqual(hello)

      // An install puts another build in the folder: nothing happens until the next message.
      await stamp('bbbbbbbbbb')
      await tick()
      expect(exits).toEqual([])
      const state = { type: 'state', allowed: [HOST], drawn: [], paused: true }
      input.write(encodeFrame(state))
      await tick()
      // That message still goes on to core; then the socket closes and the host exits.
      expect(sent).toEqual([hello, state])
      expect(closed).toEqual(['replaced by a newer build'])
      expect(side.ended).toBe(true)
      expect(exits).toEqual([])
      vi.advanceTimersByTime(1_000)
      expect(exits).toEqual([0])
      // Nothing more passes on once it is leaving.
      input.write(encodeFrame({ type: 'state', allowed: [], drawn: [], paused: false }))
      await tick()
      expect(sent).toHaveLength(2)

      // A host whose build is still the installed one exits when the browser closes its end.
      const other = new PassThrough()
      const ends: number[] = []
      const reasons: string[] = []
      serveExtension({
        input: other,
        dir,
        send: () => undefined,
        close: (reason) => reasons.push(reason),
        exit: (code) => ends.push(code),
      })
      other.write(encodeFrame(hello))
      await tick()
      expect(ends).toEqual([])
      other.end()
      await tick()
      expect(reasons).toEqual(['browser closed'])
      expect(ends).toEqual([0])
    } finally {
      vi.useRealTimers()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('sends its token only to the core that proves the key in core.json', async () => {
    const key = 'k'.repeat(43)
    const answer = (proof: unknown) => () => Promise.resolve(Response.json({ ok: true, proof }))
    // The real core answers the challenge it was sent; a stranger on the port can't.
    const honest = (url: string) => {
      const challenge = new URL(url).searchParams.get('challenge') ?? ''
      return Promise.resolve(Response.json({ ok: true, proof: healthProof(key, challenge) }))
    }
    expect(await provesCore(45678, key, honest)).toBe(true)
    expect(await provesCore(45678, key, answer(undefined))).toBe(false)
    expect(await provesCore(45678, key, answer('00'.repeat(32)))).toBe(false)
    expect(await provesCore(45678, key, () => Promise.reject(new Error('refused')))).toBe(false)
  })
})

describe('the extension id', () => {
  it('is the one its fixed key gives, so the host is bound to this extension alone', async () => {
    const der = Buffer.from(
      (await readFile(new URL('../../extension/identity.txt', import.meta.url), 'utf8')).trim(),
      'base64',
    )
    const hex = createHash('sha256').update(der).digest('hex').slice(0, 32)
    const id = hex.replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)))
    expect(id).toBe(EXTENSION_ID)
  })
})

describe('cli browser link and unlink', () => {
  let home: string
  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  it('writes only the current user’s keys, and leaves nothing behind once unlinked', async () => {
    home = await mkdtemp(join(tmpdir(), 'silas-link-'))
    const staged = join(home, 'staged')
    await mkdir(staged)
    await writeFile(join(staged, 'manifest.json'), JSON.stringify({ version: '0.1.0' }))
    const registry = new Map<string, string>()
    const keys = new Map<string, string>()
    let made: { id: string; name: string; scopes: readonly string[] }[] = []
    let seen: ExtensionSeen | null = null
    const tokens: LinkTokens = {
      create: (name, scopes) => {
        const row = { id: `tok_${String(made.length)}`, name, scopes }
        made.push(row)
        return Promise.resolve({ id: row.id, token: `example-${row.id}` })
      },
      list: () => made,
      revoke: (id) => {
        made = made.filter((t) => t.id !== id)
        return Promise.resolve(true)
      },
    }
    const ops = browserLink({
      home,
      tokens,
      registry: {
        get: (k) => Promise.resolve(registry.get(k) ?? null),
        set: (k, v) => {
          registry.set(k, v)
          return Promise.resolve()
        },
        remove: (k) => {
          registry.delete(k)
          return Promise.resolve()
        },
      },
      keys: {
        get: (a) => Promise.resolve(keys.get(a) ?? null),
        set: (a, v) => {
          keys.set(a, v)
          return Promise.resolve()
        },
        delete: (a) => {
          keys.delete(a)
          return Promise.resolve()
        },
      },
      keyProvider: 'keyring',
      stagedExtension: staged,
      node: 'C:\\Example\\node.exe',
      hostScript: 'C:\\Example\\core\\browser-host.mjs',
      platform: 'win32',
      seen: {
        read: () => Promise.resolve(seen),
        clear: () => {
          seen = null
          return Promise.resolve()
        },
      },
    })
    expect((await ops.status()).linked).toBe(false)
    expect(registry.size).toBe(0)

    const linked = await ops.link()
    expect(linked).toMatchObject({ linked: true, registered: { chrome: true, edge: true } })
    expect([...registry.keys()].sort()).toEqual([REGISTRY_KEYS.chrome, REGISTRY_KEYS.edge].sort())
    expect([...registry.keys()].every((k) => k.startsWith('HKCU\\'))).toBe(true)
    const manifest = JSON.parse(await readFile(hostManifestPath(home), 'utf8')) as {
      allowed_origins: string[]
    }
    expect(manifest.allowed_origins).toEqual([`chrome-extension://${EXTENSION_ID}/`])
    expect(made.map((t) => t.scopes)).toEqual([[BROWSER]])
    expect(keys.size).toBe(1)
    // What the extension said of itself names its drawn sites (ADR-0052).
    seen = { at: '', version: '0.1.0', protocol: 2, allowed: [HOST], drawn: [HOST], paused: false }
    expect(formatLinkStatus(await ops.status())).toContain(`Reads drawn pages on ${HOST}.`)

    await ops.unlink()
    expect(registry.size).toBe(0)
    expect(keys.size).toBe(0)
    expect(made).toEqual([])
    expect(seen).toBeNull()
    await expect(stat(join(home, 'browser'))).rejects.toThrow()
  })
})

/** The link's tokens, in memory. */
function memoryTokens() {
  let made: { id: string; name: string; scopes: readonly string[] }[] = []
  const tokens: LinkTokens = {
    create: (name, scopes) => {
      const row = { id: `tok_${String(made.length)}`, name, scopes }
      made.push(row)
      return Promise.resolve({ id: row.id, token: `example-${row.id}` })
    },
    list: () => made,
    revoke: (id) => {
      made = made.filter((t) => t.id !== id)
      return Promise.resolve(true)
    },
  }
  return tokens
}

const portalWith = (id: string, browserHosts?: string[]) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: id,
      version: '0.1.0',
      description: `The ${id} portal for the tests.`,
      apiVersion: SDK_API_VERSION,
      ...(browserHosts === undefined ? {} : { browserHosts }),
    }),
  })

describe('a portal’s Set-up through /v1/browser-link (ADR-0053)', () => {
  let home: string
  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  it('links, opens the guide through the launcher, and the extension opens its page once it connects', async () => {
    home = await mkdtemp(join(tmpdir(), 'silas-setup-'))
    const staged = join(home, 'staged')
    await mkdir(staged)
    await writeFile(join(staged, 'manifest.json'), JSON.stringify({ version: '0.3.0' }))
    const tokens = memoryTokens()
    const service = new BrowserService({
      log: pino({ level: 'silent' }),
      linked: () => tokens.list().length > 0,
    })
    const link = browserLink({
      home,
      tokens,
      registry: memoryRegistry(),
      keys: memoryKeys(),
      keyProvider: 'keyring',
      stagedExtension: staged,
      node: 'C:\\Example\\node.exe',
      hostScript: 'C:\\Example\\core\\browser-host.mjs',
      platform: 'win32',
    })
    const opened: string[] = []
    let links = 0
    const counted = {
      ...link,
      link: () => {
        links += 1
        return link.link()
      },
    }
    const t = await testApp({
      plugins: [portalWith('shop', [HOST]), portalWith('plain')],
      browser: {
        service,
        source: service,
        link: counted,
        launcher: fakeLauncher((b) => opened.push(b)),
      },
    })
    // The shop portal's own window: its Set-up.
    const shop = (await t.tokens.create('window:shop', ['plugin:shop'])).token
    const plain = (await t.tokens.create('window:plain', ['plugin:plain'])).token
    const call = (method: string, path: string, body?: unknown, token = shop) =>
      t.call(method, `/v1/browser-link${path}`, { token, ...(body === undefined ? {} : { body }) })

    // A portal that reads no site has no say here, and only an admin unlinks.
    expect((await call('GET', '', undefined, plain)).status).toBe(403)
    expect((await call('DELETE', '')).status).toBe(403)
    const first = (await (await call('GET', '')).json()) as Record<string, unknown>
    expect(first).toMatchObject({
      linked: false,
      browsers: { chrome: true, edge: true, default: 'chrome' },
    })
    expect((await call('POST', '/guide', {})).status).toBe(409)

    // Connect: link, open the guide in the browser the owner picked, ask for the store's page.
    // Two presses at once link once: a second link would revoke the first one's token.
    const [pressed, again] = await Promise.all([call('POST', ''), call('POST', '')])
    expect(await pressed.json()).toMatchObject({ linked: true })
    expect(await again.json()).toMatchObject({ linked: true })
    expect(links).toBe(1)
    const guide = await readFile(guidePath(home), 'utf8')
    expect(guide).toContain(`<code id="folder">${join(home, 'browser', 'extension')}</code>`)
    expect(guide).not.toContain('example-tok_')
    expect(guide).not.toMatch(/https?:\/\//)
    expect(await (await call('POST', '/guide', { browser: 'edge' })).json()).toEqual({
      opened: 'edge',
    })
    expect(opened).toEqual(['edge'])
    expect((await call('POST', '/guide', { browser: 'chrome://extensions' })).status).toBe(400)
    expect((await call('POST', '/extension', { host: 'other.example.net' })).status).toBe(400)
    expect(await (await call('POST', '/extension', { host: HOST })).json()).toEqual({
      open: 'waiting',
    })
    expect(await (await call('GET', '')).json()).toMatchObject({ live: { opening: HOST } })

    // The owner loads the extension: its hello brings the waiting open, once.
    const sent: ToExtension[] = []
    service.attach({ send: (m) => sent.push(m), close: () => undefined }).receive(
      JSON.stringify({
        type: 'hello',
        version: '0.3.0',
        protocol: OPEN_PROTOCOL,
        allowed: [],
        paused: false,
      }),
    )
    expect(sent).toEqual([
      { type: 'link', holder: true },
      { type: 'open', host: HOST },
    ])
    expect(await (await call('GET', '')).json()).toMatchObject({ live: { opening: null } })
    // Connected now: an open goes at once.
    expect(await (await call('POST', '/extension', { host: HOST })).json()).toEqual({
      open: 'sent',
    })
    expect(sent).toHaveLength(3)
  })

  it('drops a waiting open the hello already allows, and holds one for an extension too old', () => {
    const service = new BrowserService({
      log: pino({ level: 'silent' }),
      linked: () => true,
      stagedVersion: '0.3.0',
    })
    const sent: ToExtension[] = []
    // Each extension goes away before the next connects, as a reload closes the old one first.
    let last: ReturnType<BrowserService['attach']> | null = null
    const hello = (version: string, protocol: number, allowed: string[]) => {
      last?.detach()
      last = service.attach({ send: (m) => sent.push(m), close: () => undefined })
      last.receive(JSON.stringify({ type: 'hello', version, protocol, allowed, paused: false }))
    }
    expect(service.open(HOST)).toBe('waiting')
    hello('0.3.0', OPEN_PROTOCOL, [HOST])
    expect(sent.filter((m) => m.type !== 'link')).toEqual([])
    expect(service.view().opening).toBeNull()
    // An extension from before ADR-0053: told to reload; the open goes after its next hello.
    hello('0.2.0', DRAWN_PROTOCOL, [])
    expect(service.open(HOST)).toBe('too-old')
    expect(sent.filter((m) => m.type === 'open')).toEqual([])
    hello('0.3.0', OPEN_PROTOCOL, [])
    expect(sent.filter((m) => m.type === 'open')).toEqual([{ type: 'open', host: HOST }])
  })
})

describe('a fill with nobody at the PC (ADR-0079, #1334)', () => {
  const OWNERS = { hosts: [HOST], owners: true, pressed: false }

  /**
   * A linked service whose browser is closed: `launch` stands for the launcher, and a test's
   * `connect` is the extension's hello. The wake's wait ends when the test says (`waitOut`).
   */
  function closed(opts: { starts?: boolean; linked?: boolean } = {}) {
    const rows: BrowserFetchRow[] = []
    const sent: ToExtension[] = []
    const waits: number[] = []
    let waitOut: () => void = () => undefined
    let launches = 0
    let onLaunch: () => void = () => undefined
    const service = new BrowserService({
      log: pino({ level: 'silent' }),
      linked: () => opts.linked ?? true,
      record: (row) => {
        rows.push(row)
        return Promise.resolve()
      },
      launch: () => {
        launches += 1
        onLaunch()
        return Promise.resolve(opts.starts ?? true)
      },
      sleep: (ms) => {
        waits.push(ms)
        return new Promise<void>((resolve) => {
          waitOut = resolve
        })
      },
    })
    const connect = (allowed: string[] = [HOST]) => {
      const link = service.attach({ send: (m) => sent.push(m), close: () => undefined })
      link.receive(
        JSON.stringify({ type: 'hello', version: '0.5.0', protocol: 5, allowed, paused: false }),
      )
    }
    const portal = (grant = OWNERS) =>
      service.forPlugin('example', [HOST], new AbortController().signal, 'cause-1', [HOST], grant)
    return {
      service,
      rows,
      sent,
      waits,
      portal,
      connect,
      launches: () => launches,
      /** The extension says hello a moment after the launch, while the wake waits. */
      helloOnLaunch: () => {
        onLaunch = () => {
          setTimeout(() => {
            connect()
          }, 0)
        }
      },
      waitOut: () => {
        waitOut()
      },
    }
  }

  it("refuses a portal's open for an undeclared host and outside the owner's chain", async () => {
    const s = closed()
    s.connect()
    expect(await codeOf(s.portal().open('other.example.com') as Promise<never>)).toBe(
      'act-not-declared',
    )
    expect(await codeOf(s.portal({ ...OWNERS, owners: false }).open(HOST) as Promise<never>)).toBe(
      'not-owners',
    )
    expect(s.sent.filter((m) => m.type === 'open')).toEqual([])
    // A declared host in the owner's chain: the page opens at the switch, and nothing changes.
    expect(await s.portal().open(HOST)).toBe('sent')
    expect(s.sent.filter((m) => m.type === 'open')).toEqual([
      { type: 'open', host: HOST, switch: 'act' },
    ])
    expect(s.rows.map((r) => [r.kind, r.outcome])).toEqual([
      ['open', 'act-not-declared'],
      ['open', 'not-owners'],
      ['open', 'sent'],
    ])
  })

  it('keeps a queued switch open through a hello in which the site is already allowed', async () => {
    const s = closed()
    expect(await s.portal().open(HOST)).toBe('waiting')
    s.connect([HOST])
    expect(s.sent.filter((m) => m.type === 'open')).toEqual([
      { type: 'open', host: HOST, switch: 'act' },
    ])
    expect(s.service.view().opening).toBeNull()
  })

  it('wakes the browser through the launcher: true after a hello, false past the wait', async () => {
    const s = closed()
    s.helloOnLaunch()
    // Two fills at once start the browser once.
    expect(await Promise.all([s.portal().wake(), s.portal().wake()])).toEqual([true, true])
    expect(s.launches()).toBe(1)
    expect(s.waits).toEqual([BROWSER_WAKE_MS])
    // Connected now: nothing more is started.
    expect(await s.portal().wake()).toBe(true)
    expect(s.launches()).toBe(1)

    const silent = closed()
    const waking = silent.portal().wake()
    await vi.waitFor(() => {
      expect(silent.waits).toEqual([BROWSER_WAKE_MS])
    })
    silent.waitOut()
    expect(await waking).toBe(false)
    expect(silent.rows.map((r) => [r.kind, r.outcome])).toEqual([['wake', 'no-hello']])
    // Not linked, or nothing could be started: false at once.
    expect(await closed({ linked: false }).portal().wake()).toBe(false)
    expect(await closed({ starts: false }).portal().wake()).toBe(false)
    expect(
      await codeOf(
        closed()
          .portal({ ...OWNERS, owners: false })
          .wake() as Promise<never>,
      ),
    ).toBe('not-owners')
    expect(
      await codeOf(
        closed()
          .portal({ ...OWNERS, hosts: [] })
          .wake() as Promise<never>,
      ),
    ).toBe('act-not-declared')
  })
})

describe('the launcher (ADR-0053)', () => {
  const guide = 'C:\\Example\\home\\browser\\connect.html'
  const chrome = 'C:\\Example\\Chrome\\Application\\chrome.exe'
  const edge = 'C:\\Example\\Edge\\Application\\msedge.exe'

  /** A fake reg.exe, process list and Explorer: Chrome the default, Edge not running. */
  function machine(opts: {
    edgeStarts: boolean
    otherEdge?: boolean
    /** Chrome isn't running until Explorer starts it, and starts then only when this is true. */
    chromeStarts?: boolean
  }) {
    const calls: [string, string[]][] = []
    let edgeUp = false
    let chromeUp = opts.chromeStarts === undefined
    const run: ProcessRunner = (file, args) => {
      calls.push([file, [...args]])
      const key = args[1] ?? ''
      if (file === 'reg.exe') {
        if (key === `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe`) {
          return Promise.resolve(`\r\n    (Default)    REG_SZ    ${chrome}\r\n`)
        }
        if (key === `HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe`) {
          return Promise.resolve(`\r\n    (Default)    REG_SZ    "${edge}"\r\n`)
        }
        if (key.endsWith('\\https\\UserChoice')) {
          return Promise.resolve('\r\n    ProgId    REG_SZ    ChromeHTML\r\n')
        }
        return Promise.reject(new Error('The system was unable to find the specified key.'))
      }
      if (file === 'powershell.exe') {
        // Each running process's path: a test browser of the same name sits elsewhere.
        const paths = [
          ...(opts.otherEdge === true ? ['C:\\Example\\Test\\msedge.exe'] : []),
          ...(edgeUp ? [edge] : []),
          ...(chromeUp ? [chrome] : []),
        ]
        return Promise.resolve(paths.map((p) => `${p}\r\n`).join(''))
      }
      if (file === 'explorer.exe' && args[0] === edge && opts.edgeStarts) edgeUp = true
      if (file === 'explorer.exe' && args[0] === chrome && opts.chromeStarts === true) {
        chromeUp = true
      }
      // Explorer answers 1 even when it worked.
      if (file === 'explorer.exe') return Promise.reject(new Error('exit code 1'))
      return Promise.resolve('')
    }
    const launcher = windowsLauncher({
      guide,
      run,
      sleep: () => Promise.resolve(),
      platform: 'win32',
    })
    /** What it started: anything but the registry and the process list. */
    const started = () => calls.filter(([f]) => f !== 'reg.exe' && f !== 'powershell.exe')
    return { launcher, calls, started }
  }

  it('opens only the guide: through Explorer in the default browser, the other started by Explorer first', async () => {
    const m = machine({ edgeStarts: true })
    expect(await m.launcher.installed()).toEqual({ chrome: true, edge: true, default: 'chrome' })
    expect(await m.launcher.openGuide()).toBe('chrome')
    expect(m.started()).toEqual([['explorer.exe', [guide]]])

    m.calls.length = 0
    expect(await m.launcher.openGuide('edge')).toBe('edge')
    expect(m.started()).toEqual([
      ['explorer.exe', [edge]],
      [edge, [pathToFileURL(guide).href]],
    ])
    // It looked for Edge's process before running the exe, which only hands the page over.
    const exeAt = m.calls.findIndex(([f]) => f === edge)
    expect(m.calls.slice(0, exeAt).some(([f]) => f === 'powershell.exe')).toBe(true)
    // Only the guide's path or address, or a browser's exe for Explorer, is ever passed.
    for (const [, args] of m.calls.filter(([f]) => f !== 'reg.exe' && f !== 'powershell.exe')) {
      expect([guide, pathToFileURL(guide).href, edge, chrome]).toEqual(expect.arrayContaining(args))
    }
  })

  it('does not take a process that only shares the name for the browser', async () => {
    const m = machine({ edgeStarts: false, otherEdge: true })
    expect(await m.launcher.openGuide('edge')).toBeNull()
    // Explorer was asked to start the owner's Edge; core never ran its exe.
    expect(m.started()).toEqual([['explorer.exe', [edge]]])
  })

  it('opens nothing when the browser never shows its process, or off Windows', async () => {
    const m = machine({ edgeStarts: false })
    expect(await m.launcher.openGuide('edge')).toBeNull()
    expect(m.started()).toEqual([['explorer.exe', [edge]]])
    const calls: string[] = []
    const elsewhere = windowsLauncher({
      guide,
      run: (file) => {
        calls.push(file)
        return Promise.resolve('')
      },
      platform: 'linux',
    })
    expect(await elsewhere.installed()).toEqual({ chrome: false, edge: false, default: null })
    expect(await elsewhere.openGuide()).toBeNull()
    expect(await elsewhere.startBrowser()).toBeNull()
    expect(calls).toEqual([])
  })

  it('starts the closed browser through Explorer only, never as a child, and opens no page (#1334)', async () => {
    const m = machine({ edgeStarts: false, chromeStarts: true })
    expect(await m.launcher.startBrowser()).toBe('chrome')
    // Explorer starts the default browser's own exe; core runs no browser and passes no page.
    expect(m.started()).toEqual([['explorer.exe', [chrome]]])
    // Already running: nothing is started again.
    m.calls.length = 0
    expect(await m.launcher.startBrowser()).toBe('chrome')
    expect(m.started()).toEqual([])
    // One that never shows its process: nothing more is run.
    const stuck = machine({ edgeStarts: false, chromeStarts: false })
    expect(await stuck.launcher.startBrowser()).toBeNull()
    expect(stuck.started()).toEqual([['explorer.exe', [chrome]]])
  })
})

describe('the extension a browser runs (ADR-0052)', () => {
  it('says when it is older than the one this build ships, so the owner presses Reload', () => {
    const seen = { at: '', version: '0.1.0', protocol: 1, allowed: [], drawn: [], paused: false }
    expect(extensionLines({ seen, shippedVersion: '0.2.0' }).join(' ')).toMatch(
      /0.1.0, older than this build's 0.2.0: press Reload/,
    )
    expect(extensionLines({ seen, shippedVersion: '0.1.0' }).join(' ')).not.toMatch(/Reload/)
  })

  it('says when the owner paused it, and where Resume is (#1031)', () => {
    const seen = { at: '', version: '0.3.1', protocol: 3, allowed: [], drawn: [], paused: true }
    expect(extensionLines({ seen, shippedVersion: '0.3.1' })[0]).toBe(
      'Reading is paused in the extension: press Resume reading there.',
    )
    expect(extensionLines({ seen: { ...seen, paused: false }, shippedVersion: '0.3.1' })).toEqual([
      'Reads drawn pages on no site (off until the owner turns it on in the extension).',
    ])
  })

  it('names the sites the owner let Silas click and type on (ADR-0054)', () => {
    const seen = {
      at: '',
      version: '0.4.0',
      protocol: 4,
      allowed: ['shop.example.com'],
      drawn: ['shop.example.com'],
      acting: ['shop.example.com'],
      paused: false,
    }
    expect(extensionLines({ seen, shippedVersion: '0.4.0' })).toContain(
      "Clicks and types on shop.example.com (only the owner's Buy now places an order).",
    )
  })
})
