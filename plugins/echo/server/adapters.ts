// The network adapters the Echo bridge can be pinned to (ADR-0034 decision 9, condition 13): the
// ones with an IPv6 link-local address, as matter.js's mDNS joins its group on each. No matter.js
// import here, so the portal lists them while its bridge is off. An adapter's name and addresses
// are the machine's own: never in a log, only counts.
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'

export type Adapters = NodeJS.Dict<NetworkInterfaceInfo[]>

/** The most adapters the portal lists. */
export const MAX_ADAPTERS = 32
/** The longest adapter name the portal keeps. */
export const MAX_ADAPTER_NAME = 256

const linkLocalOf = (infos: readonly NetworkInterfaceInfo[] = []) =>
  infos.find((i) => i.family === 'IPv6' && !i.internal && /^fe80:/i.test(i.address))

/** The adapters with an IPv6 link-local address, by name, sorted. */
export function linkLocalAdapters(adapters: Adapters = networkInterfaces()): string[] {
  return Object.entries(adapters)
    .filter(([name, infos]) => name.length <= MAX_ADAPTER_NAME && linkLocalOf(infos) !== undefined)
    .map(([name]) => name)
    .sort()
    .slice(0, MAX_ADAPTERS)
}

/** Where a pinned bridge listens: mDNS on the adapter, the Matter socket on its link-local address. */
export interface Pin {
  name: string
  /** The adapter's link-local address, the one the advert publishes. */
  linkLocal: string
  /**
   * The adapter's zone, as Node writes it after a link-local sender's address ("%12"): the
   * index on Windows, the name elsewhere (matter.js's own rule, NodeJsNetwork).
   */
  zone: string
  /** The Matter socket's address: the link-local one with its zone. */
  address: string
}

/**
 * The pin for an adapter by name; null when it isn't there, has no link-local address or no
 * zone. A caller with a saved pin treats null as "missing", never as every adapter.
 */
export function pinOf(
  name: string,
  adapters: Adapters = networkInterfaces(),
  platform: NodeJS.Platform = process.platform,
): Pin | null {
  if (name.length > MAX_ADAPTER_NAME || !Object.hasOwn(adapters, name)) return null
  const info = linkLocalOf(adapters[name])
  if (info === undefined) return null
  const linkLocal = info.address.split('%')[0] ?? info.address
  const index = info.scopeid ?? 0
  const zone = platform === 'win32' ? (index > 0 ? String(index) : '') : name
  if (zone === '') return null
  return { name, linkLocal, zone, address: `${linkLocal}%${zone}` }
}
