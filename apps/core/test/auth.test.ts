import { beforeEach, describe, expect, it } from 'vitest'
import { hasScope, RETIRED_SCOPES } from '../src/auth/scopes.ts'
import { TokenRegistry, TOKEN_PREFIX } from '../src/auth/tokens.ts'
import { listenedTopics, topicScope } from '../src/http/routes/events.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { randomToken, testApp, type TestApp } from './helpers.ts'

let t: TestApp
beforeEach(async () => {
  t = await testApp()
})

describe('hasScope', () => {
  it('lets admin do anything, and matches exact scopes and prefix wildcards', () => {
    expect(hasScope(['admin'], 'plugin:usage')).toBe(true)
    expect(hasScope(['plugin:usage'], 'plugin:usage')).toBe(true)
    expect(hasScope(['plugin:*'], 'plugin:usage')).toBe(true)
    expect(hasScope(['plugin:usage'], 'plugin:hue')).toBe(false)
    expect(hasScope(['plugin:usage'], 'admin')).toBe(false)
    expect(hasScope([], 'plugin:usage')).toBe(false)
  })

  it('matches the command bar\'s "commands" exactly, never by a wildcard (#504)', () => {
    expect(hasScope(['commands'], 'commands')).toBe(true)
    expect(hasScope(['admin'], 'commands')).toBe(true)
    for (const other of ['plugin:*', 'plugin:example', 'scene', 'catalog']) {
      expect(hasScope([other], 'commands'), other).toBe(false)
    }
    for (const needed of ['admin', 'plugin:example', 'scene', 'catalog']) {
      expect(hasScope(['commands'], needed), needed).toBe(false)
    }
  })
})

describe('a commands token (#504)', () => {
  it('may subscribe to no event and call no action', async () => {
    const bar = (await t.tokens.create('bar', ['commands'])).token
    // /v1/events refuses each topic it isn't granted: none is, and it listens to nothing.
    expect(listenedTopics(['commands'], t.host.registry).size).toBe(0)
    expect(hasScope(['commands'], topicScope('example.heartbeat'))).toBe(false)
    expect(hasScope(['commands'], topicScope('*'))).toBe(false)
    const listed = await t.call('GET', '/v1/actions', { token: bar })
    expect(await listed.json()).toEqual({ actions: [] })
    for (const name of ['example.ping', 'assistant.ask', 'assistant.reset']) {
      const res = await t.call('POST', `/v1/actions/${name}`, { token: bar, body: {} })
      expect(res.status, name).toBe(403)
    }
    expect((await t.call('GET', '/v1/layout', { token: bar })).status).toBe(403)
  })
})

describe('a token of a retired scope (ADR-0091)', () => {
  it('reaches no route, the token-only ones and the events stream included', async () => {
    const all = await testApp({ automations: true, nudges: true })
    const made = await all.tokens.create('browser-link', ['browser'])
    expect(RETIRED_SCOPES).toContain('browser')
    const routes = all.app.routes.filter(
      (r) => r.method !== 'ALL' && r.path.startsWith('/v1/') && r.path !== '/v1/health',
    )
    expect(routes.length).toBeGreaterThan(50)
    for (const { method, path } of routes) {
      const res = await all.call(method, path.replace(/:(\w+)/g, 'zorbulon'), {
        token: made.token,
        ...(method === 'GET' || method === 'DELETE' ? {} : { body: {} }),
      })
      expect(res.status, `${method} ${path}`).toBe(403)
    }
    for (const path of ['/v1/events', '/v1/auth/whoami', '/v1/browser/socket']) {
      expect((await all.call('GET', path, { token: made.token })).status, path).toBe(403)
    }
    // The owner still sees it and revokes it.
    const listed = await all.call('GET', '/v1/auth/tokens', { token: all.admin })
    expect(JSON.stringify(await listed.json())).toContain(made.id)
    const gone = await all.call('DELETE', `/v1/auth/tokens/${made.id}`, { token: all.admin })
    expect(gone.status).toBe(204)
  })
})

