// The Echo bridge with matter.js's own controller in this process, over loopback, on an
// ephemeral port (condition 12: CI runs several runners on one machine, so a fixed 5540 would
// collide). Proves pairing only through the owner's window, a controller's switch reaching the
// hub as one echo.switched, the hub's own change reaching the controller and not the hub's
// events, a controller's label write changing no hub label (condition 2), the alert for a window a
// controller opened (condition 6), a restart without pairing again, "Forget pairing", no window
// after the last controller leaves (condition 4), the port free after stop, and no code,
// passcode or fabric id in the portal's log or on stderr. And a saying's sensor (#494) as the
// controller reads it: open on echo.say, closed 5 seconds later on the portal's fake clock, and
// closed again after a stop inside those 5 seconds. Invented names only.
import '../server/matter-env.ts'

import { ControllerBehavior, Environment, Seconds, ServerNode } from '@matter/main'
import { MdnsService } from '@matter/main/protocol'
import { QrPairingCodeCodec } from '@matter/main/types'
import type { PluginContext, PluginLogger } from '@silas/sdk'
import { fakeContext, type FakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { execFileSync } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addSaying,
  addSwitch,
  forgetPairing,
  pair,
  said,
  say,
  setSwitch,
  status,
  switched,
  switches,
} from '../contract.ts'
import { Bridge } from '../server/bridge.ts'
import { echoPlugin, PAIR_STEP } from '../server/index.ts'
import { STATE_SECRET } from '../server/schema.ts'
import { homeFor, installSecretsStorage, openDrivers, unwrap } from '../server/storage.ts'

/** Every line the portal logged, with its fields, as text. */
const logged: string[] = []
const capture = (): PluginLogger => {
  const line =
    (level: string) =>
    (a: unknown, b?: unknown): void => {
      logged.push(`${level} ${JSON.stringify(a)} ${typeof b === 'string' ? b : ''}`)
    }
  const log = {
    debug: line('debug'),
    info: line('info'),
    warn: line('warn'),
    error: line('error'),
    child: () => log,
  }
  return log
}

/** What reached stderr (and console.warn/error) while the bridge ran. */
const stderr: string[] = []

