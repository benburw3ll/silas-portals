// The nudge engine (#145, ADR-0033) on a fake clock: the default ladder, the lock ladder and
// every way it ends, the owed unlock, a restart, the buttons, any hour, the budget, a dodge and
// the events. The lights are the example's stand-ins (plugins/example/server/lights.ts), never a
// real portal. Synthetic portals, rooms and times only.
import {
  defineManifest,
  defineMaster,
  definePlugin,
  SDK_API_VERSION,
  type MasterNudge,
  type PluginDef,
} from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { nudges } from '../src/db/schema/core.ts'
import type { BusEvent } from '../src/events/bus.ts'
import { declaredNudges, NudgeEngine } from '../src/nudges/engine.ts'
import { stepActionFits, type NudgeSettingsPatch } from '../src/nudges/settings.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { fakeLights } from '../../../plugins/example/server/lights.ts'
import { examplePlugin, silentLogger, testApp, type TestApp } from './helpers.ts'

const DAY = '2030-01-02'
let clock = new Date(`${DAY}T09:00:00.000Z`)
const at = (hhmm: string, day = DAY) => {
  clock = new Date(`${day}T${hhmm}:00.000Z`)
}

let metNow = false
const TIME = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable()
  .default(null)

const stretch: MasterNudge = {
  name: 'zorbulon.stretch',
  title: 'Stretch',
  description: 'A stretch by its time.',
  text: 'Time to **stretch**.',
  startAt: { want: 'stretchBy' },
  // Deprecated and ignored (ADR-0066): it still runs inside them, as the 23:30 test shows.
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- the old field still loads (ADR-0066)
  quietHours: { from: '23:00', to: '06:00' },
}
const tidy: MasterNudge = {
  name: 'zorbulon.tidy',
  title: 'Tidy',
  description: 'Holds a room for an hour.',
  text: 'Time to tidy.',
  startAt: { want: 'tidyBy' },
  window: 60,
  ladder: [{ kind: 'lock', afterMinutes: 0 }],
}
/** A lock that comes 40 minutes in, inside a 60-minute window. */
const wind: MasterNudge = {
  name: 'zorbulon.wind',
  title: 'Wind down',
  description: 'A message, then a lock.',
  text: 'Time to wind down.',
  startAt: { want: 'tidyBy' },
  window: 60,
  ladder: [
    { kind: 'message', afterMinutes: 0 },
    { kind: 'lock', afterMinutes: 40 },
  ],
}
const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Zorbulon',
    version: '0.1.0',
    description: 'A test portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      wants: z.object({
        stretchBy: TIME.describe('Stretch by this time'),
        tidyBy: TIME.describe('Tidy by this time'),
      }),
      nudges: [stretch, tidy, wind],
    }),
  }),
  knows: { dailyLine: () => null, met: () => metNow },
})

const sent = (t: TestApp) => t.fakeTelegram.delivered
const lights = (kind: 'cue' | 'lock' | 'unlock') =>
  fakeLights.calls.filter((c) => c.action === kind).map((c) => c.input)
const events = (t: TestApp) => {
  const seen: BusEvent[] = []
  t.bus.subscribe(['core.*'], (e) => {
    if (e.topic.startsWith('core.nudge')) seen.push(e)
  })
  return seen
}
const row = async (t: TestApp, name: string) =>
  (await t.db.orm.select().from(nudges).where(eq(nudges.name, name)))[0]

async function setup(
  opts: { values?: Record<string, unknown>; settings?: NudgeSettingsPatch } = {},
): Promise<TestApp> {
  const t = await testApp({ plugins: [examplePlugin, zorbulon], nudges: true, now: () => clock })
  await t.telegramStore.update({ mode: 'on', chatId: 7 })
  const fits = stepActionFits(t.host)
  await t.nudgeSettings?.update(
    {
      cueAction: 'example.fakeCue',
      lockAction: 'example.fakeLock',
      unlockAction: 'example.fakeUnlock',
      ...opts.settings,
    },
    fits,
    clock,
  )
  await t.masters.update(examplePlugin, {
    wants: { noteBy: '10:00' },
    may: { 'example.fakeLock': 'auto', 'example.fakeCue': 'auto' },
    nudges: { 'example.noteDue': { on: true, lock: { on: true, room: 'room-1' } } },
    ...opts.values,
  })
  return t
}

const tick = (t: TestApp) => t.nudges?.tick() ?? Promise.reject(new Error('no engine'))

