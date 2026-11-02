import { describe, expect, it } from 'vitest'
import { APP_ORIGINS } from '../src/config.ts'
import { createApp } from '../src/http/app.ts'
import { API_VERSION, APP_VERSION } from '../src/version.ts'
import { silentLogger } from './helpers.ts'

const PORT = 45678
const app = createApp({
  log: silentLogger(),
  allowedOrigins: [...APP_ORIGINS, 'http://localhost:5173'],
  port: () => PORT,
  startedAt: Date.now(),
})
const get = (host: string, path: string, headers: Record<string, string> = {}) =>
  app.request(`http://${host}${path}`, { headers })

describe('GET /v1/health', () => {
  it('reports version and API version', async () => {
    const res = await get(`127.0.0.1:${String(PORT)}`, '/v1/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      version: APP_VERSION,
      apiVersion: API_VERSION,
    })
  })

  it('also answers on localhost', async () => {
    expect((await get(`localhost:${String(PORT)}`, '/v1/health')).status).toBe(200)
  })
})

describe('host and origin guard', () => {
  it.each(['evil.test', `evil.test:${String(PORT)}`, '127.0.0.1:1', `127.0.0.2:${String(PORT)}`])(
    'rejects Host %s',
    async (host) => {
      const res = await get(host, '/v1/health')
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden_host' })
    },
  )

  it.each(['https://evil.test', 'http://localhost:9999', 'null'])(
    'rejects Origin %s',
    async (origin) => {
      const res = await get(`127.0.0.1:${String(PORT)}`, '/v1/health', { origin })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden_origin' })
    },
  )

  it.each(['http://tauri.localhost', 'http://localhost:5173'])(
    'allows Origin %s',
    async (origin) => {
      expect((await get(`127.0.0.1:${String(PORT)}`, '/v1/health', { origin })).status).toBe(200)
    },
  )

  it('guards unknown routes too, then answers 404 as JSON', async () => {
    expect((await get('evil.test', '/nope')).status).toBe(403)
    const res = await get(`127.0.0.1:${String(PORT)}`, '/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })
})
