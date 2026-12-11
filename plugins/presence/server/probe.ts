// The probe (#508): which named devices answer on the home network now. Windows, as the owner's
// user, no admin rights, no driver, no service. It pings each device's stored address once (the
// answer doesn't matter: asking makes Windows resolve the hardware address, which a sleeping phone
// still answers), then reads the ARP table with `arp -a` and looks up the named hardware addresses
// only. Every other entry is dropped as it is read: never stored, logged or returned (ADR-0036
// decision 3). Both programs run from System32 with an argument array, never through a shell,
// and an address reaches a command line only after it reads as a plain IPv4 address.
//
// The sweep (O46, ADR-0087 decision 3): when a named device moved to a new address, or for the
// owner's search, it makes every address of the hub's own IPv4 network answer once: one UDP
// socket sends an empty datagram to each (port 9, discard), which makes Windows resolve its
// hardware address, then one `arp -a` reads that network's table. The hub's own network only,
// never wider than its /24 (254 addresses); no process per address, no shell, no admin rights.
// What it reads stays in memory: the check keeps the named devices and drops the rest at once.
import { execFile } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { MAX_NAMED_DEVICES } from '../contract.ts'

/** One named device, from the secret `presence.devices`: its id, hardware address and address. */
export interface Device {
  readonly id: string
  /** Lowercase, "-" between the pairs: "02-00-5e-00-53-01". */
  readonly mac: string
  /** A plain IPv4 address, or null when none is stored. */
  readonly ip: string | null
}

/** One device on the hub's own network, as the PC's table holds it. In memory only, never kept. */
export interface Neighbour {
  /** Lowercase, "-" between the pairs. */
  readonly mac: string
  readonly ip: string
}

/** Sees which named devices answer now. Tests pass a fake. */
export interface Probe {
  /** The ids of the named devices seen. Throws a ProbeError when it can't look. */
  look(devices: readonly Device[], signal: AbortSignal): Promise<string[]>
  /**
   * Makes every address of the hub's own network answer once, then reads that network's table:
   * each device there, in memory only, the hub's own, broadcast and multicast entries left out.
   * Empty when the hub is on no such network. A probe without one never sweeps. Throws a
   * ProbeError when it can't look. `prefer`: the named devices' stored addresses; an adapter
   * whose /24 holds one is the home network, ahead of any other (hubNetwork).
   */
  sweep?(signal: AbortSignal, prefer?: readonly string[]): Promise<Neighbour[]>
}

/** The probe couldn't look. Its message names no address or command line. */
export class ProbeError extends Error {
  override name = 'ProbeError'
}