beforeEach(() => {
  fakeLights.reset()
  metNow = false
  at('09:00')
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the default ladder', () => {
  it('climbs: a quiet message, a short cue when allowed, then the message again and a long cue', async () => {
    const t = await setup({ settings: { cueOn: true, cueRoom: 'room-2' } })
    const seen = events(t)
    await t.masters.update(zorbulon, {
      wants: { stretchBy: '09:00' },
      nudges: { 'zorbulon.stretch': { on: true } },
    })
    await tick(t)
    expect(sent(t)).toHaveLength(1)
    expect(sent(t)[0]).toMatchObject({ disable_notification: true })
    expect(JSON.stringify(sent(t)[0])).toMatch(/Done.*Snooze.*Not today/)
    at('09:20')
    await tick(t)
    expect(lights('cue')).toEqual([{ room: 'room-2', strength: 'short' }])
    at('09:45')
    await tick(t)
    expect(sent(t)).toHaveLength(2)
    expect(sent(t)[1]).not.toHaveProperty('disable_notification')
    expect(lights('cue')).toEqual([
      { room: 'room-2', strength: 'short' },
      { room: 'room-2', strength: 'long' },
    ])
    // Started once, with names, a day, a switch and a time: no text and no key.
    expect(seen.map((e) => e.payload)).toEqual([
      {
        nudge: 'zorbulon.stretch',
        portal: 'zorbulon',
        day: DAY,
        lock: false,
        at: `${DAY}T09:00:00.000Z`,
      },
    ])
  })

  it('Snooze pauses it and picks up from the same step; Done ends it and says so', async () => {
    const t = await setup({ settings: { cueOn: true, cueRoom: 'room-2' } })
    await t.masters.update(zorbulon, {
      wants: { stretchBy: '09:00' },
      nudges: { 'zorbulon.stretch': { on: true } },
    })
    await tick(t)
    const press = async (button: string) => {
      const data = /wa:\d+:/.exec(JSON.stringify(sent(t).at(-1)))?.[0] ?? ''
      await t.alerts.press(7, undefined, `${data}${button}`, new AbortController().signal)
    }
    at('09:05')
    await press('snooze')
    at('09:20')
    await tick(t)
    expect(lights('cue')).toEqual([])
    at('09:35')
    await tick(t)
    expect(lights('cue')).toEqual([{ room: 'room-2', strength: 'short' }])
    at('10:00')
    await tick(t)
    expect(sent(t).filter((m) => m.text.includes('stretch'))).toHaveLength(2)
    await press('done')
    expect(await row(t, 'zorbulon.stretch')).toMatchObject({ state: 'ended', outcome: 'acted' })
    expect(sent(t).at(-1)?.text).toMatch(/Done: Stretch/)
  })
})

