// The browser link (ADR-0051, #1015) with a fake extension and a fake clock: what an ask must be
// to leave, the pace, what the log and the audit keep, who the `browser` token reaches, and that
// linking then unlinking leaves nothing behind. Synthetic hosts and pages only.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserError, type BrowserPage } from '@silas/sdk'
import { pino } from 'pino'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { BROWSER, HUB_ONLY_SCOPES } from '../src/auth/scopes.ts'
import {
  browserLink,
  EXTENSION_ID,
  hostManifestPath,
  REGISTRY_KEYS,
  type LinkTokens,
} from '../src/ops/browser-link.ts'
import {
  BrowserService,
  PACE,
  PIECE_CHARS,
  type BrowserFetchRow,
  type ToExtension,
} from '../src/plugins/browser.ts'
import { piecesOf, provesCore } from '../src/tools/browser-host.ts'
import { healthProof } from '../src/core-file.ts'
import { testApp, type TestApp } from './helpers.ts'

const HOST = 'shop.example.com'
const PAGE = '<html><body><p>Zorbulon order list</p></body></html>'
const URL_ASKED = `https://${HOST}/orders/list?filter=zorbulon-words`

/** A fake extension that answers each ask with `answer(url)`. */
function setUp(opts: { linked?: boolean; allowed?: string[]; paused?: boolean } = {}) {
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
  let answer: (url: string) => { status: number; url: string; html: string } = (url) => ({
    status: 200,
    url,
    html: PAGE,
  })
  const handle = { current: null as ReturnType<BrowserService['attach']> | null }
  const connect = () => {
    handle.current = service.attach({
      send: (m: ToExtension) => {
        if (m.type !== 'ask') return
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
        allowed: opts.allowed ?? [HOST],
        paused: opts.paused ?? false,
      }),
    )
  }
  const browser = service.forPlugin('example', [HOST], new AbortController().signal, 'cause-1')
  return {
    service,
    browser,
    connect,
    asks,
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
    const hello = (version: string) => {
      service
        .attach({ send: (m) => sent.push(m), close: () => undefined })
        .receive(JSON.stringify({ type: 'hello', version, allowed: [], paused: false }))
    }
    hello('0.2.0')
    expect(sent).toEqual([])
    hello('0.1.9')
    expect(sent).toEqual([{ type: 'reload' }])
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

    await ops.unlink()
    expect(registry.size).toBe(0)
    expect(keys.size).toBe(0)
    expect(made).toEqual([])
    await expect(stat(join(home, 'browser'))).rejects.toThrow()
  })
})
