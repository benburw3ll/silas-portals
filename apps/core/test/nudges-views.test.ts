// The nudges' views (#145): GET /v1/nudges, PATCH /v1/nudges/settings and `cli nudges`. The
// example's dev-only nudge and stand-in lights; synthetic rooms and times only.
import { defineManifest, defineMaster, definePlugin, SDK_API_VERSION } from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { startCore } from '../src/core.ts'
import { nudges, settings } from '../src/db/schema/core.ts'
import { stepActionFits } from '../src/nudges/settings.ts'
import { formatNudge, listNudges, switchNudge } from '../src/ops/nudges.ts'
import { examplePlugin, tempHome, testApp, testConfig } from './helpers.ts'
import { goalsPortal } from './lock-fixture.ts'

const clock = new Date('2030-01-02T09:00:00.000Z')

/** A portal that keeps a score: it listens to the nudge events, so its widget may glance. */
const scorer = definePlugin({
  manifest: defineManifest({
    id: 'zorbscore',
    name: 'Zorbscore',
    version: '0.1.0',
    description: 'A test portal that keeps a score.',
    apiVersion: SDK_API_VERSION,
    listens: ['core.nudgeStarted'],
  }),
})

/** A portal whose one nudge has no goal time: its own code starts it (#1275). */
const cuer = definePlugin({
  manifest: defineManifest({
    id: 'zorbcue',
    name: 'Zorbcue',
    version: '0.1.0',
    description: 'A test portal that starts its own nudge.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      nudges: [
        {
          name: 'zorbcue.ring',
          title: 'Ring',
          description: 'A cue when a synthetic timer runs out.',
          text: 'Time is up.',
        },
      ],
    }),
  }),
})

