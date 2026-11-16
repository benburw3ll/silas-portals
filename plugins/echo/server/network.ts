// On-link senders only (ADR-0034 decision 4, condition 13). matter.js's Matter socket accepts any
// sender on every IPv6 address of every adapter, VPNs included; its mDNS socket already drops
// off-link ones. This network wraps every socket but mDNS's, and drops a datagram unless its
// sender is this machine, link-local, or inside one of the adapters' own IPv6 prefixes. Pinning
// an adapter (decision 9) binds every socket to it. Import "./matter-env.ts" before this module.
import { NodeJsNetwork } from '@matter/nodejs'
import type {
  NetworkInterface,
  NetworkInterfaceDetails,
  UdpSocket,
  UdpSocketOptions,
} from '@matter/main'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import type { Adapters, Pin } from './adapters.ts'

/** mDNS's port: its socket drops off-link senders by itself. */
export const MDNS_PORT = 5353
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

/** What the network takes: the pin, and the tests' fake adapters and sockets. */
export interface OnLinkOptions {
  /** The adapter the bridge is pinned to; null or left out for every adapter. */
  pin?: Pin | null
  /** Reads the adapters: os.networkInterfaces() unless a test gives fake ones. */
  adapters?: () => Adapters
  /** Makes a socket from its final options: matter.js's Node socket unless a test gives a fake. */
  socket?: (options: UdpSocketOptions) => Promise<UdpSocket>
}

/**
 * matter.js's Node network, with every socket but mDNS's on-link only. Pinned (decision 9), every
 * socket is the pinned adapter's: mDNS's on that adapter, the Matter socket bound to its
 * link-local address, the advert publishing that address alone, and on-link meaning that
 * adapter's prefixes only.
 */
export class OnLinkNetwork extends NodeJsNetwork {
  /** Datagrams dropped since the bridge started: off-link senders. */
  dropped = 0
  readonly #pin: Pin | null
  readonly #read: () => Adapters
  readonly #make: ((options: UdpSocketOptions) => Promise<UdpSocket>) | undefined
  #adapters: { at: number; list: Adapters } | null = null

  constructor(options: OnLinkOptions = {}) {
    super()
    this.#pin = options.pin ?? null
    this.#read = options.adapters ?? (() => networkInterfaces())
    this.#make = options.socket
  }

  /** The adapters (the pinned one only), read again at most every ADAPTERS_EVERY_MS. */
  #adaptersNow(): NodeJS.Dict<NetworkInterfaceInfo[]> {
    const now = Date.now()
    if (this.#adapters === null || now - this.#adapters.at >= ADAPTERS_EVERY_MS) {
      this.#adapters = { at: now, list: this.#read() }
    }
    const all = this.#adapters.list
    return this.#pin === null ? all : { [this.#pin.name]: all[this.#pin.name] }
  }

  /** A socket's options, pinned: mDNS's on the adapter, every other on its link-local address. */
  bound(options: UdpSocketOptions): UdpSocketOptions {
    const pin = this.#pin
    if (pin === null) return options
    if (options.listeningPort === MDNS_PORT) return { ...options, netInterface: pin.name }
    return { ...options, listeningAddress: pin.address, netInterface: pin.name }
  }

  override async createUdpSocket(options: UdpSocketOptions): Promise<UdpSocket> {
    const bound = this.bound(options)
    const socket =
      this.#make === undefined ? await super.createUdpSocket(bound) : await this.#make(bound)
    if (bound.listeningPort === MDNS_PORT) return socket
    return onLinkOnly(
      socket,
      () => {
        this.dropped++
      },
      (sender) => isOnLink(sender, this.#adaptersNow()),
    )
  }

  override getNetInterfaces(configuration?: NetworkInterface[]): NetworkInterface[] {
    const all = super.getNetInterfaces(configuration)
    const pin = this.#pin
    return pin === null ? all : all.filter((i) => i.name === pin.name)
  }

  /** Pinned, the advert publishes the address the Matter socket is bound to, and nothing else. */
  override getIpMac(name: string): NetworkInterfaceDetails | undefined {
    const pin = this.#pin
    if (pin === null) return super.getIpMac(name)
    if (name !== pin.name) return undefined
    const mac = this.#adaptersNow()[name]?.[0]?.mac ?? '00:00:00:00:00:00'
    return { mac, ipV4: [], ipV6: [pin.linkLocal] }
  }
}
