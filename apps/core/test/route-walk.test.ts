// The route walk (#312): every registered /v1 route but /v1/health refuses a request with no
// token (401) and a token whose scopes cover nothing it needs (403). A new route that forgets
// requireScope fails here, unless it is on the allow-list below with a reason.
import { beforeAll, describe, expect, it } from 'vitest'
import { testApp, type TestApp } from './helpers.ts'

/** Routes meant to need only a token: each answers a narrow token with what that token may see. */
const TOKEN_ONLY: Readonly<Record<string, string>> = {
  'GET /v1/auth/whoami': 'tells any token who it is',
  'GET /v1/actions': 'lists only the actions the token may call',
  'GET /v1/plugins': 'lists only the plugins the token has a scope for',
  'GET /v1/profile': 'answers a non-admin token without the private fields',
  // Without an upgrade it falls through to 404, after the token guard's 401.
  'GET /v1/events': 'the WebSocket; each topic is checked against the scopes on subscribe',
}

/** 52 /v1 routes were walked on 2026-11-07; less a margin, so a broken filter can't pass. */
const FLOOR = 50

/** Invented values for the path parameters; an action or job name needs a dotted one. */
const PARAMS: Readonly<Record<string, string>> = {
  id: '1',
  widget: 'example-portal',
  name: 'example.zorbulon-glow',
}

const fill = (path: string): string =>
  path.replace(/:([A-Za-z]+)(\{[^}]*\})?/g, (_, param: string) => PARAMS[param] ?? 'zorbulon')

let t: TestApp
let walked: { method: string; path: string; key: string }[]
let narrow: string

beforeAll(async () => {
  // The automations engine on, so /v1/automations is mounted as in core.
  t = await testApp({ automations: true })
  const seen = new Set<string>()
  walked = []
  // Real handlers only: Hono lists middleware (the /v1 token guard, requireScope) as ALL.
  for (const { method, path } of t.app.routes) {
    if (method === 'ALL' || !path.startsWith('/v1/') || path === '/v1/health') continue
    const key = `${method} ${path}`
    if (seen.has(key)) continue
    seen.add(key)
    walked.push({ method, path, key })
  }
  // A valid token for a plugin that doesn't exist: its scope covers no route.
  narrow = (await t.tokens.create('zorbulon', ['plugin:zorbulon'])).token
})

const send = async (method: string, path: string, token?: string): Promise<number> => {
  const withBody = method === 'POST' || method === 'PUT' || method === 'PATCH'
  const res = await t.call(method, fill(path), {
    ...(token === undefined ? {} : { token }),
    ...(withBody ? { body: {} } : {}),
  })
  return res.status
}

describe('the /v1 route walk', () => {
  it('finds every registered route, and at least the floor', () => {
    expect(walked.length).toBeGreaterThanOrEqual(FLOOR)
    for (const key of Object.keys(TOKEN_ONLY)) {
      expect(walked.map((r) => r.key), `stale allow-list entry ${key}`).toContain(key)
    }
  })

  it('answers 401 to every route without a token', async () => {
    const wrong: string[] = []
    for (const { method, path, key } of walked) {
      const status = await send(method, path)
      if (status !== 401) wrong.push(`${key} -> ${String(status)}`)
    }
    expect(wrong, `walked:\n${walked.map((r) => r.key).join('\n')}`).toEqual([])
  })

  it('answers 403 to a token without the scope, except the token-only routes', async () => {
    const wrong: string[] = []
    for (const { method, path, key } of walked) {
      const status = await send(method, path, narrow)
      const tokenOnly = key in TOKEN_ONLY
      if (tokenOnly ? status === 403 || status === 401 : status !== 403) {
        wrong.push(`${key} -> ${String(status)}${tokenOnly ? ' (allow-listed)' : ''}`)
      }
    }
    expect(wrong, `walked:\n${walked.map((r) => r.key).join('\n')}`).toEqual([])
  })
})