describe('/v1/nudges', () => {
  it('says whether each nudge starts at a goal’s time, with its description (#1275)', async () => {
    const t = await testApp({ plugins: [examplePlugin, cuer], nudges: true, now: () => clock })
    const res = await t.call('GET', '/v1/nudges', { token: t.admin })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      nudges: { name: string; startsAtGoal: boolean; description: string; next: unknown }[]
    }
    const seen = body.nudges.map(({ name, startsAtGoal, description, next }) => ({
      ...{ name, startsAtGoal, description, next },
    }))
    expect(seen).toEqual([
      // A goal's time starts it, though none is set yet.
      {
        name: 'example.noteDue',
        startsAtGoal: true,
        description: 'Holds a room until a note is written.',
        next: null,
      },
      {
        name: 'zorbcue.ring',
        startsAtGoal: false,
        description: 'A cue when a synthetic timer runs out.',
        next: null,
      },
    ])
  })

  it('gives a listening portal the glance only, and refuses any other portal', async () => {
    const t = await testApp({ plugins: [examplePlugin, scorer], nudges: true, now: () => clock })
    await t.masters.update(examplePlugin, {
      wants: { noteBy: '10:00' },
      nudges: {
        'example.noteDue': { on: true, lock: { on: true, room: 'room-1', addLight: 'bulb-1' } },
      },
    })
    const token = async (id: string) =>
      (await t.tokens.create(`widget:${id}`, [`plugin:${id}`])).token
    const res = await t.call('GET', '/v1/nudges', { token: await token('zorbscore') })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      nudges: [
        {
          name: 'example.noteDue',
          portal: 'example',
          glyph: 'generic',
          title: 'Example',
          goal: 'A note is due',
          lock: true,
          nextStart: '2030-01-02T10:00:00.000Z',
          lockStep: true,
          time: '10:00',
          room: 'room-1',
          lights: ['bulb-1'],
          backAfter: { 'bulb-1': 5 },
          key: null,
          ownerGoals: false,
        },
      ],
      // No lights portal runs here: the lock action reads as Never, by its owner's id.
      lockAction: { action: 'hue.lock', portal: 'hue', may: 'never' },
      lock: { ready: false, why: 'missing' },
    })
    const other = await token('example')
    expect((await t.call('GET', '/v1/nudges', { token: other })).status).toBe(403)
    const settings = { token: await token('zorbscore'), body: { daily: 1 } }
    expect((await t.call('PATCH', '/v1/nudges/settings', settings)).status).toBe(403)
  })

  it('gives each owner goal its own glance entry by its key, and the hub one row per nudge (ADR-0094)', async () => {
    const goals = goalsPortal('zorbulon', { known: new Set(), done: new Set() })
    const t = await testApp({ plugins: [goals, scorer], nudges: true, now: () => clock })
    await t.masters.update(goals, {
      nudges: {
        'zorbulon.daily': {
          on: true,
          lock: { on: true },
          goals: {
            'item-b': { title: 'Item B', time: '02:00', addLight: 'bulb-b' },
            'item-a': { title: 'Item A', time: '23:00', addLight: 'bulb-a' },
          },
        },
      },
    })
    const token = (await t.tokens.create('widget:zorbscore', ['plugin:zorbscore'])).token
    const glance = (await (await t.call('GET', '/v1/nudges', { token })).json()) as {
      nudges: { name: string }[]
    }
    const entry = { name: 'zorbulon.daily', lock: true, lockStep: true, room: null }
    // 02:00 is before the 04:00 turn: the night that ends the day, so after 23:00.
    expect(glance.nudges.filter((n) => n.name === 'zorbulon.daily')).toMatchObject([
      {
        ...entry,
        goal: 'Item A',
        time: '23:00',
        nextStart: '2030-01-02T23:00:00.000Z',
        lights: ['bulb-a'],
        backAfter: { 'bulb-a': 5 },
        key: 'item-a',
        ownerGoals: true,
      },
      {
        ...entry,
        goal: 'Item B',
        time: '02:00',
        nextStart: '2030-01-03T02:00:00.000Z',
        lights: ['bulb-b'],
        key: 'item-b',
        ownerGoals: true,
      },
    ])
    const admin = (await (await t.call('GET', '/v1/nudges', { token: t.admin })).json()) as {
      nudges: { name: string }[]
    }
    expect(admin.nudges.filter((n) => n.name === 'zorbulon.daily')).toMatchObject([
      { key: null, ownerGoals: true, title: 'An item a day', next: null },
    ])
  })

  it('says whether a lock could run now, and why not: Ask, Never or ready at Auto (#673)', async () => {
    const t = await testApp({ plugins: [examplePlugin, scorer], nudges: true, now: () => clock })
    await t.nudgeSettings?.update(
      { lockAction: 'example.fakeLock', unlockAction: 'example.fakeUnlock' },
      stepActionFits(t.host),
      clock,
    )
    const token = (await t.tokens.create('widget:zorbscore', ['plugin:zorbscore'])).token
    const lock = async (admin = false) =>
      (
        (await (await t.call('GET', '/v1/nudges', { token: admin ? t.admin : token })).json()) as {
          lock: unknown
        }
      ).lock
    expect(await lock()).toEqual({ ready: false, why: 'ask' })
    await t.masters.update(examplePlugin, { may: { 'example.fakeLock': 'never' } })
    expect(await lock()).toEqual({ ready: false, why: 'never' })
    await t.masters.update(examplePlugin, { may: { 'example.fakeLock': 'auto' } })
    expect(await lock()).toEqual({ ready: true, why: null })
    expect(await lock(true)).toEqual({ ready: true, why: null })
  })

  it('lists each nudge with its switch, lock, room and next start, for admins only', async () => {
    const t = await testApp({ nudges: true, now: () => clock })
    const widget = (await t.tokens.create('widget:example', ['plugin:example'])).token
    expect((await t.call('GET', '/v1/nudges', { token: widget })).status).toBe(403)
    await t.masters.update(examplePlugin, {
      wants: { noteBy: '08:30' },
      nudges: { 'example.noteDue': { on: true, lock: { on: true, room: 'room-1' } } },
    })
    const res = await t.call('GET', '/v1/nudges', { token: t.admin })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { nudges: unknown[]; settings: unknown }
    expect(body.nudges).toEqual([
      {
        name: 'example.noteDue',
        title: 'A note is due',
        description: 'Holds a room until a note is written.',
        portal: 'example',
        on: true,
        share: null,
        lock: { on: true, room: 'room-1', lights: [], backAfter: {} },
        lockStep: true,
        voiceStep: false,
        saying: null,
        startsAtGoal: true,
        // 08:30 has passed, but its window (to the day's end) is open and it hasn't run: today.
        next: { day: '2030-01-02', time: '08:30' },
        nextStart: '2030-01-02T08:30:00.000Z',
        key: null,
        ownerGoals: false,
      },
    ])
    // Once it has run today: tomorrow.
    await t.nudges?.tick()
    const ran = (await (await t.call('GET', '/v1/nudges', { token: t.admin })).json()) as {
      nudges: { next: unknown }[]
    }
    expect(ran.nudges[0]?.next).toEqual({ day: '2030-01-03', time: '08:30' })
    // In the owner's zone (+05:45): 16:00 there, tomorrow (it ran today), is 10:15 UTC; off, none.
    await t.profile.update({ timeZone: 'Asia/Kathmandu' })
    await t.masters.update(examplePlugin, { wants: { noteBy: '16:00' } })
    const zoned = async () =>
      (
        (await (await t.call('GET', '/v1/nudges', { token: t.admin })).json()) as {
          nudges: { nextStart: string | null }[]
        }
      ).nudges[0]?.nextStart
    expect(await zoned()).toBe('2030-01-03T10:15:00.000Z')
    await t.masters.update(examplePlugin, { nudges: { 'example.noteDue': { on: false } } })
    expect(await zoned()).toBeNull()
    expect(body.settings).toMatchObject({
      daily: 5,
      perPortal: 2,
      cueOn: false,
      lockAction: 'hue.lock',
    })
    expect(body.settings).not.toHaveProperty('quietHours')
  })

  it('keeps today as the next start when only a started run (#525) ran today', async () => {
    let now = clock
    const t = await testApp({ nudges: true, now: () => now })
    await t.masters.update(examplePlugin, {
      wants: { noteBy: '10:00' },
      nudges: { 'example.noteDue': { on: true } },
    })
    // A run the portal started with its own key: the timed one still starts at 10:00 today.
    expect(await t.nudges?.startRun('example.noteDue', 'note-7', { portal: 'example' })).toEqual({
      started: true,
    })
    const res = await t.call('GET', '/v1/nudges', { token: t.admin })
    const body = (await res.json()) as { nudges: { next: unknown; nextStart: unknown }[] }
    expect(body.nudges[0]?.next).toEqual({ day: '2030-01-02', time: '10:00' })
    expect(body.nudges[0]?.nextStart).toBe('2030-01-02T10:00:00.000Z')
    // And the engine does start the timed run then, beside the started one.
    now = new Date('2030-01-02T10:00:00.000Z')
    await t.nudges?.tick()
    const keys = (await t.db.orm.select({ key: nudges.key }).from(nudges)).map((r) => r.key)
    expect(keys.sort()).toEqual(['2030-01-02', 'note-7'])
  })

  it('takes only step actions that fit: a portal’s write with the step’s input, unlock beside lock', async () => {
    const t = await testApp({ nudges: true, now: () => clock })
    const patch = (body: unknown) =>
      t.call('PATCH', '/v1/nudges/settings', { token: t.admin, body })
    for (const body of [
      { lockAction: 'example.echo' }, // a read
      { lockAction: 'example.addNote' }, // a write without the lock's input
      { unlockAction: 'example.nudge' }, // takes `{ key }`, but a read
      { cueAction: 'core.unknown' },
      { lockAction: 'example.fakeLock' }, // its unlock (hue.unlock) is in another portal
      { daily: -1 },
      { quietHours: null }, // no quiet hours (ADR-0066)
      { quietHours: { start: '22:00', end: '07:00' } },
    ]) {
      expect((await patch(body)).status).toBe(400)
    }
    const res = await patch({
      lockAction: 'example.fakeLock',
      unlockAction: 'example.fakeUnlock',
      cueAction: 'example.fakeCue',
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ lockAction: 'example.fakeLock' })
  })

  it('reads a saved row that still holds quietHours with its other fields, and drops it on the next change', async () => {
    const t = await testApp({ nudges: true, now: () => clock })
    const old = { quietHours: { start: '22:00', end: '07:00' }, daily: 3, snoozeMinutes: 45 }
    await t.db.orm
      .insert(settings)
      .values({ owner: 'nudges', key: 'settings', value: old, updatedAt: clock.toISOString() })
    const read = async () =>
      (
        (await (await t.call('GET', '/v1/nudges', { token: t.admin })).json()) as {
          settings: Record<string, unknown>
        }
      ).settings
    expect(await read()).toMatchObject({ daily: 3, snoozeMinutes: 45, perPortal: 2 })
    expect(await read()).not.toHaveProperty('quietHours')
    const res = await t.call('PATCH', '/v1/nudges/settings', {
      token: t.admin,
      body: { perPortal: 1 },
    })
    expect(res.status).toBe(200)
    const [row] = await t.db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, 'nudges'), eq(settings.key, 'settings')))
    expect(row?.value).toMatchObject({ daily: 3, snoozeMinutes: 45, perPortal: 1 })
    expect(row?.value).not.toHaveProperty('quietHours')
  })
})

describe('cli nudges', () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  it('lists each nudge with its switch and switches one on and off', async () => {
    const home = await tempHome()
    cleanup = home.cleanup
    const config = testConfig(home.home, { devPlugins: true })
    const core = await startCore(config, { stdout: false, plugins: [examplePlugin] })
    await core.stop('test')
    const lines = async () => (await listNudges(config, [examplePlugin], clock)).map(formatNudge)
    expect(await lines()).toEqual(['example.noteDue=off  lock off, room none  (A note is due)'])
    await switchNudge(config, 'example.noteDue', true, [examplePlugin])
    expect(await lines()).toEqual(['example.noteDue=on  lock off, room none  (A note is due)'])
    await switchNudge(config, 'example.noteDue', false, [examplePlugin])
    expect((await listNudges(config, [examplePlugin], clock))[0]?.on).toBe(false)
    // Its name only: never its lock or room.
    await expect(
      switchNudge(config, 'example.noteDue.lock', true, [examplePlugin]),
    ).rejects.toThrow(/isn't a nudge's name/)
  })
})
