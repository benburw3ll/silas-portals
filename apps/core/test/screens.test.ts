// The screens listener's guards (#75, ADR-0019), on the real app without a server: the route walk
// with a hub token, the device cookie's rules, pairing codes, child tokens, the end of a device and
// the sign-in actions a screen never reaches. Synthetic names only. screens-live.test.ts runs the
// two real listeners with sockets.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  defineAction,
  defineEvent,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CODE_TTL_MS, formatCode, normalizeCode } from '../src/auth/pairing.ts'
import { pluginScope, SCREEN_PAGE_READS } from '../src/auth/scopes.ts'
import { DEVICE_IDLE_MS, DEVICE_LIFETIME_MS } from '../src/auth/tokens.ts'
import { DEVICE_COOKIE } from '../src/http/middleware/screens.ts'
import { screenReads } from '../src/http/routes/actions.ts'
import { listenedTopics } from '../src/http/routes/events.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import { mayNameCoreAction, PluginRegistry } from '../src/plugins/registry.ts'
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
  tool: false,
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
/** A portal that keeps the nudges' score, as Red Light does: its page reads GET /v1/nudges. */
const scorer = definePlugin({
  manifest: defineManifest({
    id: 'zorbscore',
    name: 'Zorbscore',
    version: '0.0.0',
    description: 'A synthetic portal that keeps a score.',
    apiVersion: SDK_API_VERSION,
    listens: ['core.nudgeStarted'],
  }),
})

let clock: Date
let t: TestApp
let screens: NonNullable<TestApp['screens']>

