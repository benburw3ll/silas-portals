// The screens listener's guards (#75, ADR-0019), on the real app without a server: the route walk
// with a hub token, the device cookie's rules, pairing codes, child tokens, the end of a device and
// the sign-in actions a screen never reaches. Synthetic names only. screens-live.test.ts runs the
// two real listeners with sockets.
import { defineAction, defineManifest, definePlugin, implement, SDK_API_VERSION } from '@silas/sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CODE_TTL_MS, formatCode, normalizeCode } from '../src/auth/pairing.ts'
import { DEVICE_IDLE_MS, DEVICE_LIFETIME_MS } from '../src/auth/tokens.ts'
import { DEVICE_COOKIE } from '../src/http/middleware/screens.ts'
import { examplePlugin, testApp, type TestApp } from './helpers.ts'

const HOST = 'hub.example.test'
const ORIGIN = `https://${HOST}`

/** A portal with a sign-in, as Ring's and WHOOP's are marked. */
const signIn = defineAction({
  name: 'zorbulon.signIn',
  description: 'Signs in to the Zorbulon service.',
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
  mutates: true,
  automatable: false,
  hubOnly: true,
})
const glow = defineAction({
  name: 'zorbulon.glow',
  description: 'Reads the glow.',
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
})
const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Zorbulon',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [implement(signIn, () => ({ ok: true })), implement(glow, () => ({ ok: true }))],
})

let clock: Date
let t: TestApp
let screens: NonNullable<TestApp['screens']>

beforeEach(async () => {
  clock = new Date('2026-05-01T12:00:00.000Z')
  t = await testApp({
    plugins: [examplePlugin, zorbulon],
    widgets: new Set(['example']),
    now: () => clock,
    screens: { host: HOST },
  })
  if (t.screens === undefined) throw new Error('no screens app')
  screens = t.screens
})

/** A device paired over the screens listener, as a shell or a browser. */
async function pair(client: 'shell' | 'browser', name = 'Zorbulon tablet') {
  const { code } = await t.pairing.create(name)
  const res = await screens.call('POST', '/v1/pair', { body: { code, client } })
  const body = (await res.json()) as { token?: string; device: { id: string } }
  return { res, body, code }
}

const cookieOf = (res: Response): string => {
  const set = res.headers.get('set-cookie') ?? ''
  return set.slice(0, set.indexOf(';'))
}