describe('the lock ladder', () => {
  const started = async (opts: Parameters<typeof setup>[0] = {}) => {
    at('10:00')
    const t = await setup(opts)
    const seen = events(t)
    await tick(t)
    expect(lights('lock')).toEqual([
      { room: 'room-1', key: `example.noteDue:${DAY}`, fadeMinutes: 10, colour: '#ff0000' },
    ])
    expect(lights('unlock')).toEqual([])
    return { t, seen }
  }
  const ended = async (t: TestApp, outcome: string, by: string) => {
    // A press doesn't wait for the release: it goes on beside the answer.
    await vi.waitFor(async () => {
      expect(await row(t, 'example.noteDue')).toMatchObject({
        state: 'ended',
        outcome,
        endedBy: by,
        unlockOwed: false,
      })
    })
    expect(lights('unlock')).toEqual([{ key: `example.noteDue:${DAY}` }])
  }

  it('ends by its event only once met is true for the nudge’s own day', async () => {
    at('21:00')
    const t = await setup({
      values: { wants: { noteBy: '21:00' } },
    })
    const seen = events(t)
    await tick(t)
    at('21:10')
    await t.host.call('example.addNote', { text: 'A synthetic note' })
    at('21:45')
    await tick(t)
    expect(sent(t).at(-1)?.text).toMatch(/a note/)
    // After midnight: today has no note, the nudge's own day does.
    at('00:30', '2030-01-03')
    await t.host.call('example.echo', { text: 'zorb' })
    await vi.waitFor(() => {
      expect(lights('unlock')).toHaveLength(1)
    })
    await ended(t, 'acted', 'event')
    expect(sent(t).at(-1)?.text).toMatch(/Done/)
    expect(seen.at(-1)?.payload).toEqual({
      nudge: 'example.noteDue',
      portal: 'example',
      day: DAY,
      lock: true,
      outcome: 'acted',
      by: 'event',
      seconds: 3.5 * 3600,
      lockedSeconds: 3.5 * 3600,
      at: '2030-01-03T00:30:00.000Z',
    })
  })

  it('counts the seconds a lock held, and 0 when the lock step was skipped (#685)', async () => {
    const { t, seen } = await started()
    at('10:25')
    await t.nudges?.press('example.noteDue', DAY, 'done')
    await ended(t, 'acted', 'button')
    expect(seen.at(-1)?.payload).toMatchObject({ seconds: 1500, lockedSeconds: 1500 })

    fakeLights.reset()
    at('10:00')
    const skipped = await setup({ settings: { cueOn: false } })
    await skipped.masters.update(examplePlugin, { may: { 'example.fakeLock': 'ask' } })
    const heard = events(skipped)
    await tick(skipped)
    expect(lights('lock')).toEqual([])
    at('10:40')
    await skipped.nudges?.press('example.noteDue', DAY, 'done')
    await vi.waitFor(async () => {
      expect(await row(skipped, 'example.noteDue')).toMatchObject({ state: 'ended' })
    })
    expect(heard.at(-1)?.payload).toMatchObject({ seconds: 2400, lockedSeconds: 0 })
  })

  it('does not end by its event while met is false', async () => {
    const { t } = await started()
    await t.host.call('example.echo', { text: 'zorb' })
    await t.nudges?.resolveBy('example.echoed')
    expect(await row(t, 'example.noteDue')).toMatchObject({ state: 'open', lockOpen: true })
  })

  it('unlocks on Done and on Not today, and the message says what happened', async () => {
    for (const [button, outcome, says] of [
      ['done', 'acted', /Done/],
      ['not', 'dismissed', /Not today/],
    ] as const) {
      fakeLights.reset()
      const { t } = await started()
      const answer = await t.nudges?.press('example.noteDue', DAY, button)
      expect(answer?.resolve).toBe(true)
      expect(answer?.text).toMatch(says)
      await ended(t, outcome, 'button')
    }
  })

  it('holds a lock past 22:00 and ends it with its day, and a window ends a lock nudge too', async () => {
    const { t } = await started()
    for (const hhmm of ['22:00', '23:30', '23:59']) {
      at(hhmm)
      await tick(t)
      expect(await row(t, 'example.noteDue')).toMatchObject({ state: 'open', lockOpen: true })
    }
    expect(lights('unlock')).toEqual([])
    at('00:00', '2030-01-03')
    await tick(t)
    await ended(t, 'expired', 'window')

    fakeLights.reset()
    at('09:00')
    const z = await setup()
    await z.masters.update(zorbulon, {
      wants: { tidyBy: '09:00' },
      nudges: { 'zorbulon.tidy': { on: true, lock: { on: true, room: 'room-3' } } },
    })
    await tick(z)
    expect(lights('lock')).toHaveLength(1)
    at('10:00')
    await tick(z)
    expect(await row(z, 'zorbulon.tidy')).toMatchObject({ outcome: 'expired', endedBy: 'window' })
    expect(lights('unlock')).toEqual([{ key: `zorbulon.tidy:${DAY}` }])
  })

  it('unlocks when the nudge or its lock is switched off, or its portal is disabled', async () => {
    for (const change of [
      { 'example.noteDue': { on: false } },
      { 'example.noteDue': { lock: { on: false } } },
      null,
    ]) {
      fakeLights.reset()
      const { t } = await started()
      at('10:05')
      if (change === null) {
        // The next core runs without the example portal.
        t.nudges?.stop()
        await engineOver(t, []).tick()
      } else {
        await t.masters.update(examplePlugin, { nudges: change })
        await tick(t)
      }
      await ended(t, 'dismissed', 'off')
    }
  })

  it('retries a failed unlock each minute until it answers, whatever the switches say', async () => {
    const { t } = await started()
    fakeLights.failUnlocks = 2
    await t.nudges?.press('example.noteDue', DAY, 'not')
    await vi.waitFor(() => {
      expect(fakeLights.failUnlocks).toBe(1)
    })
    expect(await row(t, 'example.noteDue')).toMatchObject({ state: 'ended', unlockOwed: true })
    await t.masters.update(examplePlugin, { nudges: { 'example.noteDue': { on: false } } })
    at('10:01')
    await tick(t)
    expect(await row(t, 'example.noteDue')).toMatchObject({ unlockOwed: true })
    at('10:02')
    await tick(t)
    await ended(t, 'dismissed', 'button')
  })

  it('a clean restart ends no lock and repeats no step; a lock asked for before a crash is asked again', async () => {
    const { t } = await started()
    t.nudges?.stop()
    at('10:01')
    await engineOver(t).tick()
    expect(lights('lock')).toHaveLength(1)
    expect(lights('unlock')).toEqual([])
    at('10:45')
    await engineOver(t).tick()
    await engineOver(t).tick()
    expect(sent(t).filter((m) => m.text.includes('a note'))).toHaveLength(1)
    expect(await row(t, 'example.noteDue')).toMatchObject({ state: 'open', step: 2 })
    // A crash between the lock's write and its call: the row says so, and the next core asks
    // again (the lock action is idempotent per key).
    await t.db.orm.update(nudges).set({ lockPending: true })
    await engineOver(t).tick()
    expect(lights('lock')).toHaveLength(2)
    expect(await row(t, 'example.noteDue')).toMatchObject({ lockPending: false, lockOpen: true })
  })

  it('skips a light step whose switch is off, has no room or whose action isn’t auto', async () => {
    for (const values of [
      { nudges: { 'example.noteDue': { on: true, lock: { on: false, room: 'room-1' } } } },
      { nudges: { 'example.noteDue': { on: true, lock: { on: true, room: null } } } },
      { may: { 'example.fakeLock': 'ask' as const } },
    ]) {
      fakeLights.reset()
      at('10:00')
      const t = await setup({ settings: { cueOn: false } })
      await t.masters.update(examplePlugin, values)
      await tick(t)
      expect(lights('lock')).toEqual([])
      expect(await row(t, 'example.noteDue')).toMatchObject({ state: 'open', lockOpen: false })
    }
    // The cue: off, no room, or not auto.
    for (const [settings, may] of [
      [{ cueOn: false, cueRoom: 'room-2' }, 'auto'],
      [{ cueOn: true, cueRoom: null }, 'auto'],
      [{ cueOn: true, cueRoom: 'room-2' }, 'ask'],
    ] as const) {
      fakeLights.reset()
      at('09:00')
      const t = await setup({ settings })
      await t.masters.update(examplePlugin, { may: { 'example.fakeCue': may } })
      await t.masters.update(zorbulon, {
        wants: { stretchBy: '09:00' },
        nudges: { 'zorbulon.stretch': { on: true } },
      })
      await tick(t)
      at('09:20')
      await tick(t)
      expect(lights('cue')).toEqual([])
    }
  })
})

