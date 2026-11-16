// Pinning the Echo bridge to one network adapter (ADR-0034 decision 9, condition 13), with fake
// adapters and a fake network: no real socket opens. The portal's own setting too: the pick, the
// restart on change, a pinned adapter gone. Invented adapter names, link-local
// addresses with "db8" in them, and prefixes from the documentation range 2001:db8::/32 only.
import '../server/matter-env.ts'

import type { UdpSocket, UdpSocketOptions } from '@matter/main'
import type { PluginContext, PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import type { NetworkInterfaceInfo } from 'node:os'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { setAdapter, status } from '../contract.ts'
import { linkLocalAdapters, pinOf, type Adapters } from '../server/adapters.ts'
import { Bridge } from '../server/bridge.ts'
import { echoPlugin, MISSING_STEP } from '../server/index.ts'
import { MDNS_PORT, OnLinkNetwork } from '../server/network.ts'

const v6 = (address: string, scopeid: number, mac: string): NetworkInterfaceInfo => ({
  address,
  netmask: 'ffff:ffff:ffff:ffff::',
  family: 'IPv6',
  mac,
  internal: false,
  cidr: `${address}/64`,
  scopeid,
})
const ONE = 'Example Adapter 1'
const TWO = 'Example Adapter 2'
/** Two adapters with a link-local address and a prefix each, and one with IPv4 only. */
const ADAPTERS: Adapters = {
  [ONE]: [v6('fe80::db8:1', 7, '02:00:00:00:00:01'), v6('2001:db8:1::10', 0, '02:00:00:00:00:01')],
  [TWO]: [v6('fe80::db8:2', 9, '02:00:00:00:00:02'), v6('2001:db8:2::10', 0, '02:00:00:00:00:02')],
  'Example Adapter 3': [
    {
      address: '192.0.2.10',
      netmask: '255.255.255.0',
      family: 'IPv4',
      mac: '02:00:00:00:00:03',
      internal: false,
      cidr: '192.0.2.10/24',
    },
  ],
}

/** Sockets that bind nothing: each one's options, and how many Matter sockets are open at most. */
function fakeSockets() {
  const made: UdpSocketOptions[] = []
  const listeners: UdpSocket.Callback[] = []
  const matter = { open: 0, most: 0 }
  let next = 40_000
  const make = (options: UdpSocketOptions): Promise<UdpSocket> => {
    made.push(options)
    const isMatter = options.listeningPort !== MDNS_PORT
    if (isMatter) matter.most = Math.max(matter.most, ++matter.open)
    const port = options.listeningPort ?? next++
    let closed = false
    return Promise.resolve({
      maxPayloadSize: 1280,
      addMembership: () => undefined,
      dropMembership: () => undefined,
      onData: (listener: UdpSocket.Callback) => {
        listeners.push(listener)
        return { close: () => Promise.resolve() }
      },
      send: () => Promise.resolve(),
      close: () => {
        if (isMatter && !closed) matter.open--
        closed = true
        return Promise.resolve()
      },
      get port() {
        return port
      },
      supports: () => true,
    })
  }
  return { made, listeners, matter, make }
}

const logged: string[] = []
const line = (a: unknown, b?: unknown) => {
  logged.push(`${JSON.stringify(a)} ${String(b)}`)
}
const log: PluginLogger = { debug: () => undefined, info: line, warn: line, error: line }

describe('pinning the bridge to an adapter', () => {
  it('lists the adapters with a link-local address, and pins one by its zone', () => {
    expect(linkLocalAdapters(ADAPTERS)).toEqual([ONE, TWO])
    expect(pinOf(ONE, ADAPTERS, 'win32')).toEqual({
      name: ONE,
      linkLocal: 'fe80::db8:1',
      zone: '7',
      address: 'fe80::db8:1%7',
    })
    expect(pinOf(ONE, ADAPTERS, 'linux')?.address).toBe(`fe80::db8:1%${ONE}`)
    // No link-local address, no adapter, no zone, or a name that isn't an adapter's own.
    expect(pinOf('Example Adapter 3', ADAPTERS)).toBeNull()
    expect(pinOf('Zorbulon', ADAPTERS)).toBeNull()
    expect(pinOf(ONE, { [ONE]: [v6('fe80::db8:1', 0, '02:00:00:00:00:01')] }, 'win32')).toBeNull()
    expect(pinOf('__proto__', ADAPTERS)).toBeNull()
  })

  it('binds every socket to the pinned adapter, and counts only its link and prefix as on-link', async () => {
    const pin = pinOf(ONE, ADAPTERS)
    if (pin === null) throw new Error('no pin')
    const sockets = fakeSockets()
    const net = new OnLinkNetwork({ pin, adapters: () => ADAPTERS, socket: sockets.make })
    const matter = await net.createUdpSocket({ type: 'udp6', listeningPort: 5540 })
    const mdns = await net.createUdpSocket({
      type: 'udp6',
      listeningPort: MDNS_PORT,
      reuseAddress: true,
    })
    expect(sockets.made).toEqual([
      { type: 'udp6', listeningPort: 5540, listeningAddress: pin.address, netInterface: ONE },
      { type: 'udp6', listeningPort: MDNS_PORT, reuseAddress: true, netInterface: ONE },
    ])
    // Both sockets, mDNS's too: matter.js's own off-link drop doesn't fire once it's pinned.
    const heard: string[] = []
    for (const socket of [matter, mdns]) socket.onData((_i, address) => heard.push(address))
    const own = `fe80::db8:99%${pin.zone}`
    const senders = ['2001:db8:1::99', '2001:db8:2::99', own, 'fe80::db8:98%99', 'fe80::db8:97']
    for (const listener of sockets.listeners) {
      for (const sender of senders) listener(ONE, sender, 5540, new Uint8Array(1))
    }
    expect(heard).toEqual(['2001:db8:1::99', own, '2001:db8:1::99', own])
    expect(net.dropped).toBe(6)
    // The advert publishes the address the Matter socket is bound to, and no other adapter.
    expect(net.getIpMac(ONE)).toEqual({ mac: '02:00:00:00:00:01', ipV4: [], ipV6: ['fe80::db8:1'] })
    expect(net.getIpMac(TWO)).toBeUndefined()
  })

  it('starts the bridge with every socket on the pinned adapter, and on every adapter unpinned', async () => {
    for (const pin of [pinOf(ONE, ADAPTERS), null]) {
      const sockets = fakeSockets()
      const bridge = await Bridge.start({
        secrets: fakeContext().ctx.secrets,
        log,
        switches: [],
        onSwitched: () => undefined,
        onChange: () => undefined,
        onWatch: () => undefined,
        port: 0,
        pin,
        adapters: () => ADAPTERS,
        socket: sockets.make,
      })
      try {
        const mdns = sockets.made.filter((o) => o.listeningPort === MDNS_PORT)
        const matter = sockets.made.filter((o) => o.listeningPort !== MDNS_PORT)
        expect(mdns.length > 0 && matter.length > 0).toBe(true)
        expect(mdns.every((o) => o.netInterface === pin?.name)).toBe(true)
        expect(matter.every((o) => o.listeningAddress === pin?.address)).toBe(true)
      } finally {
        await bridge.stop()
      }
      expect(sockets.matter.open).toBe(0)
    }
    // Counts only: no adapter's name or address in any line.
    expect(logged.join('\n')).not.toMatch(/Example Adapter|fe80|2001:db8/)
  }, 60_000)

  describe('the portal', () => {
    let adapters: Adapters = ADAPTERS
    const sockets = fakeSockets()
    const plugin = echoPlugin({
      port: 0,
      adapters: () => adapters,
      socket: sockets.make,
    })
    const { ctx } = fakeContext({ db: testDb(plugin.migrations), log })
    const call = async <C extends { name: string; output: z.ZodType }>(
      contract: C,
      input: object,
      on: PluginContext = ctx,
    ): Promise<z.output<C['output']>> => {
      const found = plugin.actions.find((a) => a.contract.name === contract.name)
      if (found === undefined) throw new Error('no such action')
      return contract.output.parse(await found.run(input, on)) as z.output<C['output']>
    }
    const start = () => plugin.service?.start(ctx, new AbortController().signal)

    it("saves the owner's pick, refuses an adapter it can't pin, and binds the bridge to the pick", async () => {
      await expect(call(setAdapter, { adapter: 'Example Adapter 3' })).rejects.toMatchObject({
        code: 'unknown_adapter',
      })
      const picked = await call(setAdapter, { adapter: ONE })
      expect(picked.network).toEqual({ adapters: [ONE, TWO], pinned: ONE, missing: false })
      // A pick made while core's start runs waits for it: never two bridges at once.
      const starting = start()
      const during = call(setAdapter, { adapter: ONE })
      const handle = await starting
      await during
      try {
        const address = pinOf(ONE, adapters)?.address
        const mdns = sockets.made.filter((o) => o.listeningPort === MDNS_PORT)
        const others = sockets.made.filter((o) => o.listeningPort !== MDNS_PORT)
        expect(others).toHaveLength(2)
        expect(sockets.matter).toEqual({ open: 1, most: 1 })
        expect(mdns.length > 0 && mdns.every((o) => o.netInterface === ONE)).toBe(true)
        expect(others.every((o) => o.listeningAddress === address)).toBe(true)

        // Two picks at once: two restarts, one at a time, each closing the old Matter socket
        // before the new one binds; the last pick (every adapter) is what runs.
        sockets.made.length = 0
        const [, last] = await Promise.all([
          call(setAdapter, { adapter: TWO }),
          call(setAdapter, { adapter: null }),
        ])
        expect(last.network.pinned).toBeNull()
        const matterSockets = sockets.made.filter((o) => o.listeningPort !== MDNS_PORT)
        expect(matterSockets).toHaveLength(2)
        expect(sockets.matter).toEqual({ open: 1, most: 1 })
        expect(matterSockets.at(-1)?.listeningAddress).toBeUndefined()
      } finally {
        await handle?.stop()
      }
      expect(sockets.matter.open).toBe(0)
    }, 60_000)

    it('keeps the bridge stopped while the pinned adapter is gone, never on every adapter', async () => {
      await call(setAdapter, { adapter: TWO })
      adapters = { [ONE]: ADAPTERS[ONE] }
      sockets.made.length = 0
      logged.length = 0
      const handle = await start()
      const matterSockets = () => sockets.made.filter((o) => o.listeningPort !== MDNS_PORT)
      try {
        expect(sockets.made).toEqual([])
        const now = await call(status, {})
        expect(now).toMatchObject({ state: 'stopped', network: { pinned: TWO, missing: true } })
        expect(await plugin.status?.(ctx)).toEqual({ state: 'needs-setup', step: MISSING_STEP })
        // It comes back: still stopped and missing until the owner tries again, then pinned.
        adapters = ADAPTERS
        expect((await call(status, {})).network.missing).toBe(true)
        const again = await call(setAdapter, { adapter: TWO })
        expect(again).toMatchObject({ state: 'needs-setup', network: { missing: false } })
        const address = pinOf(TWO, adapters)?.address
        expect(matterSockets().every((o) => o.listeningAddress === address)).toBe(true)
        // Unpinning goes back to every adapter.
        await call(setAdapter, { adapter: null })
        expect(matterSockets().at(-1)?.listeningAddress).toBeUndefined()
        expect(logged.some((l) => l.includes('pinned adapter missing'))).toBe(true)
        // Counts only: no adapter's name or address in any line.
        expect(logged.join('\n')).not.toMatch(/Example Adapter|fe80|2001:db8/)
      } finally {
        await handle?.stop()
      }
    }, 60_000)
  })
})
