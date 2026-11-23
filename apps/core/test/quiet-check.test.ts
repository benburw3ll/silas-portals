// A portal going quiet gets one question (#513), on a fake clock with synthetic portals and days:
// the rule (10 of 28 used, none of the last 5), once per portal per 30 days whatever the answer,
// one a night, never while the switch is off, never a portal without `knows.active` or
// `learns.quiet`, and no AI. Synthetic portals and days only.
import {
  defineManifest,
  defineMaster,
  definePlugin,
  masterProblems,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { CHECKIN_KIND, QuietCheck, quietVerdict, QuietSwitch } from '../src/coach/quiet.ts'
import { coreJobs } from '../src/jobs/core-jobs.ts'
import { Scheduler } from '../src/jobs/scheduler.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { addDays } from '../src/time.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'

const TODAY = '2030-02-01'
let clock = new Date(`${TODAY}T02:40:00.000Z`)
/** The 28 days the check looks at, oldest first: 2030-01-04 to 2030-01-31. */
/** The clock `n` days after TODAY, at the job's time. */
const at = (n: number) => {
  clock = new Date(`${addDays(TODAY, n)}T02:40:00.000Z`)
}
afterEach(() => {
  at(0)
})
const DAYS = Array.from({ length: 28 }, (_, i) => addDays(TODAY, i - 28))

/** A portal used on the days given, with or without `learns.quiet` and `knows.active`. */
const portal = (
  id: string,
  used: readonly string[],
  opts: { quiet?: boolean; active?: boolean } = {},
): PluginDef =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: `Example ${id}`,
      version: '0.1.0',
      description: 'A test portal.',
      apiVersion: SDK_API_VERSION,
      master: defineMaster({
        learns: { memory: false, outcomes: [], ...(opts.quiet === false ? {} : { quiet: true }) },
      }),
    }),
    knows: {
      dailyLine: () => null,
      ...(opts.active === false ? {} : { active: (day: string) => used.includes(day) }),
    },
  })

/** Used on the first `n` days of the 28, so the last ones are quiet. */
const first = (n: number) => DAYS.slice(0, n)

async function setup(plugins: readonly PluginDef[], on = true) {
  const t = await testApp({ plugins, now: () => clock })
  const sw = new QuietSwitch(t.db)
  if (on) await sw.set(true)
  const check = new QuietCheck({
    db: t.db,
    host: t.host,
    log: silentLogger(),
    timeZone: () => 'UTC',
    switch: sw,
    file: (input) => t.proposals.propose(input, 'core'),
  })
  return { t, sw, check }
}
const filed = async (t: TestApp) =>
  (await t.proposals.store.pending()).filter((p) => p.kind === CHECKIN_KIND)

describe('the quiet rule', () => {
  it('asks at 10 used days with the last 5 quiet; unknown days count against it', () => {
    const days = (used: number, tail: (boolean | null)[]) => [
      ...Array.from({ length: 28 - tail.length }, (_, i) => i < used),
      ...tail,
    ]
    const quiet5 = [false, false, false, false, false]
    expect(quietVerdict(days(12, quiet5))).toMatchObject({ ask: true, usedDays: 12, quietDays: 16 })
    expect(quietVerdict(days(10, quiet5)).ask).toBe(true)
    expect(quietVerdict(days(9, quiet5)).ask).toBe(false)
    expect(quietVerdict(days(12, [false, false, false, false, true])).ask).toBe(false)
    expect(quietVerdict(days(12, [false, null, false, false, false])).ask).toBe(false)
    // Three unknown days still judge; a fourth skips the portal that night.
    const unknown = (n: number) => [
      ...Array.from({ length: n }, () => null),
      ...days(13, quiet5).slice(n),
    ]
    expect(quietVerdict(unknown(3))).toMatchObject({ skip: false, ask: true })
    expect(quietVerdict(unknown(4))).toMatchObject({ skip: true, ask: false })
  })
})

