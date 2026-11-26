// Nudge tracking (#146) on a fake clock: each of the five outcomes and the time to act, a lock's
// locked seconds (to an unlock that answers after the outcome), a tracking write that fails, a
// held start recorded once a day with its reason and no outcome, an untracked nudge that records
// nothing, and the 400-day prune in `core.auditTrim`. Synthetic portals, rooms and times only;
// the lights are the example's stand-ins.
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
import { nudgeOutcomes, nudges } from '../src/db/schema/core.ts'
import { coreJobs } from '../src/jobs/core-jobs.ts'
import { stepActionFits, type NudgeSettingsPatch } from '../src/nudges/settings.ts'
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
    description: 'A test portal whose master tracks two of its nudges.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      wants: z.object({
        stretchBy: TIME.describe('Stretch by'),
        laterBy: TIME.describe('Later by'),
        looseBy: TIME.describe('Loose by'),
      }),
      nudges: [
        // The default ladder (a message at 0, a cue at 20, the message and a cue at 45).
        nudge('stretch', { window: 60 }),
        nudge('later', { ladder: [{ kind: 'message', afterMinutes: 30 }] }),
        nudge('loose'),
      ],
      learns: { memory: false, outcomes: ['zorbtrack.stretch', 'zorbtrack.later'] },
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

async function setup(
  opts: { settings?: NudgeSettingsPatch; telegram?: boolean } = {},
): Promise<TestApp> {
  const t = await testApp({ plugins: [exampleTracked, zorbtrack], nudges: true, now: () => clock })
  if (opts.telegram !== false) await t.telegramStore.update({ mode: 'on', chatId: 7 })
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
          weekday: 3, // a Wednesday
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
    const before = await outcome(t, 'example.noteDue')
    expect(before).toMatchObject({ outcome: 'dismissed', resolvedBy: 'button', lockedSeconds: 0 })
    at('10:21')
    await tick(t)
    expect(await outcome(t, 'example.noteDue')).toEqual({ ...before, lockedSeconds: 21 * 60 })
  })

  it('a tracking write that fails never stops the end or the release', async () => {
    const t = await lockStarted()
    t.db.sqlite.exec('DROP TABLE nudge_outcomes')
    await press(t, 'example.noteDue', 'done')
    await vi.waitFor(async () => {
      const [run] = await t.db.orm.select().from(nudges)
      expect(run).toMatchObject({ state: 'ended', outcome: 'acted', unlockOwed: false })
    })
    expect(fakeLights.calls.filter((c) => c.action === 'unlock')).toHaveLength(1)
  })
  it('runs time to act from the first send, not the start, in the owner’s hour', async () => {
    const t = await setup()
    // Three hours ahead of the clock's UTC: 09:00 on the clock is 12:00 for the owner.
    await t.profile.update({ timeZone: 'Etc/GMT-3' })
    await on(t, 'later', '12:00')
    await tick(t)
    at('09:30')
    await tick(t)
    at('09:40')
    await press(t, 'zorbtrack.later', 'done')
    expect(await outcome(t, 'zorbtrack.later')).toMatchObject({
      outcome: 'acted',
      seconds: 600,
      hour: 12,
      firstSentAt: `${DAY}T09:30:00.000Z`,
    })
  })
})

describe('held and untracked runs', () => {
  it('records a start held by the budget once a day, then the run that starts later', async () => {
    const t = await setup({ settings: { daily: 0 } })
    await on(t, 'stretch')
    for (let m = 0; m < 10; m++) {
      at(`09:0${String(m)}`)
      await tick(t)
    }
    expect(await outcomes(t, 'zorbtrack.stretch')).toEqual([
      expect.objectContaining({ held: 'budget', run: null, outcome: null, steps: 0 }),
    ])
    at('09:30')
    await t.nudgeSettings?.update({ daily: 5 }, stepActionFits(t.host), clock)
    await tick(t)
    const [run] = await t.db.orm.select().from(nudges).where(eq(nudges.name, 'zorbtrack.stretch'))
    expect(await outcomes(t, 'zorbtrack.stretch')).toEqual([
      expect.objectContaining({ held: null, run: run?.id, outcome: null, steps: 1, hour: 9 }),
    ])
  })

  it('records the budget, no Telegram and a switch-off as reasons with no outcome', async () => {
    const budget = await setup({ settings: { daily: 0 } })
    await on(budget, 'stretch')
    await tick(budget)
    await tick(budget)
    expect(await outcomes(budget, 'zorbtrack.stretch')).toEqual([
      expect.objectContaining({ held: 'budget', outcome: null, run: null }),
    ])

    const silent = await setup({ telegram: false })
    await on(silent, 'stretch')
    await tick(silent)
    at('10:00')
    await tick(silent)
    expect(await outcome(silent, 'zorbtrack.stretch')).toMatchObject({
      held: 'no-telegram',
      outcome: null,
      steps: 0,
    })

    at('09:00')
    const off = await setup()
    await on(off, 'later')
    await tick(off)
    at('09:10')
    await off.masters.update(zorbtrack, { nudges: { 'zorbtrack.later': { on: false } } })
    await tick(off)
    expect(await outcome(off, 'zorbtrack.later')).toMatchObject({ held: 'off', outcome: null })
  })

  it('records nothing for a nudge its master does not track, and no text anywhere', async () => {
    const t = await setup()
    await on(t, 'loose')
    await on(t, 'stretch')
    await tick(t)
    await press(t, 'zorbtrack.loose', 'done')
    await press(t, 'zorbtrack.stretch', 'done')
    expect(await t.db.orm.select({ name: nudges.name }).from(nudges)).toHaveLength(2)
    const rows = await t.db.orm.select().from(nudgeOutcomes)
    expect(rows.map((r) => r.name)).toEqual(['zorbtrack.stretch'])
    expect(JSON.stringify(rows)).not.toMatch(/Synthetic text|room-/)
  })
})

describe('the prune', () => {
  it('core.auditTrim drops the rows of days more than 400 days ago', async () => {
    at('09:00', '2031-02-06')
    const t = await setup()
    const row = (day: string) => ({
      name: 'zorbtrack.stretch',
      portal: 'zorbtrack',
      day,
      weekday: 1,
    })
    // 2031-02-06 less 400 days is 2030-01-02.
    await t.db.orm
      .insert(nudgeOutcomes)
      .values([row('2030-01-01'), row('2030-01-02'), row('2031-02-05')])
    const job = coreJobs({
      db: t.db,
      paths: { blobs: '/nowhere', backups: '/nowhere' },
      key: Buffer.alloc(32),
      log: silentLogger(),
      daily: t.daily,
      ...(t.nudges === undefined ? {} : { nudges: t.nudges }),
    }).find((j) => j.name === 'core.auditTrim')
    await job?.run(new AbortController().signal, clock)
    const left = await t.db.orm.select({ day: nudgeOutcomes.day }).from(nudgeOutcomes)
    expect(left.map((r) => r.day)).toEqual(['2030-01-02', '2031-02-05'])
  })
})