const OCTET = '(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
/** A plain IPv4 address: four decimal octets, no leading zeros, nothing else. */
export const IPV4 = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`)
/** Six hex pairs joined by "-" or ":", the same one throughout. */
const MAC = /^[0-9a-f]{2}([-:])[0-9a-f]{2}(?:\1[0-9a-f]{2}){4}$/i
/** A short id: letters, digits, spaces, "-" and "_", 1 to 32, starting and ending with one. */
const DEVICE_ID = /^[A-Za-z0-9](?:[A-Za-z0-9 _-]{0,30}[A-Za-z0-9])?$/
/** A hardware address no device has: an empty or a broadcast entry. */
const NO_DEVICE = new Set(['00-00-00-00-00-00', 'ff-ff-ff-ff-ff-ff'])

const normalMac = (mac: string): string => mac.toLowerCase().replaceAll(':', '-')

const Stored = z
  .array(
    z.strictObject({
      // The id lands in a table and a log: never one that is a hardware address itself.
      id: z
        .string()
        .regex(DEVICE_ID)
        .refine((id) => !/^[0-9a-f]{12}$/i.test(id.replaceAll(/[-_ ]/g, ''))),
      mac: z
        .string()
        .regex(MAC)
        .refine((m) => !NO_DEVICE.has(normalMac(m))),
      ip: z.string().regex(IPV4).optional(),
    }),
  )
  .min(1)
  .max(MAX_NAMED_DEVICES)

/**
 * The devices in the secret's text, checked, with hardware addresses normalised; null when it
 * doesn't read as a list of 1 to 8 devices with unique ids and hardware addresses. It never says
 * why, since the text is the owner's addresses.
 */
export function parseDevices(text: string | null): Device[] | null {
  if (text === null) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = Stored.safeParse(raw)
  if (!parsed.success) return null
  const devices = parsed.data.map((d) => ({ id: d.id, mac: normalMac(d.mac), ip: d.ip ?? null }))
  const unique = (values: string[]) => new Set(values).size === values.length
  if (!unique(devices.map((d) => d.id)) || !unique(devices.map((d) => d.mac))) return null
  return devices
}

/** The devices' text for the secret, in its own format: what `parseDevices` reads back. */
export function devicesText(devices: readonly Device[]): string {
  return JSON.stringify(
    devices.map((d) =>
      d.ip === null ? { id: d.id, mac: d.mac } : { id: d.id, mac: d.mac, ip: d.ip },
    ),
  )
}

/** An `arp -a` line's address and hardware address; the type column and headers don't matter. */
const ARP_LINE = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-f]{2}(?:[-:][0-9a-f]{2}){5})\s/i

/**
 * The ids of the named devices whose hardware address is in the table text. A line about any
 * other device is dropped where it is read.
 */
export function seenIn(table: string, devices: readonly Device[]): string[] {
  const named = new Map(devices.map((d) => [d.mac, d.id]))
  const seen = new Set<string>()
  for (const line of table.split(/\r?\n/)) {
    const mac = ARP_LINE.exec(line)?.[2]
    const id = mac === undefined ? undefined : named.get(normalMac(mac))
    if (id !== undefined) seen.add(id)
  }
  return [...seen]
}

/** The hub's own IPv4 network as the sweep reads it: its address and each address it asks. */
export interface HubNetwork {
  readonly own: string
  /** Every host address of the network but the hub's own: never more than 254. */
  readonly targets: readonly string[]
}

/**
 * Adapters that are no home network: Hyper-V and WSL switches, virtual machines, tunnels, and
 * "Local Area Connection* N", the PC's own Mobile Hotspot, Internet Connection Sharing or Wi-Fi
 * Direct (192.168.137.1/24 by default, which would outrank a home network on 10/8).
 */
const VIRTUAL =
  /vethernet|virtual|vmware|vbox|hyper-v|wsl|loopback|tailscale|zerotier|vpn|^local area connection\*/i
/** The hardware address a tunnel adapter reports: it has no ARP table to read. */
const NO_HARDWARE = '00:00:00:00:00:00'

const asNumber = (ip: string): number =>
  ip.split('.').reduce((n, octet) => n * 256 + Number(octet), 0)
const asAddress = (n: number): string =>
  [24, 16, 8, 0].map((shift) => String(Math.floor(n / 2 ** shift) % 256)).join('.')
const maskBits = (mask: string): number =>
  mask
    .split('.')
    .reduce((bits, octet) => bits + Number(octet).toString(2).replaceAll('0', '').length, 0)
/**
 * A private range's rank (RFC 1918), home networks first: 192.168/16, then 10/8, then 172.16/12.
 * Null for any other address: a public one, a carrier's shared range (100.64/10), link-local.
 */
const rank = (ip: string): number | null => {
  const [a = 0, b = 0] = ip.split('.').map(Number)
  if (a === 192 && b === 168) return 0
  if (a === 10) return 1
  if (a === 172 && b >= 16 && b <= 31) return 2
  return null
}

/** The /24 an address is in, as a number. */
const slash24 = (ip: string): number => Math.floor(asNumber(ip) / 256)

/**
 * The network the sweep asks (ADR-0087 decision 3): the hub's own home network only. An adapter
 * is skipped, never picked, when it is a loopback, virtual, tunnel or hotspot one by its name, or
 * it has no hardware address (a tunnel's), or its address isn't in a private range, or its mask is
 * longer than /30 (a VPN's one-address link has no other host). Of the rest, one whose /24 holds
 * a `prefer` address (a named device's stored one) comes first, then by the private range's rank,
 * then in the adapters' order. The pick is narrowed to the /24 its address is in when the
 * adapter's own network is wider. Null when no adapter is left.
 */
export function hubNetwork(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
  prefer: readonly string[] = [],
): HubNetwork | null {
  const home = new Set(prefer.filter((ip) => IPV4.test(ip)).map(slash24))
  const candidates: { info: NetworkInterfaceInfo; order: number }[] = []
  for (const [name, infos] of Object.entries(interfaces)) {
    if (infos === undefined || VIRTUAL.test(name)) continue
    for (const info of infos) {
      if (info.family !== 'IPv4' || info.internal) continue
      if (info.mac === NO_HARDWARE) continue
      if (!IPV4.test(info.address) || !IPV4.test(info.netmask)) continue
      const ranked = rank(info.address)
      if (ranked === null || maskBits(info.netmask) > 30) continue
      candidates.push({ info, order: (home.has(slash24(info.address)) ? 0 : 3) + ranked })
    }
  }
  // A stable sort: candidates of the same order keep the adapters' order.
  const pick = candidates.sort((a, b) => a.order - b.order)[0]?.info
  if (pick === undefined) return null
  const bits = Math.max(maskBits(pick.netmask), 24)
  const size = 2 ** (32 - bits)
  const own = asNumber(pick.address)
  const first = own - (own % size)
  const targets: string[] = []
  // The network's own address and its broadcast address are never asked.
  for (let n = first + 1; n < first + size - 1; n++) if (n !== own) targets.push(asAddress(n))
  return { own: pick.address, targets }
}

/** Whether a hardware address is a group one (multicast or broadcast): its first octet is odd. */
const groupMac = (mac: string): boolean => (Number.parseInt(mac.slice(0, 2), 16) & 1) === 1

/**
 * Each hardware address the table holds on the hub's network, with its address, in table order:
 * never the hub's own, an address outside the network, or a group entry.
 */
export function neighboursIn(table: string, network: HubNetwork): Neighbour[] {
  const asked = new Set(network.targets)
  const seen = new Map<string, Neighbour>()
  for (const line of table.split(/\r?\n/)) {
    const match = ARP_LINE.exec(line)
    const ip = match?.[1]
    const raw = match?.[2]
    if (ip === undefined || raw === undefined || !asked.has(ip)) continue
    const mac = normalMac(raw)
    if (NO_DEVICE.has(mac) || groupMac(mac)) continue
    seen.set(`${mac} ${ip}`, { mac, ip })
  }
  return [...seen.values()]
}

/**
 * The named devices among what a sweep read: each one seen, by id, and the ones now at another
 * address than the stored one. Every other device is dropped here.
 */
export function namedAmong(
  neighbours: readonly Neighbour[],
  devices: readonly Device[],
): { seen: string[]; moved: Device[] } {
  const seen: string[] = []
  const moved: Device[] = []
  for (const device of devices) {
    const at = neighbours.filter((n) => n.mac === device.mac)
    const first = at[0]
    if (first === undefined) continue
    seen.push(device.id)
    if (!at.some((n) => n.ip === device.ip)) moved.push({ ...device, ip: first.ip })
  }
  return { seen, moved }
}

/** Runs a program with an argument array and answers its exit code and output. */
export type Run = (
  file: string,
  args: readonly string[],
  signal: AbortSignal,
) => Promise<{ code: number; stdout: string }>

const RUN_TIMEOUT_MS = 5_000

/**
 * Node's execFile with no shell: a non-zero exit answers its code (ping's "no reply", arp's "no
 * entries"); a program that can't start, times out or is aborted rejects with a ProbeError.
 */
export const runFile: Run = (file, args, signal) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        signal,
        timeout: RUN_TIMEOUT_MS,
        windowsHide: true,
        shell: false,
        maxBuffer: 1 << 20,
        encoding: 'utf8',
      },
      (err, stdout) => {
        if (err === null) resolve({ code: 0, stdout })
        else if (typeof err.code === 'number') resolve({ code: err.code, stdout })
        // err.message holds the command line, and so an address: never passed on.
        else reject(new ProbeError(`A network program didn't run (${err.name}).`))
      },
    )
  })

