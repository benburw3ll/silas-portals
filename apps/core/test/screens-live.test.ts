// Both listeners for real (#75, #99): a core with the screens listener on a loopback port, and a
// synthetic private name that is that same address (dev and tests only, plain http). A device
// pairs, reaches the API and the event socket, mints a child, and loses all of it, the open
// sockets included, the moment the hub revokes it; a browser's cookie works on the screens port
// alone, and its socket needs the Origin. Over loopback only: the private network itself is the
// owner's step on the real machine (docs/setup/private-network.md).
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { startCore, type RunningCore } from '../src/core.ts'
import { BEARER_PROTOCOL_PREFIX } from '../src/http/middleware/auth.ts'
import { EVENTS_PROTOCOL } from '../src/http/routes/events.ts'
import { PairingCodes } from '../src/auth/pairing.ts'
import { TokenRegistry } from '../src/auth/tokens.ts'
import { withDatabase } from '../src/ops/database.ts'
import { devicesPair, devicesRevoke } from '../src/ops/screens.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { examplePlugin, randomToken, tempHome, testConfig } from './helpers.ts'

let core: RunningCore
let admin: string
let host: string
let config: ReturnType<typeof testConfig>
let cleanup: () => Promise<void>
const sockets: WebSocket[] = []

/** A port free right now, for the screens listener. */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => {
        resolve(port)
      })
    })
  })

beforeAll(async () => {
  const home = await tempHome()
  cleanup = home.cleanup
  admin = randomToken()
  const port = await freePort()
  host = `127.0.0.1:${String(port)}`
  config = testConfig(home.home, {
    devPlugins: true,
    bootstrapToken: admin,
    screens: { host, port },
  })
  // A small built UI (#99): the hub page and the widget page, as apps/ui/dist has them.
  const uiDir = join(home.home, 'ui-fixture')
  await mkdir(uiDir)
  await writeFile(join(uiDir, 'hub.html'), '<!doctype html><title>Zorbulon hub</title>')
  await writeFile(join(uiDir, 'widget.html'), '<!doctype html><title>Zorbulon widget</title>')
  core = await startCore(config, {
    stdout: false,
    plugins: [examplePlugin],
    widgets: new Set(['example']),
    devicesSyncMs: 50,
    uiDir,
  })
})

afterAll(async () => {
  for (const ws of sockets) if (ws.readyState !== WebSocket.CONNECTING) ws.terminate()
  await core.stop('test done')
  await cleanup()
})

const hub = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${String(core.port)}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
  })

const screen = (path: string, init: RequestInit & { token?: string; cookie?: string } = {}) =>
  fetch(`http://${host}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
      ...(init.cookie === undefined ? {} : { cookie: init.cookie, origin: `http://${host}` }),
    },
  })

async function code(name: string): Promise<string> {
  const res = await hub('/v1/devices/pair', { method: 'POST', body: JSON.stringify({ name }) })
  return ((await res.json()) as { code: string }).code
}

/** An open event socket, or the HTTP status that refused it. */
function socket(
  protocols: string[],
  headers: Record<string, string>,
): Promise<{ ws: WebSocket; closed: Promise<number>; next: () => Promise<unknown> } | number> {
  const ws = new WebSocket(`ws://${host}/v1/events`, protocols, { headers })
  sockets.push(ws)
  const messages: unknown[] = []
  const waiting: ((m: unknown) => void)[] = []
  ws.on('message', (data: Buffer) => {
    const m = JSON.parse(data.toString()) as unknown
    const w = waiting.shift()
    if (w === undefined) messages.push(m)
    else w(m)
  })
  const closed = new Promise<number>((resolve) => ws.once('close', resolve))
  const next = () =>
    messages.length > 0
      ? Promise.resolve(messages.shift())
      : new Promise<unknown>((resolve) => waiting.push(resolve))
  return new Promise((resolve) => {
    ws.once('open', () => {
      resolve({ ws, closed, next })
    })
    ws.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0)
    })
  })
}