describe('starting', () => {
  it('starts nothing and publishes core.nudgeDodged when the want is already met', async () => {
    const t = await setup({ values: { nudges: {} } })
    const seen = events(t)
    metNow = true
    await t.masters.update(zorbulon, {
      wants: { tidyBy: '09:00' },
      nudges: { 'zorbulon.tidy': { on: true, lock: { on: true, room: 'room-3' } } },
    })
    await tick(t)
    await tick(t)
    expect(lights('lock')).toEqual([])
    expect(await row(t, 'zorbulon.tidy')).toMatchObject({ state: 'ended', outcome: 'dodged' })
    expect(seen.map((e) => [e.topic, e.payload])).toEqual([
      [
        'core.nudgeDodged',
        {
          nudge: 'zorbulon.tidy',
          portal: 'zorbulon',
          day: DAY,
          lock: true,
          at: `${DAY}T09:00:00.000Z`,
        },
      ],
    ])
  })

  it('a nudge due at 23:30 starts then and takes its first step, and climbs at night', async () => {
    at('23:30')
    const t = await setup({ settings: { cueOn: true, cueRoom: 'room-2' } })
    await t.masters.update(zorbulon, {
      wants: { stretchBy: '23:30' },
      nudges: { 'zorbulon.stretch': { on: true } },
    })
    await tick(t)
    expect(await row(t, 'zorbulon.stretch')).toMatchObject({ state: 'open', step: 1 })
    expect(sent(t).filter((m) => m.text.includes('stretch'))).toHaveLength(1)
    at('23:50')
    await tick(t)
    expect(lights('cue')).toEqual([{ room: 'room-2', strength: 'short' }])
  })

  it('a lock ladder’s default window runs to the end of its day, and no lock outlives its day', async () => {
    at('10:00')
    const t = await setup({ values: { nudges: { 'example.noteDue': { on: true } } } })
    await tick(t)
    at('23:59')
    await tick(t)
    expect(await row(t, 'example.noteDue')).toMatchObject({ state: 'open' })
    at('00:00', '2030-01-03')
    await tick(t)
    expect(await row(t, 'example.noteDue')).toMatchObject({ outcome: 'expired', endedBy: 'window' })
    expect(lights('unlock')).toEqual([])
    // A lock whose 60-minute window runs past midnight still ends with its owner day.
    fakeLights.reset()
    at('23:30')
    const late = await setup({ values: { nudges: {} } })
    await late.masters.update(zorbulon, {
      wants: { tidyBy: '23:30' },
      nudges: { 'zorbulon.tidy': { on: true, lock: { on: true, room: 'room-3' } } },
    })
    await tick(late)
    expect(lights('lock')).toHaveLength(1)
    at('23:59')
    await tick(late)
    expect(await row(late, 'zorbulon.tidy')).toMatchObject({ state: 'open', lockOpen: true })
    at('00:00', '2030-01-03')
    await tick(late)
    expect(await row(late, 'zorbulon.tidy')).toMatchObject({
      outcome: 'expired',
      endedBy: 'window',
    })
    expect(lights('unlock')).toEqual([{ key: `zorbulon.tidy:${DAY}` }])
  })

  it('never locks after its owner day ends, even with a lock step due after midnight', async () => {
    at('23:30')
    const t = await setup({ values: { nudges: {} } })
    await t.masters.update(zorbulon, {
      wants: { tidyBy: '23:30' },
      nudges: { 'zorbulon.wind': { on: true, lock: { on: true, room: 'room-3' } } },
    })
    await tick(t)
    expect(sent(t).filter((m) => m.text.includes('wind down'))).toHaveLength(1)
    at('00:00', '2030-01-03')
    await tick(t)
    expect(await row(t, 'zorbulon.wind')).toMatchObject({ outcome: 'expired', endedBy: 'window' })
    at('00:10', '2030-01-03')
    await tick(t)
    expect(lights('lock')).toEqual([])
  })

  it('the global and the per-portal budgets hold a nudge back', async () => {
    const both = { stretchBy: '09:00', tidyBy: '09:00' }
    const on = {
      'zorbulon.stretch': { on: true },
      'zorbulon.tidy': { on: true, lock: { on: true, room: 'room-3' } },
    }
    const portal = await setup({ settings: { perPortal: 1 }, values: { nudges: {} } })
    await portal.masters.update(zorbulon, { wants: both, nudges: on })
    await tick(portal)
    expect((await portal.db.orm.select().from(nudges)).map((r) => r.name)).toEqual([
      'zorbulon.stretch',
    ])
    const daily = await setup({ settings: { daily: 1 }, values: { wants: { noteBy: '09:00' } } })
    await daily.masters.update(zorbulon, { wants: both, nudges: on })
    await tick(daily)
    expect(await daily.db.orm.select().from(nudges)).toHaveLength(1)
  })
})

