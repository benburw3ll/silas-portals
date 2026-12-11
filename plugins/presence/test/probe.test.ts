// The probe's parts with no network: reading the secret, reading an `arp -a` table, and the
// command lines it runs. Documentation addresses only (RFC 7042, RFC 5737).
import { describe, expect, it } from 'vitest'
import type { NetworkInterfaceInfo } from 'node:os'
import { MAX_NAMED_DEVICES } from '../contract.ts'
import {
  hubNetwork,
  namedAmong,
  parseDevices,
  ProbeError,
  runFile,
  seenIn,
  windowsProbe,
  type Run,
} from '../server/probe.ts'

const A = { id: 'Device A', mac: '00:00:5E:00:53:01', ip: '192.0.2.10' }
const B = { id: 'Device B', mac: '00-00-5e-00-53-02' }
const json = (v: unknown) => JSON.stringify(v)

/** An `arp -a` table as Windows prints it, with two unnamed devices and a broadcast entry. */
const TABLE = [
  '',
  'Interface: 192.0.2.2 --- 0x5',
  '  Internet Address      Physical Address      Type',
  '  192.0.2.1             00-00-5e-00-53-aa     dynamic',
  '  192.0.2.10            00-00-5e-00-53-01     dynamic',
  '  192.0.2.20            00-00-5e-00-53-bb     dynamic',
  '  192.0.2.255           ff-ff-ff-ff-ff-ff     static',
  '',
].join('\r\n')

