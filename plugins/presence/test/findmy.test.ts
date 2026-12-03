// The owner's Apple devices (#1406, ADR-0086): the list read only when the owner looks, reused
// for a minute, Play sound only for an id from that list, and the daily touch that keeps the
// session. Nothing of a device reaches a log line or an event. Devices A, B and C at latitude 0
// and longitude 0 or near it; the fake helper only.
import { describe, expect, it, vi } from 'vitest'
import {
  appleDevices,
  appleSignIn,
  appleSignOut,
  playSound,
  setPaused,
  setSettings,
  status,
} from '../contract.ts'
import { REUSE_MS } from '../server/apple/devices.ts'
import { SESSION_SECRETS } from '../server/apple/sign-in.ts'
import { settings } from '../server/schema.ts'
import { fakeDevice } from './fake-helper.ts'
import { home, minutes, T0 } from './home.ts'

// Made up, and put together at run time so no scanner takes them for real ones.
const APPLE_ID = ['someone', 'example.com'].join('@')
const PASSWORD = ['not', 'a', 'real', 'one'].join('-')
/** About 550 m north of latitude 0: outside HERE_M. */
const AWAY = 0.005
const EMPTY = { devices: [], readAt: null, failed: null }

type Home = ReturnType<typeof home>
const seconds = (n: number) => new Date(T0.getTime() + n * 1_000)
const topics = (e: { topic: string }[]) => e.map((x) => x.topic)

/** A home signed in to Apple, with Devices A (here), B (away) and C (no location). */
async function signedIn(opts: Parameters<typeof home>[0] = {}): Promise<Home> {
  const h = home({ point: { lat: 0, lon: 0 }, ...opts })
  h.helper.needsCode = false
  await h.call(appleSignIn, { appleId: APPLE_ID, password: PASSWORD })
  h.helper.deviceList = [
    fakeDevice('device-a', 'Device A', T0),
    { ...fakeDevice('device-b', 'Device B', T0, AWAY, 0), charging: true, battery: 5 },
    { ...fakeDevice('device-c', 'Device C', T0, null, null), canSound: false, battery: null },
  ]
  return h
}
const reads = (h: Home) => h.helper.count('devices')

