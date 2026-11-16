// Pinning the Echo bridge to one network adapter (ADR-0034 decision 9, condition 13), with fake
// adapters and a fake network: no real socket opens. Invented adapter names, link-local
// addresses with "db8" in them, and prefixes from the documentation range 2001:db8::/32 only.
import '../server/matter-env.ts'

import type { UdpSocket, UdpSocketOptions } from '@matter/main'
import type { PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import type { NetworkInterfaceInfo } from 'node:os'
import { describe, expect, it } from 'vitest'
import { linkLocalAdapters, pinOf, type Adapters } from '../server/adapters.ts'
import { Bridge } from '../server/bridge.ts'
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
      address: 'fe80::db8:1%7',
    })
    expect(pinOf(ONE, ADAPTERS, 'linux')?.address).toBe(`fe80::db8:1%${ONE}`)
    expect(pinOf('Example Adapter 3', ADAPTERS)).toBeNull()
    expect(pinOf('Zorbulon', ADAPTERS)).toBeNull()
  })

  it('binds every socket to the pinned adapter, and counts only its prefix as on-link', async () => {
    const pin = pinOf(ONE, ADAPTERS)
    const sockets = fakeSockets()
    const net = new OnLinkNetwork({ pin, adapters: () => ADAPTERS, socket: sockets.make })
    const matter = await net.createUdpSocket({ type: 'udp6', listeningPort: 5540 })
    await net.createUdpSocket({ type: 'udp6', listeningPort: MDNS_PORT, reuseAddress: true })
    expect(sockets.made).toEqual([
      { type: 'udp6', listeningPort: 5540, listeningAddress: pin?.address, netInterface: ONE },
      { type: 'udp6', listeningPort: MDNS_PORT, reuseAddress: true, netInterface: ONE },
    ])
    const heard: string[] = []
    matter.onData((_netInterface, address) => heard.push(address))
    for (const sender of ['2001:db8:1::99', '2001:db8:2::99', 'fe80::db8:99']) {
      sockets.listeners[0]?.(ONE, sender, 5540, new Uint8Array(1))
    }
    expect(heard).toEqual(['2001:db8:1::99', 'fe80::db8:99'])
    expect(net.dropped).toBe(1)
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
        network: new OnLinkNetwork({ pin, adapters: () => ADAPTERS, socket: sockets.make }),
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
  }, 60_000)
})