/** System32, from the environment Windows sets; never a program found on the PATH. */
function system32(): string {
  const root = process.env.SystemRoot ?? process.env.windir
  if (process.platform !== 'win32' || root === undefined) {
    throw new ProbeError('The network check runs on Windows only.')
  }
  return join(root, 'System32')
}

/** Sends one empty datagram to each address, from the hub's own address. */
export type Send = (from: string, targets: readonly string[], signal: AbortSignal) => Promise<void>

/** The discard port: nothing is asked of a device but to be resolved. */
const DISCARD_PORT = 9
const EMPTY = Buffer.alloc(0)

/**
 * One UDP socket, bound to the hub's own address, sends an empty datagram to port 9 of each
 * address, one after another, and is closed in `finally`. A send that fails is no failure: asking
 * was the point. Only a socket that can't open rejects, with a ProbeError naming no address.
 */
export const sendEmpty: Send = async (from, targets, signal) => {
  const socket = createSocket('udp4')
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject)
      socket.bind({ address: from, port: 0 }, () => {
        socket.off('error', reject)
        resolve()
      })
    })
    // Whatever comes back (an ICMP refusal) is no answer it reads.
    socket.on('error', () => undefined)
    for (const ip of targets) {
      signal.throwIfAborted()
      await new Promise<void>((resolve) => {
        socket.send(EMPTY, DISCARD_PORT, ip, () => {
          resolve()
        })
      })
    }
  } catch (err) {
    if (signal.aborted) throw err
    throw new ProbeError(`The sweep couldn't send (${err instanceof Error ? err.name : 'error'}).`)
  } finally {
    try {
      socket.close()
    } catch {
      // A socket that never opened has nothing to close.
    }
  }
}