describe('TokenRegistry', () => {
  it('stores only a hash, and finds the token again after a restart', async () => {
    const created = await t.tokens.create('cli', ['admin'])
    expect(created.token.startsWith(TOKEN_PREFIX)).toBe(true)
    const stored = JSON.stringify(t.db.sqlite.prepare('SELECT * FROM tokens').all())
    expect(stored).not.toContain(created.token)

    const reopened = await TokenRegistry.open(t.db, new Scrubber())
    expect(reopened.verify(created.token)?.name).toBe('cli')
  })

  it.each([undefined, '', 'constructor', '__proto__', 'toString', 'x'.repeat(64)])(
    'finds nothing for %j',
    (candidate) => {
      expect(t.tokens.verify(candidate)).toBeNull()
    },
  )

  it('keeps ephemeral tokens out of the database', () => {
    t.tokens.addEphemeral(randomToken(), 'shell', ['admin'])
    expect(t.db.sqlite.prepare('SELECT count(*) AS n FROM tokens').get()).toEqual({ n: 0 })
    expect(() => t.tokens.addEphemeral('short', 'x', ['admin'])).toThrow(/at least/)
  })
})

describe('/v1/auth', () => {
  it('needs a bearer token', async () => {
    expect((await t.call('GET', '/v1/auth/whoami')).status).toBe(401)
    for (const token of ['constructor', '__proto__', randomToken()]) {
      expect((await t.call('GET', '/v1/auth/whoami', { token })).status).toBe(401)
    }
    const res = await t.call('GET', '/v1/auth/whoami', {
      headers: { authorization: `Basic ${t.admin}` },
    })
    expect(res.status).toBe(401)
  })

  it('tells a token who it is', async () => {
    const res = await t.call('GET', '/v1/auth/whoami', { token: t.admin })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ name: 'shell', scopes: ['admin'], ephemeral: true })
  })

  it('lets admin create, list and revoke tokens; the token shows only once', async () => {
    const created = await t.call('POST', '/v1/auth/tokens', {
      token: t.admin,
      body: { name: 'widget:usage', scopes: ['plugin:usage'] },
    })
    expect(created.status).toBe(201)
    const { id, token } = (await created.json()) as { id: string; token: string }

    expect((await t.call('GET', '/v1/auth/whoami', { token })).status).toBe(200)
    const listed = await (await t.call('GET', '/v1/auth/tokens', { token: t.admin })).text()
    expect(listed).toContain(id)
    expect(listed).not.toContain(token)

    expect((await t.call('DELETE', `/v1/auth/tokens/${id}`, { token: t.admin })).status).toBe(204)
    expect((await t.call('GET', '/v1/auth/whoami', { token })).status).toBe(401)
    expect((await t.call('DELETE', `/v1/auth/tokens/${id}`, { token: t.admin })).status).toBe(404)
  })

  it('makes ephemeral tokens on request: in memory only, and revocable', async () => {
    const created = await t.call('POST', '/v1/auth/tokens', {
      token: t.admin,
      body: { name: 'window:usage', scopes: ['plugin:usage'], ephemeral: true },
    })
    expect(created.status).toBe(201)
    const { id, token, ephemeral } = (await created.json()) as {
      id: string
      token: string
      ephemeral: boolean
    }
    expect(ephemeral).toBe(true)
    expect(token.startsWith(TOKEN_PREFIX)).toBe(true)
    expect(t.db.sqlite.prepare('SELECT count(*) AS n FROM tokens').get()).toEqual({ n: 0 })

    const whoami = await t.call('GET', '/v1/auth/whoami', { token })
    expect(await whoami.json()).toMatchObject({ scopes: ['plugin:usage'], ephemeral: true })
    expect((await t.call('DELETE', `/v1/auth/tokens/${id}`, { token: t.admin })).status).toBe(204)
    expect((await t.call('GET', '/v1/auth/whoami', { token })).status).toBe(401)
  })

  it('refuses token management to non-admin tokens', async () => {
    const { token } = await t.tokens.create('widget:usage', ['plugin:usage'])
    for (const [method, path] of [
      ['GET', '/v1/auth/tokens'],
      ['POST', '/v1/auth/tokens'],
      ['DELETE', '/v1/auth/tokens/tok_x'],
    ] as const) {
      const body = method === 'POST' ? { name: 'x', scopes: ['admin'] } : undefined
      const res = await t.call(method, path, { token, body })
      expect(res.status).toBe(403)
    }
  })

  it('validates new tokens', async () => {
    for (const body of [
      { name: '', scopes: ['admin'] },
      { name: 'x', scopes: [] },
      { name: 'x', scopes: ['Bad Scope'] },
      { name: 'x', scopes: ['admin'], ephemeral: 'yes' },
      null,
    ]) {
      expect((await t.call('POST', '/v1/auth/tokens', { token: t.admin, body })).status).toBe(400)
    }
  })
})
