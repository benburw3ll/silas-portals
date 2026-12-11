import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { pluginScope } from '../src/auth/scopes.ts'
import { MAX_ACTION_BODY_BYTES, MAX_BODY_BYTES } from '../src/http/app.ts'
import { actionBodyLimit } from '../src/http/body-limit.ts'
import { API_VERSION, APP_VERSION } from '../src/version.ts'
import { examplePlugin, randomToken, TEST_PORT, testApp, type TestApp } from './helpers.ts'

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

  // This test once expected the action's own 400 here, when every action took 512 MB: an action
  // whose input is a few fields now has the small limit too.
  it('refuses a body over the small limit to an action that carries no file', async () => {
    const echo = await t.call('POST', '/v1/actions/example.echo', {
      token: t.admin,
      body: { text: over },
    })
    expect(echo.status).toBe(413)
    expect(await echo.json()).toMatchObject({ error: 'too_large' })
  })

  it('lets an action that carries a file take a larger body, and only for a token that may call it', async () => {
    const files = definePlugin({
      manifest: defineManifest({
        id: 'files',
        name: 'files',
        version: '0.1.0',
        description: 'test',
        apiVersion: SDK_API_VERSION,
        master: defineMaster({}),
      }),
      actions: [
        implement(
          defineAction({
            name: 'files.keep',
            description: 'test',
            input: z.object({ data: z.base64() }),
            output: z.object({ length: z.int() }),
            tool: false,
          }),
          ({ data }) => ({ length: data.length }),
        ),
      ],
    })
    const f = await testApp({ plugins: [examplePlugin, files] })
    const big = 'A'.repeat(2 * MAX_BODY_BYTES)
    const kept = await f.call('POST', '/v1/actions/files.keep', {
      token: f.admin,
      body: { data: big },
    })
    expect(kept.status).toBe(200)
    expect(await kept.json()).toEqual({ output: { length: big.length } })
    const declared = await f.call('POST', '/v1/actions/files.keep', {
      token: f.admin,
      body: { data: 'AAAA' },
      headers: { 'content-length': String(MAX_ACTION_BODY_BYTES + 1) },
    })
    expect(declared.status).toBe(413)

    // Another portal's token gets the small limit, as for an action that doesn't exist.
    const other = randomToken()
    f.tokens.addEphemeral(other, 'example widget', [pluginScope('example')])
    const refused = await f.call('POST', '/v1/actions/files.keep', {
      token: other,
      body: { data: big },
    })
    expect(refused.status).toBe(413)
    const small = await f.call('POST', '/v1/actions/files.keep', {
      token: other,
      body: { data: 'AAAA' },
    })
    expect(small.status).toBe(403)
  })
})

describe("an action's body limit", () => {
  const limitOf = (input: z.ZodType) =>
    actionBodyLimit(defineAction({ name: 'x.y', description: 'test', input, output: z.object({}) }))

  it('is what the input schema allows, within the small and the largest limit', () => {
    expect(limitOf(z.object({ text: z.string().max(200) }))).toBe(MAX_BODY_BYTES)
    // No bound and no file: the small limit.
    expect(limitOf(z.object({ text: z.string() }))).toBe(MAX_BODY_BYTES)
    // A file with no length set: the largest.
    expect(limitOf(z.object({ data: z.base64() }))).toBe(MAX_ACTION_BODY_BYTES)
    // A file with one: its length and a little room.
    const four = 4 * MAX_BODY_BYTES
    const file = limitOf(z.object({ data: z.base64().max(four), note: z.string().max(100) }))
    expect(file).toBeGreaterThan(four)
    expect(file).toBeLessThan(four + 0.1 * MAX_BODY_BYTES)
    // A long list of short fields, as an import sends: every character counted at its longest.
    const people = z.array(z.object({ name: z.string().max(80) })).max(5000)
    expect(limitOf(z.object({ people }))).toBeGreaterThan(5000 * 80 * 6)
    expect(limitOf(z.object({ people: z.array(z.string().max(1)) }))).toBe(MAX_BODY_BYTES)
  })

  it("bounds an id or a day by its format, so a file beside it keeps the file's limit", () => {
    // As `photos.send` takes: an id and a copy of at most 10 MiB, never the largest limit.
    const ten = 10 * MAX_BODY_BYTES
    const copy = z.base64().max(ten).optional()
    for (const id of [z.uuid(), z.guid(), z.iso.date(), z.ulid(), z.nanoid(), z.ipv4()]) {
      const limit = limitOf(z.object({ id, copy }))
      expect(limit).toBeGreaterThan(ten)
      expect(limit).toBeLessThan(ten + 0.1 * MAX_BODY_BYTES)
    }
  })
})
