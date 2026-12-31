// The hub's side of the private network (#1515, ADR-0100): each missing step is named, core's own
// step opens the screens listener on a running core and points Tailscale at it, and what Tailscale
// serves already is never replaced. Tailscale is always a fake; synthetic names only.
import { request } from 'node:http'
import { connect, createServer } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { startCore } from '../src/core.ts'
import type { RunCommand } from '../src/ops/doctor.ts'
import { PrivateNetwork, runTailscale } from '../src/ops/private-network.ts'
import { randomToken, silentLogger, tempHome, testConfig } from './helpers.ts'

const NAME = 'zorbulon-hub.example-tail.ts.net'
const RUNNING = {
  BackendState: 'Running',
  Self: { DNSName: 'Zorbulon-Hub.example-tail.ts.net.' },
  CertDomains: [NAME],
}

/** A Tailscale whose status and serve settings a test sets; `serve --bg` changes them as it would. */
function fakeTailscale(status: object | null, serve: object = {}) {
  const at = { status, serve, ran: [] as string[], refuses: false }
  const answer = (code: number, out: object) =>
    Promise.resolve({ code, stdout: JSON.stringify(out), stderr: '' })
  const run: RunCommand = (_file, args) => {
    at.ran.push(args.join(' '))
    if (at.status === null) {
      return Promise.reject(Object.assign(new Error('probe failed'), { code: 'ENOENT' }))
    }
    if (args[0] === 'status') return answer(0, at.status)
    if (args[1] === 'status') return answer(0, at.serve)
    if (at.refuses) return answer(1, {})
    const { DNSName } = (at.status as typeof RUNNING).Self
    const name = DNSName.replace(/\.$/, '').toLowerCase()
    at.serve = {
      TCP: { '443': { HTTPS: true } },
      Web: { [`${name}:443`]: { Handlers: { '/': { Proxy: args.at(-1) } } } },
    }
    return answer(0, {})
  }
  return { at, run, changed: () => at.ran.filter((a) => a.startsWith('serve --')) }
}

const stops: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop()
})