describe('checks at load', () => {
  it('refuses a nudge resolved by an event its portal does not declare', () => {
    const odd = definePlugin({
      manifest: {
        ...zorbulon.manifest,
        master: defineMaster({
          nudges: [
            {
              name: 'zorbulon.odd',
              title: 'Odd',
              description: 'Resolved by nothing it declares.',
              text: 'Odd.',
              resolveOn: { topic: 'zorbulon.missing' },
            },
          ],
        }),
      },
      knows: { dailyLine: () => null },
    })
    expect(() => new PluginRegistry([odd])).toThrow(/not one of its own named events/)
  })
})

/** A second engine over the same database and clock, as the next core would make. */
function engineOver(t: TestApp, plugins: readonly PluginDef[] = t.host.registry.plugins) {
  const log = silentLogger()
  // The same hidden alerts the app registered: a nudge's message is only ever its own.
  const defs = [...declaredNudges(t.host.registry.plugins).keys()].flatMap(
    (n) => t.alerts.def(n) ?? [],
  )
  if (t.nudgeSettings === undefined) throw new Error('no nudge settings')
  return new NudgeEngine({
    db: t.db,
    plugins: () => plugins,
    host: t.host,
    alerts: t.alerts,
    defs,
    bus: t.bus,
    masters: t.masters,
    settings: t.nudgeSettings,
    timeZone: () => 'UTC',
    log,
    now: () => clock,
  })
}
