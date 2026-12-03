// Find My's phone (#1375): the job pulls Device A's last location through the fake helper, on its
// minutes, and the fix path moves the owner only when a second pull agrees. Nothing is pulled while
// paused, signed out, with no device picked or no place named; an old location is ignored; a
// failure reads by its kind. Place A at latitude 0, longitude 0; the fake helper only.
import { describe, expect, it } from 'vitest'
import {
  appleDevices,
  appleSignIn,
  appleSignOut,
  findMy,
  savePlace,
  setPaused,
  setSettings,
  status,
} from '../contract.ts'
import { SESSION_SECRETS } from '../server/apple/sign-in.ts'
import { RAW_KEEP_MS } from '../server/index.ts'
import { fixes } from '../server/schema.ts'
import { fakeLocation } from './fake-helper.ts'
import { home, minutes } from './home.ts'

// Made up, and put together at run time so no scanner takes them for real ones.
const APPLE_ID = ['someone', 'example.com'].join('@')
const PASSWORD = ['not', 'a', 'real', 'one'].join('-')
/** About 550 m north of Place A: outside its 150 m. */
const OUTSIDE = 0.005

type Home = ReturnType<typeof home>
const topics = (e: { topic: string }[]) => e.map((x) => x.topic)

const signIn = (h: Home) =>
  h.call(appleSignIn, { account: 'phone', appleId: APPLE_ID, password: PASSWORD })

/** Place A, the phone account signed in and Device A picked. */
async function ready(opts: { place?: boolean } = {}) {
  const h = home({ named: null })
  const placed =
    opts.place === false
      ? null
      : await h.call(savePlace, { label: 'Place A', lat: 0, lon: 0, radiusM: 150 })
  h.helper.needsCode = false
  await signIn(h)
  await h.call(setSettings, { phoneDeviceId: 'device-a' })
  return { h, a: placed?.places[0]?.id ?? '' }
}

/** Device A's last location, as Find Devices has it. */
const located = (h: Home, when: Date, lat = 0) => {
  h.helper.deviceList = [{ id: 'device-a', name: 'Device A', location: fakeLocation(when, lat) }]
}
const pull = (h: Home, n: number) => h.run('presence.phonePull', minutes(n))
const pulls = (h: Home) => h.helper.count('devices')