describe("the owner's Apple devices", () => {
  it('lists them with battery, here and canSound, and a second look inside a minute asks nothing', async () => {
    const h = await signedIn()
    const first = await h.call(appleDevices, {}, T0)
    expect(first.readAt).toBe(T0.toISOString())
    expect(first.failed).toBeNull()
    expect(first.devices.map((d) => [d.id, d.battery, d.charging, d.here, d.canSound])).toEqual([
      ['device-a', 80, false, true, true],
      ['device-b', 5, true, false, true],
      ['device-c', null, false, null, false],
    ])
    expect(first.devices[0]).toMatchObject({ kind: 'Phone', locatedAt: T0.toISOString() })
    expect(reads(h)).toBe(1)
    // Inside the minute: the same answer, and the helper isn't asked.
    expect(await h.call(appleDevices, {}, seconds(59))).toEqual(first)
    expect(reads(h)).toBe(1)
    // Refresh, or a minute after the last read: asked again.
    await h.call(appleDevices, { fresh: true }, seconds(59))
    await h.call(appleDevices, {}, seconds(118))
    expect(reads(h)).toBe(2)
    await h.call(appleDevices, {}, seconds(119))
    expect(reads(h)).toBe(3)
    // Core passes no point to judge here from: every here is null.
    const bare = await signedIn({ point: null })
    const list = await bare.call(appleDevices, {})
    expect(list.devices.map((d) => d.here)).toEqual([null, null, null])
  })

  it('drops the held list when its minute is up, and Play sound still takes a listed id', async () => {
    const h = await signedIn()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await h.call(appleDevices, {}, T0)
      expect(reads(h)).toBe(1)
      // The names and coordinates don't outstay the minute in core's memory: the same clock
      // reading asks the helper again once the timer has run.
      vi.advanceTimersByTime(REUSE_MS)
      await h.call(appleDevices, {}, T0)
      expect(reads(h)).toBe(2)
      vi.advanceTimersByTime(REUSE_MS)
      expect(await h.call(playSound, { deviceId: 'device-a' }, T0)).toEqual({ ok: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers the empty list, asking nothing, while signed out or paused, and a failure by its kind', async () => {
    const h = home()
    expect(await h.call(appleDevices, {})).toEqual(EMPTY)
    const s = await signedIn()
    await s.call(setPaused, { paused: true })
    expect(await s.call(appleDevices, {})).toEqual(EMPTY)
    expect(reads(h) + reads(s)).toBe(0)
    await s.call(setPaused, { paused: false })
    s.helper.fail = 'missing'
    expect(await s.call(appleDevices, {})).toEqual({ ...EMPTY, failed: 'no_helper' })
    s.helper.fail = 'timeout'
    expect(await s.call(appleDevices, {})).toEqual({ ...EMPTY, failed: 'no_answer' })
    // Neither ends the sign-in, nor makes the portal need setting up or fail.
    expect((await s.call(status, {})).apple.state).toBe('signed-in')
    expect(await s.statusOf()).toEqual({ state: 'ready' })
  })

  it('reads reauth with its time when Apple refuses the session, and drops the list', async () => {
    const h = await signedIn()
    await h.call(appleDevices, {}, T0)
    h.helper.fail = 'apple-refused'
    expect(await h.call(appleDevices, { fresh: true }, minutes(5))).toEqual(EMPTY)
    expect(h.stored.has(SESSION_SECRETS.phone)).toBe(false)
    expect((await h.call(status, {}, minutes(6))).apple).toEqual({
      state: 'reauth',
      since: null,
      endedAt: minutes(5).toISOString(),
    })
    expect(topics(h.emitted)).toContain('presence.updated')
    // Home or away doesn't depend on Apple: the portal is still ready.
    expect(await h.statusOf()).toEqual({ state: 'ready' })
    // The list's ids went with it: Play sound is refused as signed out, then as unknown.
    h.helper.fail = null
    await h.call(appleSignIn, { appleId: APPLE_ID, password: PASSWORD }, minutes(7))
    await expect(h.call(playSound, { deviceId: 'device-a' }, minutes(7))).rejects.toMatchObject({
      code: 'unknown_device',
    })
  })

  it('plays a sound only for an id from the last list, one at a time, never paused or signed out', async () => {
    const h = await signedIn()
    const refused = (code: string) => ({ code, status: 409 })
    // Before any list, and for an id outside it, the helper is never asked.
    await expect(h.call(playSound, { deviceId: 'device-a' })).rejects.toMatchObject(
      refused('unknown_device'),
    )
    await h.call(appleDevices, {})
    await expect(h.call(playSound, { deviceId: 'device-x' })).rejects.toMatchObject(
      refused('unknown_device'),
    )
    expect(h.helper.count('playSound')).toBe(0)
    // One at a time: a second press while the first runs is refused.
    let second: unknown = null
    h.helper.during = async () => {
      h.helper.during = null
      second = await h.call(playSound, { deviceId: 'device-b' }).catch((e: unknown) => e)
    }
    expect(await h.call(playSound, { deviceId: 'device-a' })).toEqual({ ok: true })
    expect(second).toMatchObject(refused('busy'))
    expect(h.helper.played).toEqual(['device-a'])
    // A device that can't play one, or a helper that fails: not ok, and the sign-in stays.
    expect(await h.call(playSound, { deviceId: 'device-c' })).toEqual({ ok: false })
    h.helper.fail = 'apple-failed'
    expect(await h.call(playSound, { deviceId: 'device-a' })).toEqual({ ok: false })
    h.helper.fail = null
    expect(h.stored.has(SESSION_SECRETS.phone)).toBe(true)
    await h.call(setPaused, { paused: true })
    await expect(h.call(playSound, { deviceId: 'device-a' })).rejects.toMatchObject(
      refused('paused'),
    )
    await h.call(setPaused, { paused: false })
    await h.call(appleSignOut, {})
    await expect(h.call(playSound, { deviceId: 'device-a' })).rejects.toMatchObject(
      refused('signed_out'),
    )
    expect(h.helper.played).toEqual(['device-a'])
  })

  it('touches the session once a day: saves the refreshed one, reads no device, and marks a refusal', async () => {
    const h = await signedIn()
    const before = h.stored.get(SESSION_SECRETS.phone)
    await h.run('presence.appleTouch', minutes(60))
    expect(h.helper.count('touch')).toBe(1)
    expect(reads(h)).toBe(0)
    expect(h.stored.get(SESSION_SECRETS.phone)).not.toBe(before)
    expect((await h.call(status, {})).apple).toEqual({
      state: 'signed-in',
      since: T0.toISOString(),
      endedAt: null,
    })
    // A session held from before `since` was kept starts at the first touch or status read.
    await h.db.update(settings).set({ appleSince: null })
    await h.run('presence.appleTouch', minutes(120))
    expect((await h.call(status, {}, minutes(121))).apple.since).toBe(minutes(120).toISOString())
    // Not while paused or signed out.
    await h.call(setPaused, { paused: true })
    await h.run('presence.appleTouch', minutes(180))
    await h.call(setPaused, { paused: false })
    expect(h.helper.count('touch')).toBe(2)
    h.helper.fail = 'apple-refused'
    await h.run('presence.appleTouch', minutes(240))
    expect(h.stored.has(SESSION_SECRETS.phone)).toBe(false)
    expect((await h.call(status, {})).apple).toEqual({
      state: 'reauth',
      since: null,
      endedAt: minutes(240).toISOString(),
    })
    h.helper.fail = null
    await h.run('presence.appleTouch', minutes(300))
    expect(h.helper.count('touch')).toBe(3)
  })

  it('lets no device name, id, coordinate or session reach a log line, an event or an error', async () => {
    const h = await signedIn()
    const odd = 0.00012345
    // Device B: Device A is the home's named Wi-Fi device, which the status names on purpose.
    h.helper.deviceList = [fakeDevice('device-b', 'Device B', T0, odd, odd)]
    await h.call(appleDevices, {})
    await h.call(playSound, { deviceId: 'device-b' })
    const errors: unknown[] = []
    await h.call(playSound, { deviceId: 'device-q' }).catch((e: unknown) => errors.push(e))
    h.helper.fail = 'apple-failed'
    await h.call(appleDevices, { fresh: true })
    await h.call(playSound, { deviceId: 'device-b' })
    await h.run('presence.appleTouch', minutes(60))
    h.helper.fail = 'apple-refused'
    await h.run('presence.appleTouch', minutes(61))
    await h.call(setSettings, { awayAfterMinutes: 20 })
    const answers = [await h.call(status, {}), await h.statusOf()]
    const everything = JSON.stringify([h.emitted, h.lines, answers, errors.map(String)])
    expect(h.lines.length).toBeGreaterThan(4)
    for (const value of ['0.00012345', '1.2345e-4', 'Device B', 'device-b', 'device-q', 'fake-']) {
      expect(everything).not.toContain(value)
    }
  })
})