describe('a paired screen over both listeners (#75)', () => {
  it('pairs, reads, listens, mints a child, and loses everything when revoked', async () => {
    expect(core.screensPort).toBe(Number(host.split(':')[1]))
    // The hub's admin token is refused on the screens port.
    expect((await screen('/v1/plugins', { token: admin })).status).toBe(403)

    const paired = await screen('/v1/pair', {
      method: 'POST',
      body: JSON.stringify({ code: await code('Zorbulon tablet'), client: 'shell' }),
    })
    expect(paired.status).toBe(200)
    const { token, device } = (await paired.json()) as { token: string; device: { id: string } }
    const plugins = await screen('/v1/plugins', { token })
    expect(plugins.headers.get('cache-control')).toBe('no-store')
    expect(JSON.stringify(await plugins.json())).toContain('example')

    const child = (await (
      await screen('/v1/auth/tokens', {
        method: 'POST',
        token,
        body: JSON.stringify({ name: 'window:example', scopes: ['plugin:example'] }),
      })
    ).json()) as { token: string }

    // Live data over the child's socket.
    const live = await socket([EVENTS_PROTOCOL, BEARER_PROTOCOL_PREFIX + child.token], {
      origin: `http://${host}`,
    })
    if (typeof live === 'number') throw new Error(`socket refused: ${String(live)}`)
    live.ws.send(JSON.stringify({ type: 'subscribe', topics: ['example.*'] }))
    expect(await live.next()).toMatchObject({ type: 'subscribed' })
    core.bus.publish('example.zorbulonGlow', { n: 1 }, { retain: false })
    expect(await live.next()).toMatchObject({ type: 'event', topic: 'example.zorbulonGlow' })

    // The hub revokes the device: its socket closes, and neither token works any more.
    expect((await hub(`/v1/devices/${device.id}`, { method: 'DELETE' })).status).toBe(204)
    expect(await live.closed).toBe(4401)
    expect((await screen('/v1/plugins', { token })).status).toBe(401)
    expect((await screen('/v1/plugins', { token: child.token })).status).toBe(401)
  })

  it("takes a browser's cookie on the screens port only, and its socket needs the Origin", async () => {
    const res = await screen('/v1/pair', {
      method: 'POST',
      body: JSON.stringify({ code: await code('Zorbulon laptop'), client: 'browser' }),
    })
    const set = res.headers.get('set-cookie') ?? ''
    const cookie = set.slice(0, set.indexOf(';'))
    const { device } = (await res.json()) as { device: { id: string } }
    expect((await screen('/v1/auth/whoami', { cookie })).status).toBe(200)
    const loopback = await fetch(`http://127.0.0.1:${String(core.port)}/v1/auth/whoami`, {
      headers: { cookie },
    })
    expect(loopback.status).toBe(401)

    // The hub page and a widget page, from core's own screens app (#99).
    for (const [page, title] of [
      ['/hub.html', 'Zorbulon hub'],
      ['/widget.html', 'Zorbulon widget'],
    ] as const) {
      const res = await screen(page, { cookie })
      expect(res.status, page).toBe(200)
      expect(res.headers.get('content-security-policy')).toContain(`ws://${host}`)
      expect(await res.text()).toContain(title)
    }

    expect(await socket([EVENTS_PROTOCOL], { cookie })).toBe(403)
    const live = await socket([EVENTS_PROTOCOL], { cookie, origin: `http://${host}` })
    if (typeof live === 'number') throw new Error(`socket refused: ${String(live)}`)
    // Live data: a portal's event reaches the cookie's socket; Silas's and core's own topics never
    // do through the wildcard, only the layout's.
    live.ws.send(JSON.stringify({ type: 'subscribe', topics: ['assistant.*'] }))
    expect(await live.next()).toMatchObject({ type: 'error', error: 'forbidden' })
    live.ws.send(JSON.stringify({ type: 'subscribe', topics: ['core.*'] }))
    expect(await live.next()).toMatchObject({ type: 'error', error: 'forbidden' })
    live.ws.send(JSON.stringify({ type: 'subscribe', topics: ['example.*', 'core.sceneChanged'] }))
    expect(await live.next()).toMatchObject({ type: 'subscribed' })
    core.bus.publish('example.zorbulonGlow', { n: 2 }, { retain: false })
    let event: unknown
    do event = await live.next()
    while ((event as { topic?: string }).topic !== 'example.zorbulonGlow')
    expect(event).toMatchObject({ type: 'event', payload: { n: 2 } })

    // Revoked from the command line while core runs: core catches up and closes the socket.
    expect(await devicesRevoke(config, device.id)).toBe(true)
    expect(await live.closed).toBe(4401)
    expect((await screen('/v1/auth/whoami', { cookie })).status).toBe(401)
  })
})

describe('a screens port another program holds (#75)', () => {
  it('costs the screens only: core starts, without them', async () => {
    const held = createServer()
    await new Promise<void>((resolve) => {
      held.listen(0, '127.0.0.1', resolve)
    })
    const { port } = held.address() as { port: number }
    const other = await tempHome()
    const busy = await startCore(
      testConfig(other.home, { screens: { host: `127.0.0.1:${String(port)}`, port } }),
      { stdout: false, plugins: [] },
    )
    try {
      expect(busy.screensPort).toBeNull()
      const health = await fetch(`http://127.0.0.1:${String(busy.port)}/v1/health`)
      expect(health.status).toBe(200)
    } finally {
      await busy.stop('test done')
      await other.cleanup()
      await new Promise((resolve) => held.close(resolve))
    }
  })
})

describe('a device revoked from the command line, with the screens listener off (#75)', () => {
  it("leaves the running core's list within seconds", async () => {
    const own = await tempHome()
    const token = randomToken()
    const plain = testConfig(own.home, { bootstrapToken: token })
    const opts = { stdout: false, plugins: [], devicesSyncMs: 50 }
    // A device paired while the listener was on: made before this core starts.
    await (await startCore(plain, opts)).stop('test done')
    const { code: made } = await devicesPair(plain, 'Zorbulon tablet')
    const device = await withDatabase(plain, async (db) =>
      new PairingCodes(db).redeem(made, await TokenRegistry.open(db, new Scrubber())),
    )
    if (device === null) throw new Error('no device')
    const running = await startCore(plain, opts)
    const list = async () =>
      (
        (await (
          await fetch(`http://127.0.0.1:${String(running.port)}/v1/devices`, {
            headers: { authorization: `Bearer ${token}` },
          })
        ).json()) as { devices: { id: string }[] }
      ).devices.map((d) => d.id)
    try {
      expect(running.screensPort).toBeNull()
      expect(await list()).toEqual([device.id])
      expect(await devicesRevoke(plain, device.id)).toBe(true)
      await vi.waitFor(async () => {
        expect(await list()).toEqual([])
      })
    } finally {
      await running.stop('test done')
      await own.cleanup()
    }
  })
})