async function waitFor(
  what: string,
  ok: () => boolean | Promise<boolean>,
  ms = 30_000,
): Promise<void> {
  const until = Date.now() + ms
  while (!(await ok())) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** This process's sockets of one kind, on one port if given, from netstat (Windows only). */
function ours(kind: 'TCP' | 'TCPv6' | 'UDP' | 'UDPv6', port?: number): string[] {
  if (process.platform !== 'win32') return []
  const pid = ` ${String(process.pid)}`
  return execFileSync('netstat', ['-ano', '-p', kind], { encoding: 'utf8' })
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter((l) => l.endsWith(pid))
    .filter((l) => port === undefined || l.includes(`:${String(port)} `))
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGABRT', 'uncaughtExceptionMonitor'] as const
const handlers = () => SIGNALS.map((s) => process.listenerCount(s))

describe('the Echo bridge and a Matter controller', () => {
  const timers: { ms: number; run: () => void }[] = []
  /** The sayings' closes, on the portal's fake clock (#494). */
  const closes: { ms: number; run: () => void }[] = []
  const plugin = echoPlugin({
    sayAfter: (ms, run) => {
      const t = { ms, run }
      closes.push(t)
      return () => {
        closes.splice(closes.indexOf(t), 1)
      }
    },
    port: 0,
    onStarted: (info) => {
      port = info.port
      windowOpen = info.windowOpen
    },
    releaseMdns: false,
    after: (ms, run) => {
      const t = { ms, run }
      timers.push(t)
      return () => {
        timers.splice(timers.indexOf(t), 1)
      }
    },
  })
  const db = testDb(plugin.migrations)
  const secrets = new Map<string, string>()
  let home: FakeContext
  let handle: { stop: () => Promise<void> | void } | undefined
  let controller: ServerNode | undefined
  let client: Awaited<ReturnType<ServerNode['peers']['forDescriptor']>> | undefined
  let switchId = ''
  let sayingId = ''
  let port = 0
  /** Whether matter.js has any pairing window open, whoever opened it. */
  let windowOpen = () => true
  const secretsSeen: string[] = []
  const before = handlers()
  const restoreStderr: (() => void)[] = []

  const action = (contract: { name: string }) => {
    const found = plugin.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error('no such action')
    return found
  }
  /** Runs an action and parses its answer with the contract, as core does. */
  const call = async <C extends { name: string; output: z.ZodType }>(
    contract: C,
    input: object,
    ctx: PluginContext,
  ): Promise<z.output<C['output']>> =>
    contract.output.parse(await action(contract).run(input, ctx)) as z.output<C['output']>
  const start = async () => {
    const service = plugin.service
    if (service === null) throw new Error('no service')
    handle = await service.start(home.ctx, new AbortController().signal)
  }
  const turn = (name: 'on' | 'off') =>
    (
      client?.endpoints.require(2).commandsOf('onOff')[name] as (() => Promise<unknown>) | undefined
    )?.()
  const plugOn = () => client?.endpoints.require(2).stateOf('onOff').onOff as boolean | undefined
  /** Whether the saying's sensor (endpoint 3) is open, as the controller reads it. */
  const sensorOpen = () => {
    const closed = client?.endpoints.require(3).stateOf('booleanState').stateValue as
      boolean | undefined
    return closed === undefined ? undefined : !closed
  }
  const switchedEvents = () => home.emitted.filter((e) => e.topic === switched.topic)
  /** Presses Pair and pairs matter.js's controller by the QR; every code goes to secretsSeen. */
  const pairController = async () => {
    const opened = await call(pair, {}, home.ctx)
    const { code, qr } = opened.pairing ?? { code: '', qr: '' }
    const [data] = QrPairingCodeCodec.decode(qr)
    if (data === undefined) throw new Error('no QR data')
    secretsSeen.push(String(data.passcode), code, qr)
    const peers = controller?.peers
    if (peers === undefined) throw new Error('no controller')
    if (port === 0) throw new Error('the bridge reported no port')
    const peer = await peers.forDescriptor({
      addresses: [{ type: 'udp', ip: '::1', port }],
      D: data.discriminator,
    })
    await peer.commission({ passcode: data.passcode })
    return { peer, code }
  }

  beforeAll(async () => {
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = (chunk: string | Uint8Array) => {
      stderr.push(String(chunk))
      return true
    }
    restoreStderr.push(() => {
      process.stderr.write = write
    })
    for (const m of ['warn', 'error'] as const) {
      const original = console[m].bind(console)
      console[m] = (...args: unknown[]) => stderr.push(args.map(String).join(' '))
      restoreStderr.push(() => {
        console[m] = original
      })
    }
    home = fakeContext({ db, secrets, log: capture() })
    const { choices } = await call(addSwitch, { label: 'Switch A' }, home.ctx)
    switchId = choices[0]?.id ?? ''
    sayingId = (await call(addSaying, { label: 'Saying A' }, home.ctx)).choices[0]?.id ?? ''
    await start()
    // matter.js's own controller, its fabric kept in a secrets map of its own (the Echo's side).
    installSecretsStorage()
    homeFor('controller', { secrets: fakeContext().ctx.secrets, log: capture() })
    controller = await ServerNode.create(ServerNode.RootEndpoint.with(ControllerBehavior), {
      id: 'controller',
      network: { ipv4: false },
      commissioning: { enabled: false },
      controller: { adminFabricLabel: 'Example controller', ble: false },
    })
    await controller.start()
  }, 60_000)

  afterAll(async () => {
    await handle?.stop()
    await controller?.close()
    await Environment.default.close(MdnsService)
    for (const restore of restoreStderr) restore()
  }, 30_000)

  it('starts with no pairing window, and answers needs-setup with no code', async () => {
    const now = await call(status, {}, home.ctx)
    expect(now).toMatchObject({ state: 'needs-setup', controllers: 0, switches: 1 })
    expect(now.pairing).toBeUndefined()
    expect(windowOpen()).toBe(false)
    expect(await plugin.status?.(home.ctx)).toEqual({ state: 'needs-setup', step: PAIR_STEP })
  })

  it("opens a window only from Pair, for 15 minutes, and the hub's timer ends it", async () => {
    const opened = await call(pair, {}, home.ctx)
    expect(opened.pairing?.qr).toMatch(/^MT:/)
    // The QR's modules, dark on light: the finder pattern in the top left corner.
    expect(opened.pairing?.modules.slice(0, 4).map((r) => r.slice(0, 7))).toEqual([
      '1111111',
      '1000001',
      '1011101',
      '1011101',
    ])
    expect(windowOpen()).toBe(true)
    expect(timers.map((t) => t.ms)).toEqual([15 * 60_000])
    timers[0]?.run()
    await waitFor('matter.js to close the window', () => !windowOpen())
    expect((await call(status, {}, home.ctx)).pairing).toBeUndefined()
  })

  it('pairs a controller by the QR, then answers ready with no code', async () => {
    const { peer, code } = await pairController()
    client = peer
    const now = await call(status, {}, home.ctx)
    expect(now).toMatchObject({
      state: 'ready',
      controllers: 1,
      paired: [{ label: 'Example controller' }],
    })
    expect(now.pairing).toBeUndefined()
    expect(windowOpen()).toBe(false)
    expect(await plugin.status?.(home.ctx)).toEqual({ state: 'ready' })
    expect(home.raised.map((r) => r.alert)).toContain('echo.watch')
    expect(home.raised.every((r) => !r.message.text.includes(code))).toBe(true)
    expect(client.endpoints.require(0).stateOf('operationalCredentials').supportedFabrics).toBe(5)
    for (const f of Object.values(controller?.state.commissioning.fabrics ?? {})) {
      secretsSeen.push(String(f.fabricId))
    }
  })

  it('publishes echo.switched once when the controller turns a switch on', async () => {
    expect(client?.endpoints.require(2).stateOf('bridgedDeviceBasicInformation').uniqueId).toBe(
      switchId,
    )
    await turn('on')
    await waitFor('echo.switched', () => switchedEvents().length > 0)
    await new Promise((r) => setTimeout(r, 1_200))
    expect(switchedEvents()).toEqual([
      { topic: switched.topic, payload: { switchId, on: true, at: expect.any(String) as string } },
    ])
  })

  it('changes what the controller reads on echo.setSwitch, and publishes no echo.switched', async () => {
    await call(setSwitch, { switchId, on: false }, home.ctx)
    await waitFor('the controller to read off', () => plugOn() === false)
    await new Promise((r) => setTimeout(r, 1_200))
    expect(switchedEvents()).toHaveLength(1)
  })

  it("flips a saying's sensor open, then closed after 5 seconds on the portal's clock, as the controller reads it", async () => {
    expect(client?.endpoints.require(3).stateOf('bridgedDeviceBasicInformation').uniqueId).toBe(
      sayingId,
    )
    expect(sensorOpen()).toBe(false)
    expect(await call(say, { sayingId }, home.ctx)).toEqual({ said: true })
    await waitFor('the controller to read open', () => sensorOpen() === true)
    expect(closes.map((c) => c.ms)).toEqual([5_000])
    // Inside the 30 seconds: no flip, no event.
    expect(await call(say, { sayingId }, home.ctx)).toEqual({ said: false, retryInSeconds: 30 })
    expect(closes).toHaveLength(1)
    closes.shift()?.run()
    await waitFor('the controller to read closed', () => sensorOpen() === false)
    expect(home.emitted.filter((e) => e.topic === said.topic)).toEqual([
      {
        topic: said.topic,
        payload: { sayingId, at: home.ctx.now().toISOString() },
      },
    ])
  }, 30_000)

  it("keeps the hub's label when a controller writes one inside Matter (condition 2)", async () => {
    const eventsBefore = switchedEvents().length
    await client?.endpoints
      .require(2)
      .setStateOf('bridgedDeviceBasicInformation', { nodeLabel: 'Zorbulon' })
    // The write reached the bridge: its saved state holds the new label.
    await waitFor('the label in the state', () =>
      Buffer.from(secrets.get(STATE_SECRET) ?? '', 'base64')
        .toString('utf8')
        .includes('Zorbulon'),
    )
    const listed = await call(switches, {}, home.ctx)
    expect(listed.choices).toEqual([{ id: switchId, label: 'Switch A' }])
    expect(switchedEvents()).toHaveLength(eventsBefore)
    expect(logged.join('\n')).not.toContain('Zorbulon')
  }, 30_000)

  it('alerts the owner when a controller opens a window the hub did not open, with no code (condition 6)', async () => {
    const alerts = () =>
      home.raised.filter((r) => r.message.text.includes('opened a pairing window'))
    // The owner's own windows (Pair, above) raised none.
    expect(alerts()).toHaveLength(0)
    const codes = await client?.openEnhancedCommissioningWindow(Seconds(180))
    if (codes === undefined) throw new Error('no window')
    secretsSeen.push(String(codes.passcode), codes.manualPairingCode, codes.qrPairingCode)
    await waitFor('the window alert', () => alerts().length > 0)
    expect(windowOpen()).toBe(true)
    expect((await call(status, {}, home.ctx)).pairing).toBeUndefined()
    for (const r of alerts()) {
      expect(r.alert).toBe('echo.watch')
      expect(r.message.text).not.toContain(codes.manualPairingCode)
    }
  }, 30_000)

  it('stops, frees its port, and comes back paired from the same secrets, the saying closed', async () => {
    // A stop inside a saying's 5 seconds closes it at once and leaves no timer behind.
    const later = fakeContext({
      db,
      secrets,
      log: capture(),
      now: new Date(home.ctx.now().getTime() + 60_000),
    }).ctx
    expect(await call(say, { sayingId }, later)).toEqual({ said: true })
    await waitFor('the controller to read open', () => sensorOpen() === true)
    await handle?.stop()
    handle = undefined
    expect(closes).toEqual([])
    expect(secrets.get(STATE_SECRET)).toMatch(/^[A-Za-z0-9+/]+=*$/)
    // Nothing listens on the port the bridge used: a test binding it succeeds.
    await new Promise<void>((resolve, reject) => {
      const socket = createSocket({ type: 'udp6', reuseAddr: false })
      socket.once('error', reject)
      socket.bind(port, '::', () => {
        socket.close(() => {
          resolve()
        })
      })
    })
    await start()
    expect((await call(status, {}, home.ctx)).state).toBe('ready')
    expect(windowOpen()).toBe(false)
    await turn('on')
    await waitFor('a second echo.switched', () => switchedEvents().length === 2, 60_000)
    expect(controller?.peers.commissioned.length).toBe(1)
    await waitFor('the controller to read the saying closed', () => sensorOpen() === false)
  }, 90_000)

  it('forgets the pairing: the state goes, and status is needs-setup again with no window', async () => {
    const stored = secrets.get(STATE_SECRET)
    const now = await call(forgetPairing, {}, home.ctx)
    expect(now).toMatchObject({ state: 'needs-setup', controllers: 0 })
    expect(now.pairing).toBeUndefined()
    expect(windowOpen()).toBe(false)
    expect(secrets.get(STATE_SECRET)).not.toBe(stored)
    expect(await plugin.status?.(home.ctx)).toEqual({ state: 'needs-setup', step: PAIR_STEP })
  }, 30_000)

  it('keeps the window closed after the last controller leaves (condition 4)', async () => {
    const { peer } = await pairController()
    expect((await call(status, {}, home.ctx)).controllers).toBe(1)
    await peer.decommission()
    await waitFor(
      'no controller on the bridge',
      async () => (await call(status, {}, home.ctx)).controllers === 0,
    )
    // matter.js would open a window by itself once its reset is done: watch for one.
    for (const until = Date.now() + 5_000; Date.now() < until;) {
      expect(windowOpen()).toBe(false)
      await new Promise((r) => setTimeout(r, 25))
    }
    const now = await call(status, {}, home.ctx)
    expect(now).toMatchObject({ state: 'needs-setup', controllers: 0 })
    expect(now.pairing).toBeUndefined()
  }, 60_000)

  it('leaves no code, passcode or fabric id in its log or on stderr, and holds no TCP or IPv4 socket', () => {
    const text = [...logged, ...stderr].join('\n')
    for (const secret of secretsSeen) expect(secret.length > 0 && text.includes(secret)).toBe(false)
    expect(text).not.toContain('Saying A')
    expect([...ours('TCP'), ...ours('TCPv6')].filter((l) => l.includes('LISTENING'))).toEqual([])
    expect(
      ours('UDP').filter(
        (l) =>
          /^UDP \d+\.\d+\.\d+\.\d+:(5353|\d+) /.test(l) &&
          (l.includes(`:${String(port)} `) || l.includes(':5353 ')),
      ),
    ).toEqual([])
    expect(handlers()).toEqual(before)
    expect(existsSync(join(process.env.APPDATA ?? '/nonexistent', 'matter'))).toBe(false)
    // Three synchronous netstat runs: on a busy runner they outlast the 5 s default.
  }, 30_000)

  it('reports failing with the cause when its port is in use (condition 12)', async () => {
    await handle?.stop()
    handle = undefined
    // v6-only, as matter.js binds its own: the same port twice is refused.
    const blocker = createSocket({ type: 'udp6', ipv6Only: true, reuseAddr: false })
    await new Promise<void>((resolve, reject) => {
      blocker.once('error', reject)
      blocker.bind(0, '::', () => {
        resolve()
      })
    })
    const taken = blocker.address().port
    try {
      const other = echoPlugin({ port: taken, releaseMdns: false })
      const { ctx } = fakeContext({ db: testDb(other.migrations), log: capture() })
      const cause = `Port ${String(taken)} is in use.`
      await expect(other.service?.start(ctx, new AbortController().signal)).rejects.toMatchObject({
        code: 'port_in_use',
        message: cause,
      })
      expect(await other.status?.(ctx)).toEqual({ state: 'failing', cause })
    } finally {
      blocker.close()
    }
  }, 30_000)

  it('closes the node and matter.js mDNS on a real stop: nothing of this process on 5353 or its port', async () => {
    await controller?.close()
    controller = undefined
    let ownPort = 0
    const own = echoPlugin({
      port: 0,
      onStarted: (info) => {
        ownPort = info.port
      },
    })
    const { ctx } = fakeContext({ db: testDb(own.migrations), log: capture() })
    const started = await own.service?.start(ctx, new AbortController().signal)
    try {
      expect(ours('UDPv6', ownPort).length > 0 || process.platform !== 'win32').toBe(true)
    } finally {
      // Closed whatever the check said, so a failure leaves no socket behind for the next test.
      await started?.stop()
    }
    expect([...ours('UDP', 5353), ...ours('UDPv6', 5353)]).toEqual([])
    expect(ours('UDPv6', ownPort)).toEqual([])
  }, 30_000)

  it('starts a saying closed after a crash inside its 5 seconds: no sensor state is saved (decision 2 of #494)', async () => {
    const kept = new Map<string, string>()
    const { ctx } = fakeContext({ secrets: kept, log: capture() })
    const row = { id: 'sy-aaaaaaaa', label: 'Saying A' }
    const opts = {
      secrets: ctx.secrets,
      log: ctx.log,
      switches: [],
      sayings: [row],
      onSwitched: () => undefined,
      onChange: () => undefined,
      onWatch: () => undefined,
      port: 0,
    }
    const first = await Bridge.start(opts)
    let crashed: string
    try {
      await first.setSaying(row.id, true)
      expect(first.sayingOpen(row.id)).toBe(true)
      // What a crash now would leave: the state as last written, with the sensor open.
      await openDrivers.get('echo-bridge')?.flush()
      crashed = kept.get(STATE_SECRET) ?? ''
      const keys = Object.keys(unwrap(crashed))
      expect(keys).toContain(`root.parts.aggregator.parts.${row.id}`)
      expect(keys.some((k) => k.includes('booleanState'))).toBe(false)
    } finally {
      await first.stop()
    }
    kept.set(STATE_SECRET, crashed)
    const second = await Bridge.start(opts)
    try {
      expect(second.sayingOpen(row.id)).toBe(false)
    } finally {
      await second.stop()
    }
  }, 30_000)
})
