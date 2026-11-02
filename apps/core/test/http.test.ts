import { beforeAll, describe, expect, it } from 'vitest'
import { API_VERSION, APP_VERSION } from '../src/version.ts'
import { TEST_PORT, testApp, type TestApp } from './helpers.ts'

let t: TestApp
beforeAll(async () => {
  t = await testApp({ extraOrigins: ['http://localhost:5173'] })
})
const port = String(TEST_PORT)

describe('GET /v1/health', () => {
  it('reports version and API version without a token', async () => {
    const res = await t.call('GET', '/v1/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      version: APP_VERSION,
      apiVersion: API_VERSION,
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

  it('guards before anything else, and hides unknown routes behind auth', async () => {
    expect((await t.call('GET', '/nope', { host: 'evil.test' })).status).toBe(403)
    expect((await t.call('GET', '/v1/nope')).status).toBe(401)
    const res = await t.call('GET', '/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })
})