describe('the screens listener (#75)', () => {
  it('refuses a hub token on every route, whatever its scopes (the route walk)', async () => {
    const plain = (await t.tokens.create('zorbulon', ['plugin:example'])).token
    const walked: string[] = []
    const wrong: string[] = []
    for (const { method, path } of screens.app.routes) {
      if (method === 'ALL' || !path.startsWith('/v1/')) continue
      if (path === '/v1/health' || path === '/v1/pair') continue
      const key = `${method} ${path}`
      if (walked.includes(key)) continue
      walked.push(key)
      const url = path.replace(/:([A-Za-z]+)(\{[^}]*\})?/g, 'zorbulon')
      for (const token of [t.admin, plain]) {
        const res = await screens.call(method, url, {
          token,
          ...(['POST', 'PATCH', 'PUT'].includes(method) ? { body: {} } : {}),
        })
        if (res.status !== 403) wrong.push(`${key} -> ${String(res.status)}`)
        else expect(await res.json()).toMatchObject({ error: 'hub_only' })
      }
    }
    expect(walked.length).toBeGreaterThanOrEqual(50)
    expect(walked).toEqual(expect.arrayContaining(['POST /v1/devices/pair', 'GET /v1/ai/usage']))
    expect(wrong).toEqual([])
  })

  it('answers only its private name, and only its own Origin', async () => {
    const { body } = await pair('shell')
    const token = body.token ?? ''
    expect((await screens.call('GET', '/v1/health', { host: '127.0.0.1:45678' })).status).toBe(403)
    expect((await screens.call('GET', '/v1/health')).headers.get('cache-control')).toBe('no-store')
    const evil = { origin: 'https://zorbulon.example.test' }
    expect((await screens.call('GET', '/v1/plugins', { token, headers: evil })).status).toBe(403)
    expect(
      (await screens.call('GET', '/v1/plugins', { token, headers: { origin: ORIGIN } })).status,
    ).toBe(200)
    // The loopback app never answers /v1/pair.
    expect(
      (await t.call('POST', '/v1/pair', { body: { code: 'x', client: 'shell' } })).status,
    ).toBe(401)
  })

  it('sends an unpaired browser to the pages, and answers its API calls 401 (#99)', async () => {
    const root = await screens.call('GET', '/')
    expect(root.status).toBe(302)
    expect(root.headers.get('location')).toBe('/hub.html')
    // The pages sit behind the same Host check as the API.
    expect((await screens.call('GET', '/', { host: 'zorbulon.example.test' })).status).toBe(403)
    const who = await screens.call('GET', '/v1/auth/whoami', { headers: { origin: ORIGIN } })
    expect(who.status).toBe(401)
    expect(who.headers.get('cache-control')).toBe('no-store')
  })

  it('refuses a used, an expired or a wrong code, and throttles the tries', async () => {
    const first = await pair('shell')
    expect(first.res.status).toBe(200)
    expect(first.body.token).toMatch(/^wb_/)
    const again = await screens.call('POST', '/v1/pair', {
      body: { code: first.code, client: 'shell' },
    })
    expect(again.status).toBe(401)
    expect(await again.json()).toMatchObject({ error: 'invalid_code' })

    const late = await t.pairing.create('Zorbulon phone')
    clock = new Date(clock.getTime() + CODE_TTL_MS + 1)
    const expired = await screens.call('POST', '/v1/pair', {
      body: { code: late.code, client: 'shell' },
    })
    expect(expired.status).toBe(401)

    // Typed back loosely, a code still reads; two racing trades of one code: one wins.
    const loose = await t.pairing.create('Zorbulon lamp')
    expect(normalizeCode(loose.code.toLowerCase().replace('-', ' '))).toBe(
      loose.code.replace('-', ''),
    )
    const trade = () =>
      screens.call('POST', '/v1/pair', {
        body: { code: loose.code.toLowerCase(), client: 'shell' },
      })
    const raced = await Promise.all([trade(), trade()])
    expect(raced.map((r) => r.status).sort()).toEqual([200, 401])

    // Ten tries a minute in all, the failed ones included: then 429 until it passes.
    for (let i = 0; i < 10; i++) {
      await screens.call('POST', '/v1/pair', {
        body: { code: formatCode('ZZZZZZZZ'), client: 'shell' },
      })
    }
    const throttled = await screens.call('POST', '/v1/pair', {
      body: { code: (await t.pairing.create('Zorbulon clock')).code, client: 'shell' },
    })
    expect(throttled.status).toBe(429)
  })

  it('locks out failed credentials apart from pairing, so a revoked tab never blocks a re-pair', async () => {
    const stale = ['wb', 'device', 'revoked'].join('_')
    for (let i = 0; i < 30; i++) {
      expect((await screens.call('GET', '/v1/auth/whoami', { token: stale })).status).toBe(401)
    }
    expect((await screens.call('GET', '/v1/auth/whoami', { token: stale })).status).toBe(429)
    expect((await pair('shell')).res.status).toBe(200)
  })

  it('sets the device cookie for a browser, and takes it on the screens listener only', async () => {
    const { res, body } = await pair('browser')
    expect(res.status).toBe(200)
    expect(body.token).toBeUndefined()
    const set = res.headers.get('set-cookie') ?? ''
    expect(set).toMatch(new RegExp(`^${DEVICE_COOKIE}=wb_`))
    for (const part of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Max-Age=7776000']) {
      expect(set).toContain(part)
    }
    const cookie = cookieOf(res)
    const who = await screens.call('GET', '/v1/auth/whoami', { headers: { cookie } })
    expect(who.status).toBe(200)
    expect(await who.json()).toMatchObject({ kind: 'device', device: { name: 'Zorbulon tablet' } })
    // The loopback listener never reads the cookie.
    expect((await t.call('GET', '/v1/auth/whoami', { headers: { cookie } })).status).toBe(401)
  })

  it('takes the cookie only same-origin: Origin for a change, same-origin fetches for a read', async () => {
    const cookie = cookieOf((await pair('browser')).res)
    const get = (headers: Record<string, string>) =>
      screens.call('GET', '/v1/auth/whoami', { headers: { cookie, ...headers } })
    expect((await get({ 'sec-fetch-site': 'same-origin' })).status).toBe(200)
    expect((await get({ origin: ORIGIN })).status).toBe(200)
    expect((await get({ 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await get({ 'sec-fetch-site': 'same-site' })).status).toBe(403)
    const press = (headers: Record<string, string>) =>
      screens.call('POST', '/v1/actions/zorbulon.glow', {
        headers: { cookie, ...headers },
        body: {},
      })
    expect((await press({})).status).toBe(403)
    expect((await press({ origin: ORIGIN })).status).toBe(200)
    // A cookie never becomes a token a script could read and carry away.
    const mint = await screens.call('POST', '/v1/auth/tokens', {
      headers: { cookie, origin: ORIGIN },
      body: { name: 'window:hub', scopes: ['layout'] },
    })
    expect(mint.status).toBe(403)
    // The event socket's upgrade needs our Origin, even for a GET.
    const upgrade = { upgrade: 'websocket', connection: 'Upgrade' }
    expect((await get(upgrade)).status).toBe(403)
  })

  it('lets a device mint children within its scopes, list and revoke its own, and nothing else', async () => {
    const device = (await pair('shell')).body.token ?? ''
    const mint = (token: string, scopes: string[]) =>
      screens.call('POST', '/v1/auth/tokens', {
        token,
        body: { name: 'window:example', scopes },
      })
    const child = (await (await mint(device, ['plugin:example'])).json()) as {
      token: string
      id: string
    }
    expect((await mint(device, ['admin'])).status).toBe(403)
    // A child can't mint, list or revoke.
    expect((await mint(child.token, ['plugin:example'])).status).toBe(403)
    expect((await screens.call('GET', '/v1/auth/tokens', { token: child.token })).status).toBe(403)

    const narrow = (await t.pairing.create('Zorbulon watch', ['plugin:example'])).code
    const watch = (await (
      await screens.call('POST', '/v1/pair', { body: { code: narrow, client: 'shell' } })
    ).json()) as { token: string }
    // Wider than the device's own: refused, the wildcard and another portal alike.
    expect((await mint(watch.token, ['plugin:*'])).status).toBe(403)
    expect((await mint(watch.token, ['plugin:zorbulon'])).status).toBe(403)
    expect((await mint(watch.token, ['layout'])).status).toBe(403)

    const listed = (await (
      await screens.call('GET', '/v1/auth/tokens', { token: device })
    ).json()) as {
      tokens: { id: string }[]
    }
    expect(listed.tokens.map((x) => x.id)).toEqual([child.id])
    // Another device's child is "not found" to it.
    expect(
      (await screens.call('DELETE', `/v1/auth/tokens/${child.id}`, { token: watch.token })).status,
    ).toBe(404)
    expect(
      (await screens.call('DELETE', `/v1/auth/tokens/${child.id}`, { token: device })).status,
    ).toBe(204)
    expect((await screens.call('GET', '/v1/auth/whoami', { token: child.token })).status).toBe(401)
  })

  it('reaches portals and the layout, never a sign-in, and ends after 90 days or 30 idle', async () => {
    const device = (await pair('shell')).body.token ?? ''
    expect((await screens.call('GET', '/v1/layout', { token: device })).status).toBe(200)
    // The hub shell's own state stays the hub's: its hotkeys, their report and its monitors.
    for (const [method, path] of [
      ['PATCH', '/v1/layout/hotkeys'],
      ['PUT', '/v1/layout/hotkeys/status'],
      ['PUT', '/v1/layout/monitors'],
    ] as const) {
      const res = await screens.call(method, path, {
        token: device,
        body: {},
        headers: { origin: ORIGIN },
      })
      expect(res.status, path).toBe(403)
    }
    expect(
      (await screens.call('POST', '/v1/actions/zorbulon.glow', { token: device, body: {} })).status,
    ).toBe(200)
    const signedIn = await screens.call('POST', '/v1/actions/zorbulon.signIn', {
      token: device,
      body: {},
    })
    expect(signedIn.status).toBe(403)
    // The hub's own token still reaches it.
    expect(
      (await t.call('POST', '/v1/actions/zorbulon.signIn', { token: t.admin, body: {} })).status,
    ).toBe(200)

    // Used every 20 days, it outlives 30 idle days, but not its 90.
    for (let day = 20; day < 90; day += 20) {
      clock = new Date(Date.parse('2026-05-01T12:00:00.000Z') + day * 86_400_000)
      expect((await screens.call('GET', '/v1/auth/whoami', { token: device })).status).toBe(200)
    }
    clock = new Date(Date.parse('2026-05-01T12:00:00.000Z') + DEVICE_LIFETIME_MS)
    expect((await screens.call('GET', '/v1/auth/whoami', { token: device })).status).toBe(401)

    const idle = (await pair('shell', 'Zorbulon spare')).body.token ?? ''
    clock = new Date(clock.getTime() + DEVICE_IDLE_MS)
    expect((await screens.call('GET', '/v1/auth/whoami', { token: idle })).status).toBe(401)
  })

  it('pairs, lists and revokes from the hub, admin only', async () => {
    const made = await t.call('POST', '/v1/devices/pair', {
      token: t.admin,
      body: { name: 'Zorbulon tablet' },
    })
    expect(made.status).toBe(201)
    const { code, link } = (await made.json()) as { code: string; link: string }
    expect(link).toBe(`${ORIGIN}/pair#${code}`)
    expect(
      (
        await t.call('POST', '/v1/devices/pair', {
          token: t.admin,
          body: { name: 'x', scopes: ['admin'] },
        })
      ).status,
    ).toBe(400)
    const paired = (await (
      await screens.call('POST', '/v1/pair', { body: { code, client: 'shell' } })
    ).json()) as { token: string; device: { id: string } }
    const list = (await (await t.call('GET', '/v1/devices', { token: t.admin })).json()) as {
      devices: { id: string; state: string }[]
    }
    expect(list.devices).toMatchObject([{ id: paired.device.id, state: 'active' }])
    expect(
      (await t.call('DELETE', `/v1/devices/${paired.device.id}`, { token: t.admin })).status,
    ).toBe(204)
    expect((await screens.call('GET', '/v1/plugins', { token: paired.token })).status).toBe(401)
  })
})
