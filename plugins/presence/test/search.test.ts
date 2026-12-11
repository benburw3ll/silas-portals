// The search for the phone and the check's sweep (#1405, ADR-0087 decisions 2 and 3): a fake
// sweep, a fake clock moved by hand, and documentation addresses only (RFC 5737, and hardware
// addresses from RFC 7042's block with the local bit set, as a phone's private address has).
import { describe, expect, it } from 'vitest'
import {
  nowCheck,
  removeDevice,
  SEARCH_MS,
  searchKeep,
  searchStart,
  searchStatus,
  setPaused,
  status,
} from '../contract.ts'
import { DEVICES_SECRET, SETUP_STEP } from '../server/index.ts'
import { parseDevices, type Neighbour } from '../server/probe.ts'
import { sightings } from '../server/schema.ts'
import { home, IP, MAC, minutes, T0 } from './home.ts'

const PHONE: Neighbour = { mac: '02-00-5e-00-53-01', ip: '192.0.2.21' }
const ROUTER: Neighbour = { mac: '02-00-5e-00-53-02', ip: '192.0.2.1' }
const TV: Neighbour = { mac: '02-00-5e-00-53-03', ip: '192.0.2.30' }
/** The phone back under a new private hardware address. */
const ROTATED: Neighbour = { mac: '02-00-5e-00-53-04', ip: '192.0.2.21' }
const NEW_IP = '192.0.2.22'

type Home = ReturnType<typeof home>
const stepOf = async (h: Home) => (await h.call(searchStatus, {})).step

/** A search started with the phone, the router and the TV answering, past its first ten seconds. */
async function settled(h: Home): Promise<void> {
  h.probe.neighbours = [ROUTER, PHONE, TV]
  expect(await h.call(searchStart, {})).toEqual({ step: 'turn-wifi-off' })
  await h.clock.tick(10_000)
  expect(await stepOf(h)).toBe('turn-wifi-off')
}

describe('the search for the phone', () => {
  it('walks off, on, found and keep: the secret holds it beside the others, and the status names it', async () => {
    const h = home()
    await settled(h)
    // The phone's Wi-Fi goes off: one sweep without it isn't enough, two in a row are.
    h.probe.neighbours = [ROUTER, TV]
    await h.clock.tick(5_000)
    expect(await stepOf(h)).toBe('turn-wifi-off')
    await h.clock.tick(5_000)
    expect(await stepOf(h)).toBe('turn-wifi-on')
    // Back, at another address: the same hardware address is the phone.
    h.probe.neighbours = [ROUTER, TV, { ...PHONE, ip: NEW_IP }]
    await h.clock.tick(5_000)
    expect(await stepOf(h)).toBe('found')
    const kept = await h.call(searchKeep, { id: 'Phone' })
    expect(kept.devices).toEqual([
      { id: 'Device A', seenAt: null },
      { id: 'Phone', seenAt: null },
    ])
    expect(parseDevices(h.stored.get(DEVICES_SECRET) ?? null)).toEqual([
      { id: 'Device A', mac: MAC, ip: IP },
      { id: 'Phone', mac: PHONE.mac, ip: NEW_IP },
    ])
    // The keep ends the search; the sweeps stop.
    expect(await stepOf(h)).toBe('off')
    const sweeps = h.probe.sweeps
    await h.clock.tick(SEARCH_MS)
    expect(h.probe.sweeps).toBe(sweeps)
    // Every sweep of the search was given the kept device's stored address, as the check's are.
    expect(h.probe.preferred).toEqual(Array.from({ length: sweeps }, () => [IP]))
    // Removing a device takes it and its sightings out; the last one deletes the secret.
    h.probe.here = true
    await h.run('presence.check', T0)
    expect((await h.call(removeDevice, { id: 'Phone' })).devices).toEqual([
      { id: 'Device A', seenAt: T0.toISOString() },
    ])
    const left = await h.call(removeDevice, { id: 'Device A' })
    expect(left).toMatchObject({ devices: [], setup: SETUP_STEP })
    expect(h.stored.has(DEVICES_SECRET)).toBe(false)
    expect(await h.db.select().from(sightings)).toEqual([])
    await expect(h.call(removeDevice, { id: 'Phone' })).rejects.toMatchObject({ status: 404 })
    // With no device left nothing is known: not home, and the bus no longer says home. Its
    // arrivals stay, and no departure is made up.
    expect(left).toMatchObject({ home: false, since: null })
    expect(h.dropped).toEqual(['presence.state'])
    expect(await h.call(nowCheck, {})).toEqual({ known: false, home: false, paused: false })
    const topics = h.emitted.length
    await h.run('presence.check', minutes(60))
    expect(h.emitted.slice(topics).map((e) => e.topic)).toEqual([])
    expect(await h.call(status, {}, minutes(60))).toMatchObject({ home: false, since: null })
  })

  it('reads rotating when a new hardware address comes back instead, and unclear when two leave', async () => {
    const h = home()
    await settled(h)
    h.probe.neighbours = [ROUTER, TV]
    await h.clock.tick(10_000)
    h.probe.neighbours = [ROUTER, TV, ROTATED]
    await h.clock.tick(5_000)
    expect(await stepOf(h)).toBe('rotating')
    await expect(h.call(searchKeep, { id: 'Phone' })).rejects.toMatchObject({
      code: 'nothing_found',
      status: 409,
    })
    // A new search replaces a settled one. Two devices leave: unclear.
    await settled(h)
    h.probe.neighbours = [ROUTER]
    await h.clock.tick(10_000)
    expect(await stepOf(h)).toBe('unclear')
  })

  it('is refused while paused and while one watches, ends with a pause, and expires after three minutes', async () => {
    const h = home()
    await h.call(setPaused, { paused: true })
    await expect(h.call(searchStart, {})).rejects.toMatchObject({ code: 'paused', status: 409 })
    expect(h.probe.sweeps).toBe(0)
    await h.call(setPaused, { paused: false })
    // The sweep sees no other device: the hub and the phone aren't on one network.
    expect(await h.call(searchStart, {})).toEqual({ step: 'none' })
    h.probe.neighbours = [ROUTER, PHONE]
    await h.call(searchStart, {})
    await expect(h.call(searchStart, {})).rejects.toMatchObject({ code: 'busy', status: 409 })
    await h.call(setPaused, { paused: true })
    expect(await stepOf(h)).toBe('off')
    let sweeps = h.probe.sweeps
    await h.clock.tick(60_000)
    expect(h.probe.sweeps).toBe(sweeps)
    await h.call(setPaused, { paused: false })
    await h.call(searchStart, {})
    await h.clock.tick(SEARCH_MS)
    expect(await stepOf(h)).toBe('expired')
    sweeps = h.probe.sweeps
    await h.clock.tick(60_000)
    expect(h.probe.sweeps).toBe(sweeps)
  })
})