/** A running core with that Tailscale, and its hub's own calls. */
async function hub(tailscale: ReturnType<typeof fakeTailscale>) {
  const { home, cleanup } = await tempHome()
  stops.push(cleanup)
  const admin = randomToken()
  const core = await startCore(testConfig(home, { bootstrapToken: admin }), {
    stdout: false,
    plugins: [],
    runCommand: tailscale.run,
  })
  stops.push(() => core.stop('test done'))
  const call = async (method: string, path: string, body?: object) => {
    const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1/devices${path}`, {
      method,
      headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  return { core, home, call }
}

/** A code traded as Tailscale passes it on: to the loopback port, under the hub's private name. */
const pairThrough = (port: number, code: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/pair',
        method: 'POST',
        headers: { host: NAME, 'content-type': 'application/json' },
      },
      (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      },
    )
    req.once('error', reject)
    req.end(JSON.stringify({ code, client: 'shell' }))
  })

/** Something else on a loopback port, until the test ends. */
const hold = (port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(port, '127.0.0.1', () => {
      stops.push(() => new Promise((done) => s.close(done)))
      resolve()
    })
  })

describe('GET /v1/devices/setup (#1515)', () => {
  it('names the first step that is missing', async () => {
    const tailscale = fakeTailscale(null)
    const { call } = await hub(tailscale)
    const step = async (status: object | null) => {
      tailscale.at.status = status
      return (await call('GET', '/setup')).body
    }
    expect(await step(null)).toMatchObject({ step: 'install', host: null })
    const signIn = 'https://login.tailscale.com/a/zorbulon'
    expect(await step({ BackendState: 'NeedsLogin', AuthURL: signIn })).toEqual({
      step: 'signIn',
      host: null,
      link: signIn,
    })
    // An address that isn't Tailscale's own is never passed on as a link.
    for (const url of ['https://login.example.test/a', 'javascript:alert(1)', '', 7]) {
      expect(await step({ BackendState: 'NeedsLogin', AuthURL: url })).toMatchObject({ link: null })
    }
    expect(await step({ BackendState: 'Stopped' })).toMatchObject({ step: 'signIn', link: null })
    expect(await step({ ...RUNNING, CertDomains: null })).toMatchObject({
      step: 'certificates',
      host: NAME,
    })
    expect(await step(RUNNING)).toEqual({ step: 'serve', host: NAME, link: null })
    // Reading changes nothing.
    expect(tailscale.changed()).toEqual([])
    // Core's own step waits for the owner's.
    tailscale.at.status = { BackendState: 'NeedsLogin' }
    expect(await call('POST', '/setup')).toMatchObject({
      status: 409,
      body: { error: 'not_ready' },
    })
  })

  it('runs the installed program by its full path first, then by its name', async () => {
    const ran: string[] = []
    let installed = true
    const run: RunCommand = (file) => {
      ran.push(file)
      return file === 'tailscale' || installed
        ? Promise.resolve({ code: 0, stdout: '{}', stderr: '' })
        : Promise.reject(Object.assign(new Error('probe failed'), { code: 'ENOENT' }))
    }
    expect((await runTailscale(run, ['status'], 100, 'Zorb')).code).toBe(0)
    expect(ran).toHaveLength(1)
    expect(ran[0]).toMatch(/^Zorb[\\/]Tailscale[\\/]tailscale\.exe$/)
    installed = false
    await runTailscale(run, ['status'], 100, 'Zorb')
    expect(ran.slice(2)).toEqual(['tailscale'])
    // A command that hangs is not a missing one.
    const hangs: RunCommand = () => Promise.reject(Object.assign(new Error('x'), { killed: true }))
    await expect(runTailscale(hangs, ['status'], 100, 'Zorb')).rejects.toThrow('x')
  })
})

describe('POST /v1/devices/setup (#1515)', () => {
  it('opens the listener on a running core, and a device pairs with no restart', async () => {
    const tailscale = fakeTailscale(RUNNING)
    const { core, home, call } = await hub(tailscale)
    expect(core.screensPort).toBeNull()
    // Two presses at once are one set-up.
    const [first, second] = await Promise.all([call('POST', '/setup'), call('POST', '/setup')])
    expect(first).toEqual({ status: 200, body: { step: 'ready', host: NAME, link: null } })
    expect(second).toEqual(first)
    const port = core.screensPort
    expect(tailscale.changed()).toEqual([`serve --bg --https=443 http://127.0.0.1:${String(port)}`])
    // Kept for the next start.
    expect(loadConfig({ SILAS_HOME: home }).screens).toEqual({ host: NAME, port })
    expect((await call('GET', '')).body.screens).toEqual({ host: NAME, port })

    const made = (await call('POST', '/pair', { name: 'Zorbulon laptop' })).body
    expect(made.link).toBe(`https://${NAME}/pair#${String(made.code)}`)
    expect(await pairThrough(port ?? 0, String(made.code))).toBe(200)
    // Again, ready: nothing more is run that changes anything.
    expect((await call('POST', '/setup')).status).toBe(200)
    expect(tailscale.changed()).toHaveLength(1)
  })

  it("follows a renamed PC, and a request that stalls doesn't hold it", async () => {
    const tailscale = fakeTailscale(RUNNING)
    const { core, call } = await hub(tailscale)
    await call('POST', '/setup')
    const port = core.screensPort ?? 0
    const stalled = connect(port, '127.0.0.1')
    const closed = new Promise((resolve) => stalled.once('close', resolve))
    stalled.on('error', () => undefined)
    await new Promise((resolve) => stalled.once('connect', resolve))
    stalled.write(`POST /v1/pair HTTP/1.1\r\nHost: ${NAME}\r\nContent-Length: 10\r\n\r\n{}`)

    const renamed = 'zorbulon-two.example-tail.ts.net'
    tailscale.at.status = { ...RUNNING, Self: { DNSName: `${renamed}.` }, CertDomains: [renamed] }
    expect((await call('GET', '/setup')).body).toMatchObject({ step: 'serve', host: renamed })
    expect((await call('POST', '/setup')).body).toMatchObject({ step: 'ready', host: renamed })
    expect((await call('GET', '')).body.screens).toEqual({ host: renamed, port })
    await closed
    // The old name is refused now.
    expect(await pairThrough(port, 'ABCD-EFGH')).toBe(403)
  })

  it('takes the next port when the first is taken', async () => {
    await hold(47100).catch(() => undefined)
    const tailscale = fakeTailscale(RUNNING)
    const { core, call } = await hub(tailscale)
    expect((await call('POST', '/setup')).body.step).toBe('ready')
    expect(core.screensPort).toBeGreaterThan(47100)
  })

  it('leaves what Tailscale serves already, and Funnel, as they are', async () => {
    const other = {
      TCP: { '443': { HTTPS: true } },
      Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
    }
    const tailscale = fakeTailscale(RUNNING)
    const { core, home, call } = await hub(tailscale)
    for (const [serve, error] of [
      [other, 'port_443_taken'],
      [{ TCP: { '443': { TCPForward: '127.0.0.1:22' } } }, 'port_443_taken'],
      [{ Foreground: { zorb: other } }, 'port_443_taken'],
      [{ AllowFunnel: { [`${NAME}:8443`]: true } }, 'funnel_on'],
      [{ Foreground: { zorb: { AllowFunnel: { [`${NAME}:443`]: true } } } }, 'funnel_on'],
    ] as const) {
      tailscale.at.serve = serve
      expect(await call('POST', '/setup')).toMatchObject({ status: 409, body: { error } })
      expect(tailscale.at.serve).toEqual(serve)
    }
    expect(tailscale.changed()).toEqual([])
    expect(core.screensPort).toBeNull()
    expect(loadConfig({ SILAS_HOME: home }).screens).toBeNull()

    // Funnel switched on after the set-up: it is no longer ready.
    tailscale.at.serve = {}
    expect((await call('POST', '/setup')).body.step).toBe('ready')
    tailscale.at.serve = { ...tailscale.at.serve, AllowFunnel: { [`${NAME}:443`]: true } }
    expect((await call('GET', '/setup')).body.step).toBe('serve')
    expect((await call('POST', '/setup')).body.error).toBe('funnel_on')
  })

  it('says so when Tailscale refuses, and a second press finishes', async () => {
    const tailscale = fakeTailscale(RUNNING)
    const { call } = await hub(tailscale)
    tailscale.at.refuses = true
    const refused = (await call('POST', '/setup')).body
    expect(refused.error).toBe('serve_failed')
    // The line to run by hand is the one core tried.
    expect(refused.message).toContain(`tailscale ${tailscale.changed()[0] ?? 'nothing'}`)
    tailscale.at.refuses = false
    expect((await call('POST', '/setup')).body.step).toBe('ready')
  })

  it("never changes this machine's Tailscale from a test home", async () => {
    const tailscale = fakeTailscale(RUNNING)
    const setup = new PrivateNetwork({
      run: tailscale.run,
      door: { current: () => null, open: () => Promise.resolve(true) },
      saved: () => null,
      save: () => undefined,
      mayServe: false,
      log: silentLogger(),
    })
    await expect(setup.setUp()).rejects.toMatchObject({ code: 'test_home' })
    expect(tailscale.changed()).toEqual([])
  })
})
