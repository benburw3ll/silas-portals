// Core serves the built UI (#204): what the shell's windows load, through the shell's protocol.
import { createHash, createHmac } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hostOriginGuard } from '../src/http/middleware/host-origin.ts'
import {
  cspFor,
  NONCE_HEADER,
  PROOF_HEADER,
  screensCsp,
  serveUi,
  uiFile,
  uiProof,
} from '../src/http/ui.ts'

const PORT = 45679
const KEY = 'k'.repeat(43)
let dir: string
let app: Hono

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'silas-ui-'))
  await mkdir(join(dir, 'assets'))
  await writeFile(join(dir, 'hub.html'), '<!doctype html><title>hub</title>')
  await writeFile(join(dir, 'pair.html'), '<!doctype html><title>pair</title>')
  await writeFile(join(dir, 'assets', 'hub-abc123.js'), 'console.log(1)')
  await writeFile(join(dir, 'assets', 'notes.secret'), 'no')
  await writeFile(join(dir, '..', 'silas-ui-outside.html'), 'outside')
  app = new Hono()
  app.use(hostOriginGuard({ port: () => PORT, allowedOrigins: [] }))
  app.get('/v1/health', (c) => c.json({ ok: true }))
  serveUi(app, { dir, port: () => PORT, key: KEY })
  app.notFound((c) => c.json({ error: 'not_found' }, 404))
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
  await rm(join(dir, '..', 'silas-ui-outside.html'), { force: true })
})

const get = (path: string, headers: Record<string, string> = {}) =>
  app.request(`http://127.0.0.1:${String(PORT)}${path}`, { headers })

describe('core serves the UI', () => {
  it('sends a page with its type, no caching and a strict policy', async () => {
    const res = await get('/hub.html')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toBe(cspFor(PORT))
    expect(cspFor(PORT)).toContain(`connect-src 'self' http://127.0.0.1:${String(PORT)} ws://`)
    // Object URLs the page made itself draw a still and play a clip (#464); nothing else widens.
    expect(cspFor(PORT)).toContain("img-src 'self' data: blob:;")
    expect(cspFor(PORT)).toContain("media-src 'self' blob:;")
    expect(cspFor(PORT)).toContain("script-src 'self';")
    expect(await res.text()).toContain('<title>hub</title>')
  })

  it('lets a page signed for the shell reach its IPC, and nothing else more (#1288)', async () => {
    const shell = await get('/hub.html', { [NONCE_HEADER]: 'n'.repeat(32) })
    const policy = shell.headers.get('content-security-policy') ?? ''
    const browser = cspFor(PORT)
    const connect = (p: string) => p.split('; ').find((d) => d.startsWith('connect-src')) ?? ''
    // Tauri's IPC on Windows is a fetch to http://ipc.localhost/<cmd>, refused by connect-src.
    expect(connect(policy)).toBe(
      `connect-src 'self' http://127.0.0.1:${String(PORT)} ws://127.0.0.1:${String(PORT)} http://ipc.localhost`,
    )
    // Every other directive is the browser's, word for word; no wildcard and no unsafe-*.
    expect(policy.split('; ').filter((d) => !d.startsWith('connect-src'))).toEqual(
      browser.split('; ').filter((d) => !d.startsWith('connect-src')),
    )
    expect(policy).not.toMatch(/\*|unsafe-|\bipc:/)
    // A page without the shell's nonce is for a browser, where no shell answers.
    expect((await get('/hub.html')).headers.get('content-security-policy')).toBe(browser)
    expect(browser).not.toContain('ipc.localhost')
  })

  it('allows a page’s own style blocks by their hashes, and nothing else inline', () => {
    const css = 'body{margin:0}'
    const hash = createHash('sha256').update(css).digest('base64')
    const csp = cspFor(PORT, `<head><style>${css}</style></head>`)
    expect(csp).toContain(`style-src 'self' 'sha256-${hash}'`)
    expect(csp).not.toContain('unsafe-inline')
    expect(cspFor(PORT)).toContain("style-src 'self';")
    // A dist with Windows line endings: the browser hashes the parsed text, with LF.
    const lf = 'body {\n  margin: 0;\n}\n'
    const lfHash = createHash('sha256').update(lf).digest('base64')
    expect(cspFor(PORT, `<style>${lf.replaceAll('\n', '\r\n')}</style>`)).toContain(
      `'sha256-${lfHash}'`,
    )
  })

  it('caches hashed assets for good', async () => {
    const res = await get('/assets/hub-abc123.js')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(res.headers.has('content-security-policy')).toBe(false)
  })

  it.each([
    '/../silas-ui-outside.html',
    '/%2e%2e/silas-ui-outside.html',
    '/assets/%2e%2e/%2e%2e/silas-ui-outside.html',
    '/assets%2f..%2f..%2fsilas-ui-outside.html',
    '/..%5csilas-ui-outside.html',
    '/assets/notes.secret',
    '/assets/',
    '/',
    '/nope.html',
    '/C:%5cWindows%5cwin.ini',
    '/%E0%A4%A.html',
  ])('refuses %s', async (path) => {
    const res = await get(path)
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain('outside')
  })

  it('names no file outside the folder, however the path is spelled', () => {
    expect(uiFile(dir, '/hub.html')).toBe(join(dir, 'hub.html'))
    for (const p of ['/../x.html', '/a/../../x.html', '/.git/config.json', '//x.html', 'x.html']) {
      expect(uiFile(dir, p)).toBeNull()
    }
  })

  it('leaves /v1 to the API and keeps the Host guard', async () => {
    expect((await get('/v1/nope')).status).toBe(404)
    expect(await (await get('/v1/nope')).json()).toEqual({ error: 'not_found' })
    const res = await app.request('http://evil.test/hub.html')
    expect(res.status).toBe(403)
  })

  it('signs each answer for the shell with its nonce, and only when asked', async () => {
    const nonce = 'n'.repeat(32)
    const res = await get('/hub.html', { [NONCE_HEADER]: nonce })
    const body = new Uint8Array(await res.arrayBuffer())
    const head = [
      'silas-ui/1',
      nonce,
      '/hub.html',
      '200',
      'text/html; charset=utf-8',
      'no-cache',
      cspFor(PORT, '', true),
      '',
    ].join('\n')
    const expected = createHmac('sha256', KEY).update(head).update(body).digest('hex')
    expect(res.headers.get(PROOF_HEADER)).toBe(expected)
    // A missing file is signed too, so the shell can tell core's 404 from someone else's.
    expect((await get('/nope.js', { [NONCE_HEADER]: nonce })).headers.has(PROOF_HEADER)).toBe(true)
    expect((await get('/hub.html')).headers.has(PROOF_HEADER)).toBe(false)
    expect((await get('/hub.html', { [NONCE_HEADER]: 'short' })).headers.has(PROOF_HEADER)).toBe(
      false,
    )
  })

  it('signs as the shell checks: the vector apps/desktop/src-tauri/src/core_api.rs pins too', () => {
    const proof = uiProof('wb_secret', {
      nonce: 'n'.repeat(32),
      path: '/hub.html',
      status: 200,
      contentType: 'text/html; charset=utf-8',
      cacheControl: 'no-cache',
      csp: "default-src 'self'",
      body: new TextEncoder().encode('<p>hi</p>'),
    })
    expect(proof).toBe('0915c2d0fa654a5f7ce3feedba2f3bdd9cc0458f3563be855f109a3d868dacf7')
  })
})

