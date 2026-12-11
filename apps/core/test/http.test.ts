import { beforeAll, describe, expect, it } from 'vitest'
import { MAX_ACTION_BODY_BYTES, MAX_BODY_BYTES } from '../src/http/app.ts'
import { API_VERSION, APP_VERSION } from '../src/version.ts'
import { TEST_PORT, testApp, type TestApp } from './helpers.ts'

let t: TestApp
beforeAll(async () => {
  t = await testApp({ extraOrigins: ['http://localhost:5173'] })
})
const port = String(TEST_PORT)

describe('GET /v1/health', () => {
  it('reports version, API version and build without a token', async () => {
    const res = await t.call('GET', '/v1/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      version: APP_VERSION,
      apiVersion: API_VERSION,
      // A run from source has no stamp.
      build: { id: 'dev', commit: null },
      // Only the poller's state, for `cli install`: Telegram is off in this home.
      telegram: 'off',
    })
  })

  it('also answers on localhost', async () => {
    expect((await t.call('GET', '/v1/health', { host: `localhost:${port}` })).status).toBe(200)
  })
})

describe('host and origin guard', () => {
  it.each(['evil.test', `evil.test:${port}`, '127.0.0.1:1', `127.0.0.2:${port}`])(
    'rejects Host %s',
    async (host) => {
      const res = await t.call('GET', '/v1/health', { host })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden_host' })
    },
  )

  it.each(['https://evil.test', 'http://localhost:9999', 'null'])(
    'rejects Origin %s',
    async (origin) => {
      const res = await t.call('GET', '/v1/health', { headers: { origin } })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden_origin' })
    },
  )

  it.each(['http://tauri.localhost', 'http://localhost:5173'])(
    'allows Origin %s',
    async (origin) => {
      expect((await t.call('GET', '/v1/health', { headers: { origin } })).status).toBe(200)
    },
  )

  it('answers CORS preflights from our own origins, before auth', async () => {
    const origin = 'http://tauri.localhost'
    const res = await t.call('OPTIONS', '/v1/actions/example.echo', {
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type',
      },
    })
    expect(res.status).toBe(204)
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, POST, PATCH, DELETE',
      vary: 'Origin',
    })

    const evil = await t.call('OPTIONS', '/v1/actions/example.echo', {
      headers: { origin: 'https://evil.test', 'access-control-request-method': 'POST' },
    })
    expect(evil.status).toBe(403)
    expect(evil.headers.has('access-control-allow-origin')).toBe(false)
  })

  it('lets our own origins read the answers, errors included', async () => {
    const origin = 'http://localhost:5173'
    const ok = await t.call('GET', '/v1/auth/whoami', { headers: { origin }, token: t.admin })
    expect(ok.headers.get('access-control-allow-origin')).toBe(origin)
    const denied = await t.call('GET', '/v1/auth/whoami', { headers: { origin } })
    expect(denied.status).toBe(401)
    expect(denied.headers.get('access-control-allow-origin')).toBe(origin)
    // Without an Origin (the CLI, the shell) there's nothing to allow.
    const cli = await t.call('GET', '/v1/health')
    expect(cli.headers.has('access-control-allow-origin')).toBe(false)
  })

  it('guards before anything else, and hides unknown routes behind auth', async () => {
    expect((await t.call('GET', '/nope', { host: 'evil.test' })).status).toBe(403)
    expect((await t.call('GET', '/v1/nope')).status).toBe(401)
    const res = await t.call('GET', '/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })
})

describe('request bodies', () => {
  const over = 'x'.repeat(MAX_BODY_BYTES + 1)

  it('refuses a body over the limit before the route reads it', async () => {
    // Streamed: refused once it passes the limit.
    const streamed = await t.call('PATCH', '/v1/profile', {
      token: t.admin,
      body: { aboutMe: over },
    })
    expect(streamed.status).toBe(413)
    expect(await streamed.json()).toMatchObject({ error: 'too_large' })
    // Declared: refused from its Content-Length, before any of it is read.
    const declared = await t.call('PATCH', '/v1/profile', {
      token: t.admin,
      body: {},
      headers: { 'content-length': String(MAX_BODY_BYTES + 1) },
    })
    expect(declared.status).toBe(413)
  })

  it("lets an action's body carry a portal's files, up to its own larger limit", async () => {
    // The same body reaches the action, whose contract refuses the long text itself.
    const echo = await t.call('POST', '/v1/actions/example.echo', {
      token: t.admin,
      body: { text: over },
    })
    expect(echo.status).toBe(400)
    expect(await echo.json()).not.toMatchObject({ error: 'too_large' })
    const declared = await t.call('POST', '/v1/actions/example.echo', {
      token: t.admin,
      body: { text: 'hi' },
      headers: { 'content-length': String(MAX_ACTION_BODY_BYTES + 1) },
    })
    expect(declared.status).toBe(413)
  })
})
