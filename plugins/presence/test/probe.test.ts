// The probe's parts with no network: reading the secret, reading an `arp -a` table, and the
// command lines it runs. Documentation addresses only (RFC 7042, RFC 5737).
import { describe, expect, it } from 'vitest'
import {
  MAX_DEVICES,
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
    const many = Array.from({ length: MAX_DEVICES + 1 }, (_, i) => ({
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

  it('runs a program with no shell: an exit code answers, a missing one fails without its arguments', async () => {
    const signal = new AbortController().signal
    const exit = await runFile(process.execPath, ['-e', 'process.exit(3)'], signal)
    expect(exit.code).toBe(3)
    const missing = runFile('no-such-program-zorbulon', ['192.0.2.10'], signal)
    await expect(missing).rejects.toThrow(ProbeError)
    await expect(missing).rejects.not.toThrow('192.0.2.10')
  })
})
