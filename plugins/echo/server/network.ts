// On-link senders only (ADR-0034 decision 4, condition 13). matter.js's Matter socket accepts any
// sender on every IPv6 address of every adapter, VPNs included; its mDNS socket already drops
// off-link ones. This network wraps every socket but mDNS's, and drops a datagram unless its
// sender is this machine, link-local, or inside one of the adapters' own IPv6 prefixes. Import
// "./matter-env.ts" before this module.
import { NodeJsNetwork } from '@matter/nodejs'
import type { UdpSocket, UdpSocketOptions } from '@matter/main'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'

/** mDNS's port: its socket drops off-link senders by itself. */
const MDNS_PORT = 5353
/** How long the adapters' prefixes are kept before they are read again. */
const ADAPTERS_EVERY_MS = 10_000

/** An IPv6 address as a 128-bit number, or null when it isn't one. */
export function ipv6Bits(address: string): bigint | null {
  const bare = address.split('%')[0] ?? ''
  if (!bare.includes(':') || bare.includes('.')) return null
  const [head = '', tail = '', ...rest] = bare.split('::')
  if (rest.length > 0) return null
  const groups = (part: string) => (part === '' ? [] : part.split(':'))
  const left = groups(head)
  const right = groups(tail)
  const fill = bare.includes('::') ? 8 - left.length - right.length : 0
  const all = [...left, ...Array<string>(fill).fill('0'), ...right]
  if (all.length !== 8 || fill < 0) return null
  let bits = 0n
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null
    bits = (bits << 16n) | BigInt(Number.parseInt(g, 16))
  }
  return bits
}

const LINK_LOCAL = ipv6Bits('fe80::') ?? 0n
const LOOPBACK = 1n

/** Whether a sender is on-link: this machine, link-local, or in one of the adapters' prefixes. */
export function isOnLink(
  sender: string,
  adapters: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): boolean {
  const bits = ipv6Bits(sender)
  if (bits === null) return false
  if (bits === LOOPBACK || bits >> 118n === LINK_LOCAL >> 118n) return true
  for (const infos of Object.values(adapters)) {
    for (const info of infos ?? []) {
      if (info.family !== 'IPv6' || info.cidr === null) continue
      const own = ipv6Bits(info.address)
      const prefix = Number(info.cidr.split('/')[1])
      if (own === null || !Number.isInteger(prefix) || prefix < 1 || prefix > 128) continue
      const shift = BigInt(128 - prefix)
      if (own >> shift === bits >> shift) return true
    }
  }
  return false
}

/** A socket whose listeners see only on-link senders; `dropped` counts the rest. */
export function onLinkOnly(socket: UdpSocket, onDrop: () => void, onLink = isOnLink): UdpSocket {
  const listen = socket.onData.bind(socket)
  socket.onData = (listener) =>
    listen((netInterface, address, port, data) => {
      if (onLink(address)) listener(netInterface, address, port, data)
      else onDrop()
    })
  return socket
}

/** matter.js's Node network, with every socket but mDNS's on-link only. */
export class OnLinkNetwork extends NodeJsNetwork {
  /** Datagrams dropped since the bridge started: off-link senders. */
  dropped = 0
  #adapters: { at: number; list: NodeJS.Dict<NetworkInterfaceInfo[]> } | null = null

  /** The adapters, read again at most every ADAPTERS_EVERY_MS: a flood costs no system call. */
  #adaptersNow(): NodeJS.Dict<NetworkInterfaceInfo[]> {
    const now = Date.now()
    if (this.#adapters === null || now - this.#adapters.at >= ADAPTERS_EVERY_MS) {
      this.#adapters = { at: now, list: networkInterfaces() }
    }
    return this.#adapters.list
  }

  override async createUdpSocket(options: UdpSocketOptions): Promise<UdpSocket> {
    const socket = await super.createUdpSocket(options)
    if (options.listeningPort === MDNS_PORT) return socket
    return onLinkOnly(
      socket,
      () => {
        this.dropped++
      },
      (sender) => isOnLink(sender, this.#adaptersNow()),
    )
  }
}
