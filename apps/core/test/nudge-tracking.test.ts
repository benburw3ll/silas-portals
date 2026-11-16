// Nudge tracking (#146) on a fake clock: each of the five outcomes and the time to act, and a
// lock's locked seconds, to an unlock that answers after the outcome. Synthetic portals, rooms and
// times only; the lights are the example's stand-ins.
import {
  defineManifest,
  defineMaster,
  definePlugin,
  SDK_API_VERSION,
  type MasterNudge,
  type PluginDef,
} from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { nudgeOutcomes } from '../src/db/schema/core.ts'
import { stepActionFits, type NudgeSettingsPatch } from '../src/nudges/settings.ts'
import { fakeLights } from '../../../plugins/example/server/lights.ts'
import { examplePlugin, testApp, type TestApp } from './helpers.ts'

// 2030-01-02 is a Wednesday: weekday 3.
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
const nudge = (name: string, extra: Partial<MasterNudge> = {}): MasterNudge => ({
  name: `zorbtrack.${name}`,
  title: name,
  description: 'A synthetic nudge.',
  text: 'Synthetic text that is never tracked.',
  startAt: { want: `${name}By` },
  ...extra,
})
const zorbtrack = definePlugin({
  manifest: defineManifest({
    id: 'zorbtrack',
    name: 'Zorbtrack',
    version: '0.1.0',
    description: 'A test portal whose master tracks its nudge.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      wants: z.object({ stretchBy: TIME.describe('Stretch by') }),
      // The default ladder (a message at 0, a cue at 20, the message and a cue at 45).
      nudges: [nudge('stretch', { window: 60 })],
      learns: { memory: false, outcomes: ['zorbtrack.stretch'] },
    }),
  }),
  knows: { dailyLine: () => null, met: () => metNow },
})

/** The example portal, its lock nudge tracked as a real master's would be. */
const master = examplePlugin.manifest.master
const exampleTracked: PluginDef = {
  ...examplePlugin,
  manifest: {
    ...examplePlugin.manifest,
    master: { ...master, learns: { memory: false, outcomes: ['example.noteDue'] } },
  },
}

async function setup(opts: { settings?: NudgeSettingsPatch } = {}): Promise<TestApp> {
  const t = await testApp({ plugins: [exampleTracked, zorbtrack], nudges: true, now: () => clock })
  await t.telegramStore.update({ mode: 'on', chatId: 7 })
  await t.nudgeSettings?.update(
    {
      cueAction: 'example.fakeCue',
      lockAction: 'example.fakeLock',
      unlockAction: 'example.fakeUnlock',
      ...opts.settings,
    },
    stepActionFits(t.host),
    clock,
  )
  await t.masters.update(exampleTracked, { may: { 'example.fakeLock': 'auto' } })
  return t
}
const on = (t: TestApp, name: string, want = '09:00') =>
  t.masters.update(zorbtrack, {
    wants: { [`${name}By`]: want },
    nudges: { [`zorbtrack.${name}`]: { on: true } },
  })
const tick = (t: TestApp) => t.nudges?.tick() ?? Promise.reject(new Error('no engine'))
const press = (t: TestApp, name: string, button: string) => t.nudges?.press(name, DAY, button)
const outcomes = (t: TestApp, name: string) =>
  t.db.orm.select().from(nudgeOutcomes).where(eq(nudgeOutcomes.name, name))
const outcome = async (t: TestApp, name: string) => (await outcomes(t, name))[0]

/** The example's lock nudge, started at 10:00 with its room locked. */
async function lockStarted(): Promise<TestApp> {
  at('10:00')
  const t = await setup()
  const noteDue = { on: true, lock: { on: true, room: 'room-1' } }
  await t.masters.update(exampleTracked, {
    wants: { noteBy: '10:00' },
    nudges: { 'example.noteDue': noteDue },
  })
  await tick(t)
  return t
}

beforeEach(() => {
  fakeLights.reset()
  metNow = false
  at('09:00')
})

describe('outcomes', () => {
  it('records acted by Done with its time to act, dismissed, snoozed and ignored', async () => {
    // Each case: what happens after the first message at 09:00 (a press at a time, or a tick).
    const cases: [[string, string][], Record<string, unknown>][] = [
      [[['09:12', 'done']], { outcome: 'acted', resolvedBy: 'button', seconds: 720, steps: 1 }],
      [[['09:00', 'not']], { outcome: 'dismissed', resolvedBy: 'button', seconds: null }],
      [
        [
          ['09:05', 'snooze'],
          ['10:00', 'tick'],
        ],
        { outcome: 'snoozed', resolvedBy: null, seconds: null, snoozes: 1 },
      ],
      [
        // The cue is off, so only the two messages went.
        [
          ['09:20', 'tick'],
          ['09:45', 'tick'],
          ['10:00', 'tick'],
        ],
        { outcome: 'ignored', resolvedBy: null, seconds: null, steps: 2, snoozes: 0 },
      ],
    ]
    for (const [moves, expected] of cases) {
      at('09:00')
      const t = await setup()
      await on(t, 'stretch')
      await tick(t)
      for (const [hhmm, move] of moves) {
        at(hhmm)
        await (move === 'tick' ? tick(t) : press(t, 'zorbtrack.stretch', move))
      }
      expect(await outcomes(t, 'zorbtrack.stretch')).toEqual([
        expect.objectContaining({
          portal: 'zorbtrack',
          day: DAY,
          weekday: 3,
          hour: 9,
          firstSentAt: `${DAY}T09:00:00.000Z`,
          held: null,
          lockedSeconds: null,
          ...expected,
        }),
      ])
    }
  })

  it('records acted by its event, and dodged with no steps and no time to act', async () => {
    const t = await lockStarted()
    at('10:30')
    await t.host.call('example.addNote', { text: 'A synthetic note' })
    await t.host.call('example.echo', { text: 'zorb' })
    await vi.waitFor(async () => {
      expect(await outcome(t, 'example.noteDue')).toMatchObject({
        outcome: 'acted',
        resolvedBy: 'event',
        seconds: 1800,
        steps: 1,
        lockedAt: `${DAY}T10:00:00.000Z`,
        lockedSeconds: 1800,
      })
    })

    at('09:00')
    const d = await setup()
    metNow = true
    await on(d, 'stretch')
    await tick(d)
    await tick(d)
    expect(await outcomes(d, 'zorbtrack.stretch')).toEqual([
      expect.objectContaining({ outcome: 'dodged', steps: 0, seconds: null, hour: null }),
    ])
  })

  it('counts a lock to an unlock that answers after the outcome, and changes only that', async () => {
    const t = await lockStarted()
    fakeLights.failUnlocks = 1
    at('10:20')
    await press(t, 'example.noteDue', 'not')
    await vi.waitFor(() => {
      expect(fakeLights.failUnlocks).toBe(0)
    })
    expect(await outcome(t, 'example.noteDue')).toMatchObject({ lockedSeconds: 0 })
    at('10:21')
    await tick(t)
    expect(await outcome(t, 'example.noteDue')).toMatchObject({
      outcome: 'dismissed',
      resolvedBy: 'button',
      lockedSeconds: 21 * 60,
    })
  })
})
