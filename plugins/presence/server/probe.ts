// The probe (#508): which named devices answer on the home network now. Windows, as the owner's
// user, no admin rights, no driver, no service. It pings each device's stored address once (the
// answer doesn't matter: asking makes Windows resolve the hardware address, which a sleeping phone
// still answers), then reads the ARP table with `arp -a` and looks up the named hardware addresses
// only. Every other entry is dropped as it is read: never stored, logged or returned (ADR-0036
// decision 3). Both programs run from System32 with an argument array, never through a shell,
// and an address reaches a command line only after it reads as a plain IPv4 address.
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { z } from 'zod'

/** One named device, from the secret `presence.devices`: its id, hardware address and address. */
export interface Device {
  readonly id: string
  /** Lowercase, "-" between the pairs: "02-00-5e-00-53-01". */
  readonly mac: string
  /** A plain IPv4 address, or null when none is stored. */
  readonly ip: string | null
}

/** Sees which named devices answer now. Tests pass a fake. */
export interface Probe {
  /** The ids of the named devices seen. Throws a ProbeError when it can't look. */
  look(devices: readonly Device[], signal: AbortSignal): Promise<string[]>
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

export const MAX_DEVICES = 8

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
  .max(MAX_DEVICES)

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

/** An `arp -a` line's address and hardware address; the type column and headers don't matter. */
const ARP_LINE = /^\s*\d{1,3}(?:\.\d{1,3}){3}\s+([0-9a-f]{2}(?:[-:][0-9a-f]{2}){5})\s/i

/**
 * The ids of the named devices whose hardware address is in the table text. A line about any
 * other device is dropped where it is read.
 */
export function seenIn(table: string, devices: readonly Device[]): string[] {
  const named = new Map(devices.map((d) => [d.mac, d.id]))
  const seen = new Set<string>()
  for (const line of table.split(/\r?\n/)) {
    const mac = ARP_LINE.exec(line)?.[1]
    const id = mac === undefined ? undefined : named.get(normalMac(mac))
    if (id !== undefined) seen.add(id)
  }
  return [...seen]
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

/** The probe core uses: ping, then `arp -a`, both from System32. */
export function windowsProbe(run: Run = runFile, systemDir: () => string = system32): Probe {
  return {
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