describe("the check's sweep", () => {
  it('finds a named device at a new address after a sweep, stores the address and counts the sighting', async () => {
    const h = home()
    h.probe.neighbours = [ROUTER, { mac: MAC, ip: NEW_IP }, TV]
    await h.run('presence.check', T0)
    expect(h.probe.sweeps).toBe(1)
    // It tells the sweep the stored address, so the home network's adapter is the one asked.
    expect(h.probe.preferred).toEqual([[IP]])
    expect(await h.call(status, {})).toMatchObject({
      home: true,
      devices: [{ id: 'Device A', seenAt: T0.toISOString() }],
    })
    expect(parseDevices(h.stored.get(DEVICES_SECRET) ?? null)).toEqual([
      { id: 'Device A', mac: MAC, ip: NEW_IP },
    ])
    // At most one sweep a minute, and none while paused.
    await h.run('presence.check', new Date(T0.getTime() + 30_000))
    expect(h.probe.sweeps).toBe(1)
    await h.run('presence.check', minutes(1))
    expect(h.probe.sweeps).toBe(2)
    await h.call(setPaused, { paused: true })
    await h.run('presence.check', minutes(2))
    expect(h.probe.sweeps).toBe(2)
    // A device seen by the usual look needs no sweep.
    await h.call(setPaused, { paused: false })
    h.probe.here = true
    await h.run('presence.check', minutes(3))
    expect(h.probe.sweeps).toBe(2)
  })
})

describe('what the search lets out', () => {
  it('lets no address, hardware address or count of the devices on the network reach an answer, a log line, an event or an error', async () => {
    const h = home()
    const answers: unknown[] = []
    const errors: string[] = []
    const fail = async (run: Promise<unknown>) => {
      await run.catch((err: unknown) => errors.push(String(err), JSON.stringify(err)))
    }
    // A sweep that fails names nothing either.
    h.probe.sweepFail = true
    await fail(h.call(searchStart, {}))
    h.probe.sweepFail = false
    h.probe.neighbours = [ROUTER, PHONE, TV]
    answers.push(await h.call(searchStart, {}))
    await fail(h.call(searchStart, {}))
    h.probe.sweepFail = true
    await h.clock.tick(5_000)
    h.probe.sweepFail = false
    await h.clock.tick(5_000)
    answers.push(await h.call(searchStatus, {}))
    h.probe.neighbours = [ROUTER, TV]
    await h.clock.tick(10_000)
    answers.push(await h.call(searchStatus, {}))
    h.probe.neighbours = [ROUTER, TV, PHONE]
    await h.clock.tick(5_000)
    answers.push(await h.call(searchStatus, {}))
    await fail(h.call(searchKeep, { id: 'Device A' }))
    answers.push(await h.call(searchKeep, { id: 'Phone' }))
    await fail(h.call(searchKeep, { id: 'Phone' }))
    // The check's sweep finds Device A at a new address.
    h.probe.neighbours = [ROUTER, TV, { mac: MAC, ip: NEW_IP }]
    await h.run('presence.check', minutes(1))
    answers.push(await h.call(status, {}), await h.statusOf())
    expect(answers.slice(0, 4)).toEqual([
      { step: 'turn-wifi-off' },
      { step: 'turn-wifi-off' },
      { step: 'turn-wifi-on' },
      { step: 'found' },
    ])
    expect(errors).toHaveLength(8)
    expect(h.lines.length).toBeGreaterThan(5)
    // A search's log lines hold a step or an error's name, nothing else.
    for (const line of h.lines.filter((l) => l.includes('search'))) {
      const { obj } = JSON.parse(line) as { obj: object }
      expect(
        Object.keys(obj).every((k) => k === 'step' || k === 'error'),
        line,
      ).toBe(true)
    }
    const everything = JSON.stringify([answers, errors, h.lines, h.emitted]).toLowerCase()
    for (const n of [PHONE, ROUTER, TV, { mac: MAC, ip: NEW_IP }]) {
      for (const form of [n.mac, n.mac.replaceAll('-', ':'), n.ip]) {
        expect(everything).not.toContain(form)
      }
    }
    expect(everything).not.toContain('192.0.2')
    expect(everything).not.toContain('00-53-')
  })
})