beforeEach(async () => {
  clock = new Date('2026-05-01T12:00:00.000Z')
  // Every router core mounts, so the walks below see them all: the nudges', the automations' and
  // the catalog's are mounted only with their engines.
  t = await testApp({
    plugins: [examplePlugin, zorbulon, scorer],
    widgets: new Set(['example']),
    now: () => clock,
    nudges: true,
    automations: true,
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
    expect(walked).toEqual(
      expect.arrayContaining([
        'POST /v1/devices/pair',
        'GET /v1/devices/setup',
        'POST /v1/devices/setup',
        'GET /v1/ai/usage',
      ]),
    )
    expect(wrong).toEqual([])
  })

  it('gives a device or child token only the allowlisted routes, whatever its scopes', async () => {
    const device = (await pair('shell')).body.token ?? ''
    const minted = await screens.call('POST', '/v1/auth/tokens', {
      token: device,
      body: { name: 'window:hub', scopes: ['plugin:*', 'layout'] },
    })
    const child = ((await minted.json()) as { token: string }).token
    // What a screen is meant to reach, each for a reason; every other route answers 401 or 403.
    const ALLOWED: readonly [RegExp, string][] = [
      [/^GET \/v1\/plugins$/, 'the portals a screen shows'],
      [/^(GET|POST) \/v1\/actions(\/:name)?$/, "portals' actions; core's own are refused inside"],
      [/^GET \/v1\/events$/, "portals' events and the layout's two core topics"],
      [/^GET \/v1\/auth\/whoami$/, 'who the token is'],
      [/^(GET|POST|DELETE) \/v1\/auth\/tokens(\/:id|\/self)?$/, 'its children, and ending itself'],
      [/^(GET|PATCH|PUT|DELETE) \/v1\/layout(?!\/(hotkeys|monitors))/, 'the layout scope'],
      [/^GET \/v1\/portals\/:id\/glance/, "a portal's glance views, for its own scope"],
      [/^GET \/v1\/profile$/, 'name, time zone and units the pages format with; no about-me'],
      [/^GET \/v1\/nudges$/, "Red Light's lock glance, for scopes covering a portal that listens"],
    ]
    const walked: string[] = []
    const wrong: string[] = []
    for (const { method, path } of screens.app.routes) {
      if (method === 'ALL' || !path.startsWith('/v1/')) continue
      if (path === '/v1/health' || path === '/v1/pair') continue
      const key = `${method} ${path}`
      if (walked.includes(key)) continue
      walked.push(key)
      if (ALLOWED.some(([re]) => re.test(key))) continue
      const url = path.replace(/:([A-Za-z]+)(\{[^}]*\})?/g, 'zorbulon')
      for (const token of [device, child]) {
        const res = await screens.call(method, url, {
          token,
          headers: { origin: ORIGIN },
          ...(['POST', 'PATCH', 'PUT'].includes(method) ? { body: {} } : {}),
        })
        if (res.status !== 403 && res.status !== 401) wrong.push(`${key} -> ${String(res.status)}`)
      }
    }
    expect(walked.length).toBeGreaterThanOrEqual(50)
    expect(walked).toEqual(
      expect.arrayContaining(['GET /v1/nudges', 'GET /v1/automations', 'GET /v1/catalog']),
    )
    expect(wrong).toEqual([])
    // The nudges' glance only, and only to scopes that cover a portal listening to them.
    const glance = await screens.call('GET', '/v1/nudges', { token: device })
    expect(glance.status).toBe(200)
    expect(Object.keys((await glance.json()) as object).sort()).toEqual([
      'lock',
      'lockAction',
      'nudges',
    ])
    const { code } = await t.pairing.create('Zorbulon watch', ['plugin:zorbulon', 'layout'])
    const narrow = (await (
      await screens.call('POST', '/v1/pair', { body: { code, client: 'shell' } })
    ).json()) as { token: string }
    expect((await screens.call('GET', '/v1/nudges', { token: narrow.token })).status).toBe(403)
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

  it('never reaches Silas or core through the wildcard, nor mints plugin:<core id>', async () => {
    const device = (await pair('shell')).body.token ?? ''
    const mint = async (scopes: string[]) =>
      await screens.call('POST', '/v1/auth/tokens', {
        token: device,
        body: { name: 'window:hub', scopes },
      })
    const child = ((await (await mint(['plugin:*'])).json()) as { token: string }).token
    const SILAS = [
      'assistant.rules',
      'assistant.memory',
      'assistant.reset',
      'assistant.automations',
      'assistant.ask',
    ]
    // They are there: the hub's own token sees them.
    const hubList = (await (await t.call('GET', '/v1/actions', { token: t.admin })).json()) as {
      actions: { name: string }[]
    }
    expect(hubList.actions.map((a) => a.name)).toEqual(expect.arrayContaining(SILAS))
    for (const token of [device, child]) {
      for (const name of SILAS) {
        const res = await screens.call('POST', `/v1/actions/${name}`, { token, body: {} })
        expect(res.status, name).toBe(403)
      }
      const list = (await (await screens.call('GET', '/v1/actions', { token })).json()) as {
        actions: { name: string }[]
      }
      expect(list.actions.map((a) => a.name)).toContain('zorbulon.glow')
      expect(list.actions.filter((a) => a.name.startsWith('assistant.'))).toEqual([])
    }
    expect((await mint(['plugin:assistant'])).status).toBe(403)
    expect((await mint(['plugin:core'])).status).toBe(403)
    await expect(t.pairing.create('Zorbulon tablet', ['plugin:assistant'])).rejects.toThrow()
  })

  it('lets a screen end its own token, its children and cookie with it', async () => {
    // A shell: its children end with it.
    const device = (await pair('shell')).body.token ?? ''
    const child = (await (
      await screens.call('POST', '/v1/auth/tokens', {
        token: device,
        body: { name: 'window:hub', scopes: ['layout'] },
      })
    ).json()) as { token: string }
    const own = await screens.call('DELETE', '/v1/auth/tokens/self', { token: child.token })
    expect(own.status).toBe(204)
    expect((await screens.call('GET', '/v1/auth/whoami', { token: child.token })).status).toBe(401)
    const second = (await (
      await screens.call('POST', '/v1/auth/tokens', {
        token: device,
        body: { name: 'window:hub', scopes: ['layout'] },
      })
    ).json()) as { token: string }
    expect((await screens.call('DELETE', '/v1/auth/tokens/self', { token: device })).status).toBe(
      204,
    )
    for (const token of [device, second.token]) {
      expect((await screens.call('GET', '/v1/auth/whoami', { token })).status).toBe(401)
    }
    // A browser: our Origin, and the answer clears the cookie.
    const cookie = cookieOf((await pair('browser')).res)
    const end = (headers: Record<string, string>) =>
      screens.call('DELETE', '/v1/auth/tokens/self', { headers: { cookie, ...headers } })
    expect((await end({})).status).toBe(403)
    const ended = await end({ origin: ORIGIN })
    expect(ended.status).toBe(204)
    expect(ended.headers.get('set-cookie')).toMatch(/^__Host-silas-device=; Path=\/; Max-Age=0;/)
    expect((await screens.call('GET', '/v1/auth/whoami', { headers: { cookie } })).status).toBe(401)
    // The hub's own tokens end on the hub, by id.
    expect((await t.call('DELETE', '/v1/auth/tokens/self', { token: t.admin })).status).toBe(403)
  })

  it('refuses Funnel, trims health, and bounds the pairing body', async () => {
    const funnel = await screens.call('GET', '/v1/health', {
      headers: { 'tailscale-funnel-request': '?1' },
    })
    expect(funnel.status).toBe(403)
    expect(await funnel.json()).toEqual({ error: 'forbidden_funnel' })
    expect(await (await screens.call('GET', '/v1/health')).json()).toEqual({
      ok: true,
      apiVersion: 1,
    })
    // The hub's own health still has the rest.
    expect(await (await t.call('GET', '/v1/health')).json()).toHaveProperty('build')
    const big = await screens.call('POST', '/v1/pair', {
      body: { code: 'A'.repeat(4_000), client: 'shell' },
    })
    expect(big.status).toBe(413)
  })

  it('reaches portals and the layout, never a sign-in, and ends after 30 days idle', async () => {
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
    // Said in words the portal shows as they are, so the owner knows to go to the hub.
    expect(await signedIn.json()).toEqual({
      error: 'hub_only',
      message: "Do this on the hub: a paired screen can't sign in, connect or pair.",
    })
    // A screen without the portal hears only no: a refusal never says what the portal has.
    const other = await t.pairing.create('Zorbulon spare', ['plugin:example', 'layout'])
    const paired = await screens.call('POST', '/v1/pair', {
      body: { code: other.code, client: 'shell' },
    })
    const stranger = ((await paired.json()) as { token: string }).token
    const probed = await screens.call('POST', '/v1/actions/zorbulon.signIn', {
      token: stranger,
      body: {},
    })
    expect(probed.status).toBe(403)
    expect(await probed.json()).toMatchObject({ error: 'forbidden' })
    // The hub's own token still reaches it.
    expect(
      (await t.call('POST', '/v1/actions/zorbulon.signIn', { token: t.admin, body: {} })).status,
    ).toBe(200)

    // Used every week, it never has to be paired again (#1515); its end moves with each use.
    const laptop = await pair('browser', 'Zorbulon laptop')
    const cookie = cookieOf(laptop.res)
    for (let day = 7; day <= 120; day += 7) {
      clock = new Date(Date.parse('2026-05-01T12:00:00.000Z') + day * 86_400_000)
      const res = await screens.call('GET', '/v1/auth/whoami', { token: device })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        expiresAt: new Date(clock.getTime() + DEVICE_LIFETIME_MS).toISOString(),
      })
      expect(res.headers.get('set-cookie')).toBeNull()
      // A browser's cookie moves along: the same token, HttpOnly, for another 90 days.
      const page = await screens.call('GET', '/v1/auth/whoami', { headers: { cookie } })
      expect(cookieOf(page)).toBe(cookie)
      expect(page.headers.get('set-cookie')).toMatch(/Max-Age=7776000;.*HttpOnly/)
    }
    clock = new Date(clock.getTime() + DEVICE_IDLE_MS)
    expect((await screens.call('GET', '/v1/auth/whoami', { token: device })).status).toBe(401)
    expect((await screens.call('GET', '/v1/auth/whoami', { headers: { cookie } })).status).toBe(401)

    const idle = (await pair('shell', 'Zorbulon spare')).body.token ?? ''
    clock = new Date(clock.getTime() + DEVICE_IDLE_MS)
    expect((await screens.call('GET', '/v1/auth/whoami', { token: idle })).status).toBe(401)
  })

  it('gives a device paired with --portals those portals, not what they use or listen to', async () => {
    const zap = defineAction({
      name: 'zorbulon.zap',
      description: 'Zaps the glow.',
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      mutates: true,
    })
    const blinked = defineEvent({
      topic: 'zorbulon.blinked',
      description: 'The glow blinked.',
      payload: z.object({ at: z.iso.datetime() }),
    })
    const lamp = definePlugin({
      manifest: defineManifest({ ...zorbulon.manifest }),
      events: [blinked],
      actions: [implement(glow, () => ({ ok: true })), implement(zap, () => ({ ok: true }))],
    })
    const peek = defineAction({
      name: 'quibble.peek',
      description: 'Peeks.',
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
    })
    const quibble = definePlugin({
      manifest: defineManifest({
        id: 'quibble',
        name: 'Quibble',
        version: '0.0.0',
        description: 'A synthetic portal that uses another.',
        apiVersion: SDK_API_VERSION,
        uses: ['zorbulon.glow', 'zorbulon.zap'],
        listens: ['zorbulon.blinked'],
      }),
      actions: [implement(peek, () => ({ ok: true }))],
    })
    const app = await testApp({ plugins: [lamp, quibble], screens: { host: HOST } })
    const { code } = await app.pairing.create('Quibble tablet', ['plugin:quibble', 'layout'])
    const paired = await app.screens?.call('POST', '/v1/pair', { body: { code, client: 'shell' } })
    const device = ((await paired?.json()) as { token: string }).token
    const press = async (name: string) =>
      (await app.screens?.call('POST', `/v1/actions/${name}`, { token: device, body: {} }))?.status
    expect(await press('quibble.peek')).toBe(200)
    // What its portal `uses` is its server code's and the hub window's, never the screen's.
    expect(await press('zorbulon.zap')).toBe(403)
    expect(await press('zorbulon.glow')).toBe(403)
    const listed = (await (
      await app.screens?.call('GET', '/v1/actions', { token: device })
    )?.json()) as {
      actions: { name: string }[]
    }
    expect(listed.actions.map((a) => a.name)).toEqual(['quibble.peek'])
    // The hub's own window for the portal keeps its `uses` (ADR-0026).
    const window = app.tokens.createEphemeral('window:quibble', ['plugin:quibble']).token
    const hubList = (await (await app.call('GET', '/v1/actions', { token: window })).json()) as {
      actions: { name: string }[]
    }
    expect(hubList.actions.map((a) => a.name).sort()).toEqual([
      'quibble.peek',
      'zorbulon.glow',
      'zorbulon.zap',
    ])
    // Its `listens` likewise: the screen hears the layout's two topics and its portals' own.
    const scopes = ['plugin:quibble', 'layout']
    expect([...listenedTopics(scopes, app.host.registry, { screen: true })].sort()).toEqual([
      'core.glanceChanged',
      'core.sceneChanged',
    ])
    expect(listenedTopics(scopes, app.host.registry).has('zorbulon.blinked')).toBe(true)
    // A page's named read passes, a write never, and the wildcard gets none of them.
    const reads = new Map([['quibble', new Set(['zorbulon.glow', 'zorbulon.zap'])]])
    expect([...screenReads(['plugin:quibble'], app.host.registry, reads)]).toEqual([
      'zorbulon.glow',
    ])
    expect(screenReads(['plugin:*'], app.host.registry, reads).size).toBe(0)
  })

  it("names every other portal's action a shipped page calls, and nothing more (SCREEN_PAGE_READS)", async () => {
    const registry = new PluginRegistry(PLUGINS)
    const root = fileURLToPath(new URL('../../../plugins/', import.meta.url))
    const pageOf = async (id: string): Promise<string> => {
      const dir = join(root, id, 'ui')
      const files = (await readdir(dir, { recursive: true })).filter(
        (f) => /\.tsx?$/.test(f) && !f.includes('.test.'),
      )
      return (await Promise.all(files.map((f) => readFile(join(dir, f), 'utf8')))).join('\n')
    }
    const named = (source: string, name: string) =>
      new RegExp(`(?<![\\w.-])${name.replace('.', '\\.')}(?![\\w])`).test(source)
    const unreached: string[] = []
    for (const { manifest } of PLUGINS) {
      const page = await pageOf(manifest.id)
      const reach = screenReads([pluginScope(manifest.id)], registry)
      for (const name of manifest.uses ?? []) {
        if (!named(page, name)) continue
        if (!mayNameCoreAction(name, manifest.id) && !reach.has(name)) {
          unreached.push(`${manifest.id}: ${name}`)
        }
      }
      // A screen hears no portal's `listens`, so no page may subscribe to one.
      for (const topic of manifest.listens ?? []) {
        if (named(page, topic)) unreached.push(`${manifest.id}: ${topic}`)
      }
    }
    expect(unreached).toEqual([])
    for (const [id, names] of SCREEN_PAGE_READS) {
      const page = await pageOf(id)
      for (const name of names) {
        expect(named(page, name), `${id}: ${name}`).toBe(true)
        expect(registry.usesOf(id).has(name), `${id}: ${name}`).toBe(true)
        expect(registry.action(name)?.contract.mutates, `${id}: ${name}`).toBe(false)
      }
    }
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