/** How long Windows gets to resolve the addresses asked before the table is read. */
export const SETTLE_MS = 2_000

/** What the Windows probe's sweep is made of; tests pass fakes, so nothing is sent. */
export interface SweepParts {
  network?: (prefer: readonly string[]) => HubNetwork | null
  send?: Send
  settleMs?: number
}

/** The probe core uses: ping, then `arp -a`, both from System32; the sweep, then `arp -a`. */
export function windowsProbe(
  run: Run = runFile,
  systemDir: () => string = system32,
  parts: SweepParts = {},
): Probe {
  const network = parts.network ?? ((prefer) => hubNetwork(networkInterfaces(), prefer))
  const send = parts.send ?? sendEmpty
  const settleMs = parts.settleMs ?? SETTLE_MS
  return {
    sweep: async (signal, prefer = []) => {
      const dir = systemDir()
      const net = network(prefer)
      if (net === null) return []
      await send(net.own, net.targets, signal)
      await delay(settleMs, undefined, { signal })
      // The table of the hub's own network only: its address reads as a plain IPv4 address.
      const { stdout } = await run(join(dir, 'ARP.EXE'), ['-a', '-N', net.own], signal)
      return neighboursIn(stdout, net)
    },
    look: async (devices, signal) => {
      const dir = systemDir()
      // One ping to each stored address refreshes its entry; a lost ping is no failure.
      await Promise.all(
        devices.flatMap((d) =>
          d.ip !== null && IPV4.test(d.ip)
            ? [run(join(dir, 'PING.EXE'), ['-n', '1', '-w', '500', d.ip], signal).catch(() => null)]
            : [],
        ),
      )
      signal.throwIfAborted()
      const { stdout } = await run(join(dir, 'ARP.EXE'), ['-a'], signal)
      return seenIn(stdout, devices)
    },
  }
}
