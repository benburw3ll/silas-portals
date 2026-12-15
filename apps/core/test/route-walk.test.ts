// The route walk (#312): every registered /v1 route but /v1/health refuses a request with no
// token (401) and a token whose scopes cover nothing it needs (403). A new route that forgets
// requireScope fails here, unless it is on the allow-list below with a reason.
import { beforeAll, describe, expect, it } from 'vitest'
import { testApp, type TestApp } from './helpers.ts'

/**
 * Routes meant to need only a token, with the status they give a narrow token and why: each
 * answers with only what that token may see.
 */
const TOKEN_ONLY: Readonly<Partial<Record<string, { status: number; reason: string }>>> = {
  'GET /v1/auth/whoami': { status: 200, reason: 'tells any token who it is' },
  'GET /v1/actions': { status: 200, reason: 'lists only the actions the token may call' },
  'GET /v1/plugins': { status: 200, reason: 'lists only the plugins the token has a scope for' },
  'GET /v1/profile': { status: 200, reason: 'hides the private fields from a non-admin token' },
  // Without an upgrade (no server here) it falls through to 404, after the token guard's 401.
  'GET /v1/events': { status: 404, reason: 'the WebSocket checks each topic on subscribe' },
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
  // The automations and nudge engines on, so /v1/automations and /v1/nudges (its admin-only
  // /stats too, #146) are mounted as in core.
  t = await testApp({ automations: true, nudges: true })
  const seen = new Set<string>()
  walked = []
  // Real handlers only: Hono lists middleware (the /v1 token guard, requireScope) as ALL. No
  // handler uses r.all() today; one that did would need walking here by hand.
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
    // #505: the findings routes are walked like the rest, so a narrow token gets 403 there.
    expect(walked.map((r) => r.key)).toEqual(
      expect.arrayContaining([
        'POST /v1/findings',
        'GET /v1/findings',
        'GET /v1/findings/:id/capture',
        'DELETE /v1/findings/:id',
        // #112: the consent grid is the admin's alone.
        'GET /v1/consent',
        'PATCH /v1/consent',
        // #151: Silas's memory is the admin's alone.
        'GET /v1/memory',
        'POST /v1/memory',
        'GET /v1/memory/export',
        'POST /v1/memory/forget-all',
        'PATCH /v1/memory/:id',
        'POST /v1/memory/:id/pin',
        'POST /v1/memory/:id/unpin',
        'POST /v1/memory/:id/confirm',
        'DELETE /v1/memory/:id',
      ]),
    )
    for (const key of Object.keys(TOKEN_ONLY)) {
      expect(
        walked.map((r) => r.key),
        `stale allow-list entry ${key}`,
      ).toContain(key)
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

  it("mounts the glance routes outside /v1/portals' admin gate (#388, ADR-0030)", async () => {
    const widget = (await t.tokens.create('example', ['plugin:example'])).token
    const scene = (await t.tokens.create('scene', ['scene'])).token
    for (const tok of [widget, scene]) {
      expect(await send('GET', '/v1/portals/example/glance', tok)).toBe(200)
      expect(await send('GET', '/v1/portals/example/glance/today', tok)).toBe(200)
      expect(await send('GET', '/v1/portals/status', tok)).toBe(403)
    }
  })

  it('answers 403 to a token without the scope, except the token-only routes', async () => {
    const wrong: string[] = []
    for (const { method, path, key } of walked) {
      const status = await send(method, path, narrow)
      // A token-only route that refuses after all is a stale allow-list entry.
      const expected = TOKEN_ONLY[key]?.status ?? 403
      if (status !== expected) wrong.push(`${key} -> ${String(status)}, not ${String(expected)}`)
    }
    expect(wrong, `walked:\n${walked.map((r) => r.key).join('\n')}`).toEqual([])
  })
})

describe('the scene token (#387, ADR-0030)', () => {
  it('reads GET /v1/layout/scene and is refused everywhere else under /v1/layout', async () => {
    const scene = (await t.tokens.create('scene', ['scene'])).token
    const wrong: string[] = []
    for (const { method, path, key } of walked) {
      if (!path.startsWith('/v1/layout')) continue
      const status = await send(method, path, scene)
      const expected = key === 'GET /v1/layout/scene' ? 200 : 403
      if (status !== expected) wrong.push(`${key} -> ${String(status)}, not ${String(expected)}`)
    }
    expect(wrong).toEqual([])
    expect(walked.map((r) => r.key)).toContain('PATCH /v1/layout/scene/:part')
    expect(await send('PATCH', '/v1/layout/scene/gate', t.admin)).toBe(200)
  })
})

describe('the commands token (#504)', () => {
  const BAR = [
    'GET /v1/commands',
    'POST /v1/commands/run',
    // The desktop prompt's plan (#975): the turn, the owner's Save and Cancel.
    'POST /v1/commands/plan',
    'POST /v1/commands/plan/:id/run',
    'POST /v1/commands/plan/:id/cancel',
    // Which portals a running plan turn reads, by name (#1070).
    'GET /v1/commands/plan/progress',
    // The chat that stays open (#1001): the desktop chat's own turns, and forgetting them.
    'GET /v1/commands/chat',
    'POST /v1/commands/chat/reset',
    // The weekly report in that chat (#147): whether it is unread, and marking it read.
    'GET /v1/commands/brief',
    'POST /v1/commands/brief/read',
  ]

  it('reaches the /v1/commands routes and is refused everywhere else', async () => {
    const bar = (await t.tokens.create('bar', ['commands'])).token
    const wrong: string[] = []
    for (const { method, path, key } of walked) {
      const status = await send(method, path, bar)
      // These answer (an empty body is a 400 or a 404 to the POSTs); the rest refuse it.
      const ok = BAR.includes(key) ? status !== 403 : status === (TOKEN_ONLY[key]?.status ?? 403)
      if (!ok) wrong.push(`${key} -> ${String(status)}`)
    }
    expect(wrong).toEqual([])
    expect(walked.map((r) => r.key)).toEqual(expect.arrayContaining(BAR))
  })

  it('is the only narrow scope /v1/commands lets in', async () => {
    const scene = (await t.tokens.create('scene', ['scene'])).token
    const widget = (await t.tokens.create('example', ['plugin:example'])).token
    for (const tok of [scene, widget]) {
      for (const key of BAR) {
        const [method = '', path = ''] = key.split(' ')
        expect(await send(method, path, tok), key).toBe(403)
      }
    }
  })
})