describe('Find My for the phone', () => {
  it('publishes presence.atPlace with Place A’s id once a second pull agrees, on its minutes', async () => {
    const { h, a } = await ready()
    located(h, minutes(0))
    await pull(h, 0)
    expect(pulls(h)).toBe(1)
    // The pull asks for the picked device's location alone (ADR-0036 decision 3).
    expect(h.helper.calls.at(-1)).toEqual({ op: 'devices', account: 'phone', deviceId: 'device-a' })
    expect(topics(h.emitted)).not.toContain('presence.atPlace')
    // Not due again until its minutes (10 by default) have passed.
    await pull(h, 9)
    expect(pulls(h)).toBe(1)
    located(h, minutes(10))
    await pull(h, 10)
    expect(pulls(h)).toBe(2)
    expect(h.emitted).toContainEqual({
      topic: 'presence.atPlace',
      payload: { placeId: a, at: minutes(10).toISOString() },
    })
    expect((await h.call(findMy, {}, minutes(11))).phone).toEqual({
      state: 'signed_in',
      canSignIn: true,
      deviceId: 'device-a',
      minutes: 10,
      last: { kind: 'at', placeId: a, at: minutes(10).toISOString() },
      seenAt: minutes(10).toISOString(),
      pulledAt: minutes(10).toISOString(),
      error: null,
    })
  })

  it('changes nothing on one pull outside every place after one inside, until a second agrees', async () => {
    const { h, a } = await ready()
    // The same reading pulled twice agrees with itself.
    located(h, minutes(0))
    await pull(h, 0)
    await pull(h, 10)
    expect(topics(h.emitted)).toContain('presence.atPlace')
    h.emitted.length = 0
    located(h, minutes(20), OUTSIDE)
    await pull(h, 20)
    expect(h.emitted).toEqual([])
    located(h, minutes(30), OUTSIDE)
    await pull(h, 30)
    expect(h.emitted).toContainEqual({
      topic: 'presence.leftPlace',
      payload: { placeId: a, at: minutes(30).toISOString() },
    })
  })

  it('pulls nothing while paused, signed out, with no device picked or no place named', async () => {
    const { h } = await ready()
    located(h, minutes(0))
    await h.call(setPaused, { paused: true })
    await pull(h, 0)
    await h.call(setPaused, { paused: false })
    await h.call(setSettings, { phoneDeviceId: null })
    await pull(h, 1)
    await h.call(setSettings, { phoneDeviceId: 'device-a' })
    await h.call(appleSignOut, { account: 'phone' })
    await pull(h, 2)
    expect(pulls(h)).toBe(0)
    const bare = await ready({ place: false })
    await pull(bare.h, 0)
    expect(pulls(bare.h)).toBe(0)
    // All set again: it pulls.
    await signIn(h)
    await pull(h, 3)
    expect(pulls(h)).toBe(1)
  })

  it('ignores a pulled location older than 24 hours', async () => {
    const { h } = await ready()
    located(h, new Date(minutes(0).getTime() - RAW_KEEP_MS - 60_000))
    await pull(h, 0)
    expect(pulls(h)).toBe(1)
    expect(await h.db.select().from(fixes)).toEqual([])
  })

  it('is failing by its kind until a pull works, and reads reauth_needed when Apple refuses', async () => {
    const { h } = await ready()
    located(h, minutes(0))
    h.helper.fail = 'timeout'
    await pull(h, 0)
    expect(await h.statusOf()).toEqual({
      state: 'failing',
      cause: "Find My didn't answer for the phone (timeout); the next pull tries again.",
    })
    h.helper.fail = null
    expect((await h.call(findMy, {})).phone.error).toBe('timeout')
    await pull(h, 10)
    expect(await h.statusOf()).toEqual({ state: 'ready' })
    h.helper.fail = 'apple-refused'
    await pull(h, 20)
    expect(h.stored.has(SESSION_SECRETS.phone)).toBe(false)
    expect((await h.call(status, {})).apple.phone).toBe('reauth_needed')
    expect(await h.statusOf()).toMatchObject({ state: 'needs-setup' })
  })

  it('lists the devices by id and name, keeps the other settings, and refuses while signed out', async () => {
    const { h } = await ready()
    located(h, minutes(0))
    expect(await h.call(appleDevices, {})).toEqual({
      devices: [{ id: 'device-a', name: 'Device A' }],
    })
    // The list names no device, so the helper reads no location for it.
    expect(h.helper.calls.at(-1)).toEqual({ op: 'devices', account: 'phone', deviceId: null })
    await h.call(setSettings, { awayAfterMinutes: 30, findMyMinutes: 5 })
    expect((await h.call(findMy, {})).phone).toMatchObject({ deviceId: 'device-a', minutes: 5 })
    expect((await h.call(status, {})).awayAfterMinutes).toBe(30)
    await h.call(appleSignOut, { account: 'phone' })
    await expect(h.call(appleDevices, {})).rejects.toMatchObject({
      code: 'signed_out',
      status: 409,
    })
  })

  it('lets no coordinate, device name or session reach an event, a log line or an answer', async () => {
    const { h } = await ready()
    const odd = 0.00012345
    located(h, minutes(0), odd)
    await pull(h, 0)
    located(h, minutes(10), odd)
    await pull(h, 10)
    located(h, minutes(20), OUTSIDE)
    h.helper.fail = 'apple-failed'
    await pull(h, 20)
    h.helper.fail = null
    const answers = [
      await h.call(findMy, {}, minutes(21)),
      await h.call(status, {}, minutes(21)),
      await h.statusOf(minutes(21)),
    ]
    const everything = JSON.stringify([h.emitted, h.lines, answers])
    expect(topics(h.emitted)).toContain('presence.atPlace')
    for (const value of ['0.00012345', '1.2345e-4', String(OUTSIDE), 'Device A', 'fake-']) {
      expect(everything).not.toContain(value)
    }
  })
})