describe('core serves the UI to a paired browser (#99)', () => {
  const host = 'hub.example.test'
  const screens = new Hono()
  screens.get('/v1/health', (c) => c.json({ ok: true }))
  const at = (path: string, headers: Record<string, string> = {}) =>
    screens.request(`https://${host}${path}`, { headers })
  beforeAll(() => {
    serveUi(screens, { dir, port: () => PORT, key: KEY, screensHost: host })
    screens.notFound((c) => c.json({ error: 'not_found' }, 404))
  })

  it('opens the hub page at /, the pair page at /pair, under a policy for its own name only', async () => {
    const root = await at('/')
    expect(root.status).toBe(302)
    expect(root.headers.get('location')).toBe('/hub.html')
    const pair = await at('/pair', { [NONCE_HEADER]: 'n'.repeat(32) })
    expect(pair.status).toBe(200)
    expect(await pair.text()).toContain('<title>pair</title>')
    const policy = pair.headers.get('content-security-policy') ?? ''
    expect(policy).toBe(screensCsp(host))
    expect(policy).toContain(`connect-src 'self' wss://${host};`)
    expect(policy).not.toContain('127.0.0.1')
    expect(policy).not.toContain('ipc.localhost')
    expect(pair.headers.get('referrer-policy')).toBe('no-referrer')
    // Never signed for the shell, whatever the request asks.
    expect(pair.headers.has(PROOF_HEADER)).toBe(false)
    expect((await at('/hub.html')).status).toBe(200)
    expect(screensCsp('127.0.0.1:47100')).toContain("connect-src 'self' ws://127.0.0.1:47100;")
  })
})