describe('the probe', () => {
  it('reads the secret as named devices, with hardware addresses normalised', () => {
    expect(parseDevices(json([A, B]))).toEqual([
      { id: 'Device A', mac: '00-00-5e-00-53-01', ip: '192.0.2.10' },
      { id: 'Device B', mac: '00-00-5e-00-53-02', ip: null },
    ])
  })

  it('refuses a secret that is not a list of plain devices, before anything runs', () => {
    const many = Array.from({ length: MAX_NAMED_DEVICES + 1 }, (_, i) => ({
      id: `Device ${String(i)}`,
      mac: `00-00-5e-00-53-${String(10 + i)}`,
    }))
    for (const bad of [
      'not json',
      json([]),
      json({ devices: [A] }),
      json([{ ...A, extra: 1 }]),
      json([{ ...A, ip: '-t' }]),
      json([{ ...A, ip: '192.0.2.10 -t' }]),
      json([{ ...A, ip: '192.0.2.010' }]),
      json([{ ...A, ip: '192.0.2.256' }]),
      json([{ ...A, mac: '-a' }]),
      json([{ ...A, mac: '00-00-5e:00-53-01' }]),
      json([{ ...A, mac: 'ff-ff-ff-ff-ff-ff' }]),
      json([{ ...A, id: '-a' }]),
      json([{ ...A, id: '00-00-5e-00-53-01' }]),
      json([{ ...A, id: '00005E005301' }]),
      json([A, { ...B, id: A.id }]),
      json([A, { ...B, mac: '00-00-5e-00-53-01' }]),
      json(many),
    ]) {
      expect(parseDevices(bad), bad).toBeNull()
    }
    expect(parseDevices(null)).toBeNull()
  })

  it('finds only the named hardware addresses in the table, in any spelling', () => {
    const devices = parseDevices(json([A, B])) ?? []
    expect(seenIn(TABLE, devices)).toEqual(['Device A'])
    expect(seenIn(TABLE.toUpperCase().replaceAll('-', ':'), devices)).toEqual(['Device A'])
    expect(seenIn('No ARP Entries Found.', devices)).toEqual([])
  })

  it('pings each stored address once as its own argument, then reads the table', async () => {
    const ran: { file: string; args: readonly string[] }[] = []
    const run: Run = (file, args) => {
      ran.push({ file, args })
      // A lost ping is no failure; the table still says who answered.
      if (file.endsWith('PING.EXE')) return Promise.reject(new ProbeError('lost'))
      return Promise.resolve({ code: 0, stdout: TABLE })
    }
    const probe = windowsProbe(run, () => 'SYS')
    const seen = await probe.look(parseDevices(json([A, B])) ?? [], new AbortController().signal)
    expect(seen).toEqual(['Device A'])
    expect(ran.map((r) => [r.file.replaceAll('\\', '/'), r.args])).toEqual([
      ['SYS/PING.EXE', ['-n', '1', '-w', '500', '192.0.2.10']],
      ['SYS/ARP.EXE', ['-a']],
    ])
  })

  it('fails the look when the table cannot be read', async () => {
    const run: Run = () => Promise.reject(new ProbeError('no table'))
    const probe = windowsProbe(run, () => 'SYS')
    await expect(probe.look([], new AbortController().signal)).rejects.toThrow(ProbeError)
  })

  // The hub's home network must be a private range (RFC 1918), so these adapters use made-up
  // private addresses; the public ones are documentation ranges (RFC 5737). Each adapter has a
  // documentation hardware address (RFC 7042) unless a test says it has none.
  const v4 = (
    address: string,
    netmask: string,
    internal = false,
    mac = '00:00:5e:00:53:f0',
  ): NetworkInterfaceInfo => ({
    address,
    netmask,
    family: 'IPv4',
    mac,
    internal,
    cidr: null,
  })

  it("sweeps the home adapter's network, never wider than its /24, and skips virtual and link-local ones", () => {
    const net = hubNetwork({
      'Loopback Pseudo-Interface 1': [v4('127.0.0.1', '255.0.0.0', true)],
      'vEthernet (WSL)': [v4('172.20.0.1', '255.255.255.0')],
      'Ethernet 2': [v4('169.254.0.9', '255.255.0.0')],
      'Wi-Fi': [v4('10.20.0.2', '255.255.0.0')],
    })
    expect(net?.own).toBe('10.20.0.2')
    // The /16 narrowed to the /24: 254 hosts but the hub's own; no network or broadcast address.
    expect(net?.targets).toHaveLength(253)
    expect(net?.targets).not.toContain('10.20.0.2')
    expect(net?.targets[0]).toBe('10.20.0.1')
    expect(net?.targets.at(-1)).toBe('10.20.0.254')
    expect(hubNetwork({ 'vEthernet (WSL)': [v4('172.20.0.1', '255.255.255.0')] })).toBeNull()
  })

  it('skips a one-address VPN adapter listed first, and sweeps the home adapter', () => {
    // A plain-named VPN link that would rank first: skipped, not the end of the pick.
    const net = hubNetwork({
      'Ethernet 3': [v4('192.168.200.7', '255.255.255.255')],
      'Wi-Fi': [v4('10.20.0.2', '255.255.255.0')],
    })
    expect(net?.own).toBe('10.20.0.2')
  })

  it("picks the home LAN over the PC's own hotspot, and skips an adapter with no hardware address", () => {
    // Mobile Hotspot's default /24 would outrank a home network on 10/8 by its range alone.
    const hotspot = hubNetwork({
      'Local Area Connection* 3': [v4('192.168.137.1', '255.255.255.0')],
      'Wi-Fi': [v4('10.20.0.2', '255.255.255.0')],
    })
    expect(hotspot?.own).toBe('10.20.0.2')
    // A tunnel's adapter has no ARP table to read, whatever its name.
    const tunnel = hubNetwork({
      'Ethernet 4': [v4('192.168.201.2', '255.255.255.0', false, '00:00:00:00:00:00')],
      'Wi-Fi': [v4('10.20.0.2', '255.255.255.0')],
    })
    expect(tunnel?.own).toBe('10.20.0.2')
  })

  it('sweeps nothing on a machine with only public or shared addresses', () => {
    expect(
      hubNetwork({
        Ethernet: [v4('203.0.113.5', '255.255.255.0')],
        Cellular: [v4('100.64.1.2', '255.192.0.0')],
      }),
    ).toBeNull()
  })

  it("prefers the adapter whose /24 holds a named device's stored address over the order", () => {
    const adapters = {
      'Ethernet 3': [v4('192.168.200.7', '255.255.255.0')],
      'Wi-Fi': [v4('10.20.0.2', '255.255.255.0')],
    }
    // The owner's first search has no stored address: the range's rank decides.
    expect(hubNetwork(adapters)?.own).toBe('192.168.200.7')
    expect(hubNetwork(adapters, ['10.20.0.40'])?.own).toBe('10.20.0.2')
    // An address that isn't a plain one is no preference.
    expect(hubNetwork(adapters, ['10.20.0.040'])?.own).toBe('192.168.200.7')
  })

  it('sweeps with one send and one table read, and keeps only devices on that network', async () => {
    const ran: { file: string; args: readonly string[] }[] = []
    const sent: { from: string; count: number }[] = []
    const table = TABLE.replace(
      '  192.0.2.255',
      [
        '  192.0.2.2             00-00-5e-00-53-cc     dynamic',
        '  198.51.100.7          00-00-5e-00-53-dd     dynamic',
        '  192.0.2.251           01-00-5e-00-00-fb     static',
        '  192.0.2.255',
      ].join('\r\n'),
    )
    const run: Run = (file, args) => {
      ran.push({ file, args })
      return Promise.resolve({ code: 0, stdout: table })
    }
    // The table's documentation addresses, as the hub's network (hubNetwork picks it above).
    const targets = Array.from({ length: 254 }, (_, i) => `192.0.2.${String(i + 1)}`).filter(
      (ip) => ip !== '192.0.2.2',
    )
    const preferred: (readonly string[])[] = []
    const probe = windowsProbe(run, () => 'SYS', {
      network: (prefer) => {
        preferred.push(prefer)
        return { own: '192.0.2.2', targets }
      },
      send: (from, targets) => {
        sent.push({ from, count: targets.length })
        return Promise.resolve()
      },
      settleMs: 0,
    })
    const neighbours = (await probe.sweep?.(new AbortController().signal, ['192.0.2.10'])) ?? []
    // The addresses the check named reach the adapter pick.
    expect(preferred).toEqual([['192.0.2.10']])
    expect(sent).toEqual([{ from: '192.0.2.2', count: 253 }])
    expect(ran.map((r) => [r.file.replaceAll('\\', '/'), r.args])).toEqual([
      ['SYS/ARP.EXE', ['-a', '-N', '192.0.2.2']],
    ])
    // Not the hub's own, another network's, a multicast or the broadcast entry.
    expect(neighbours).toEqual([
      { mac: '00-00-5e-00-53-aa', ip: '192.0.2.1' },
      { mac: '00-00-5e-00-53-01', ip: '192.0.2.10' },
      { mac: '00-00-5e-00-53-bb', ip: '192.0.2.20' },
    ])
    // The check takes the named devices from it: a move only when the stored address isn't there.
    const devices = parseDevices(json([A, B])) ?? []
    expect(namedAmong(neighbours, devices)).toEqual({ seen: ['Device A'], moved: [] })
    const moved = [{ mac: '00-00-5e-00-53-01', ip: '192.0.2.11' }]
    expect(namedAmong(moved, devices)).toEqual({
      seen: ['Device A'],
      moved: [{ id: 'Device A', mac: '00-00-5e-00-53-01', ip: '192.0.2.11' }],
    })
  })

  it('runs a program with no shell: an exit code answers, a missing one fails without its arguments', async () => {
    const signal = new AbortController().signal
    const exit = await runFile(process.execPath, ['-e', 'process.exit(3)'], signal)
    expect(exit.code).toBe(3)
    const missing = runFile('no-such-program-zorbulon', ['192.0.2.10'], signal)
    await expect(missing).rejects.toThrow(ProbeError)
    await expect(missing).rejects.not.toThrow('192.0.2.10')
  })
})