describe('core.quietCheck', () => {
  it('files one checkin for a portal used on 12 of 28 days and none of the last 5', async () => {
    const twelve = portal('zorbulon', first(12))
    const nine = portal('glim', first(9))
    const recent = portal('blink', [...first(10), DAYS[26] ?? ''])
    const { t, check } = await setup([twelve, nine, recent])
    const id = await check.run(clock)
    expect(id).not.toBeNull()
    const rows = await filed(t)
    expect(rows).toMatchObject([
      {
        kind: 'checkin',
        portal: 'zorbulon',
        from: 'silas',
        title: 'You have not used Example zorbulon for 16 days',
        why: 'Used on 12 of the last 28 days, none of the last 16.',
      },
    ])
    expect(JSON.parse(rows[0]?.payload ?? '')).toEqual({
      portal: 'zorbulon',
      usedDays: 12,
      quietDays: 16,
    })
    expect(t.fakeAi.requests).toEqual([])
  })

  it('asks one portal a night, the most used first, and none again within 30 days', async () => {
    // Used again after today too, so the rule would ask each of them on the later nights.
    const later = Array.from({ length: 15 }, (_, i) => addDays(TODAY, i + 1))
    const { t, check } = await setup([
      portal('glim', [...first(11), ...later]),
      portal('zorbulon', [...first(14), ...later]),
    ])
    await check.run(clock)
    expect((await filed(t)).map((p) => p.portal)).toEqual(['zorbulon'])
    const [asked] = await filed(t)
    await t.proposals.reject(asked?.id ?? 0, 'hub')
    // The next night: the other portal, never zorbulon again, whatever the answer was.
    at(1)
    await check.run(clock)
    expect((await filed(t)).map((p) => p.portal)).toEqual(['glim'])
    // Day 29: both are quiet again, but zorbulon's was declined and glim's expired unanswered.
    at(29)
    await t.proposals.expireDue()
    expect(await check.run(clock)).toBeNull()
    // Day 31: zorbulon was asked 31 days ago, so it may be asked again; glim 30 days ago, not yet.
    at(31)
    await check.run(clock)
    expect((await filed(t)).map((p) => p.portal)).toEqual(['zorbulon'])
  })

  it('does nothing while the switch is off', async () => {
    const { t, sw, check } = await setup([portal('zorbulon', first(12))], false)
    expect(await sw.get()).toBe(false)
    expect(await check.run(clock)).toBeNull()
    expect(await filed(t)).toEqual([])
  })

  it('never asks a portal without learns.quiet or knows.active', async () => {
    const { t, check } = await setup([
      portal('zorbulon', first(12), { quiet: false }),
      portal('glim', first(12), { active: false, quiet: false }),
    ])
    expect(await check.run(clock)).toBeNull()
    expect(await filed(t)).toEqual([])
  })

  it('judges a caught-up night from now, not from the night it missed (#1078)', async () => {
    // Core was off at TODAY's 02:40 and starts three days later at noon.
    const now = new Date(`${addDays(TODAY, 3)}T12:00:00.000Z`)
    const window = Array.from({ length: 28 }, (_, i) => addDays(TODAY, i - 25))
    const asked: string[] = []
    const zorbulon: PluginDef = {
      ...portal('zorbulon', []),
      knows: {
        dailyLine: () => null,
        active: (day: string) => {
          asked.push(day)
          return window.slice(0, 12).includes(day)
        },
      },
    }
    const { t, check } = await setup([zorbulon, portal('glim', [])])
    // A question about another portal 6 hours before the missed slot.
    clock = new Date(`${addDays(TODAY, -1)}T20:40:00.000Z`)
    await t.proposals.propose(
      {
        kind: CHECKIN_KIND,
        portal: 'glim',
        from: 'silas',
        title: 'You have not used Example glim for 5 days',
        why: 'Used on 10 of the last 28 days, none of the last 5.',
        payload: { portal: 'glim', usedDays: 10, quietDays: 5 },
      },
      'core',
    )
    clock = new Date(`${TODAY}T01:40:00.000Z`)
    const scheduler = new Scheduler({
      db: t.db,
      log: silentLogger(),
      scrubber: new Scrubber(),
      now: () => clock,
      timeZone: () => 'UTC',
    })
    const job = coreJobs({
      db: t.db,
      paths: { blobs: 'unused', backups: 'unused' },
      key: Buffer.alloc(32),
      log: silentLogger(),
      daily: t.daily,
      quiet: check,
      now: () => clock,
    }).find((j) => j.name === 'core.quietCheck')
    if (job === undefined) throw new Error('no quiet check job')
    await scheduler.add(job)
    clock = now
    scheduler.tick()
    await scheduler.idle()
    // The 28 days ending the day before now, and the old question no longer ends the night.
    expect(asked).toEqual(window)
    expect((await filed(t)).map((p) => p.portal)).toEqual(['glim', 'zorbulon'])
  })

  it('masterProblems refuses learns.quiet without knows.active', () => {
    const master = defineMaster({ learns: { memory: false, outcomes: [], quiet: true } })
    const own = { actions: [], commands: [] }
    expect(masterProblems('zorbulon', master, { ...own, active: false })).toEqual([
      'master "learns.quiet" needs the plugin\'s knows.active',
    ])
    expect(masterProblems('zorbulon', master, { ...own, active: true })).toEqual([])
  })
})
