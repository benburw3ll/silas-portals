// The weight portal master (ADR-0025): its daily line, `met` for the weigh-in time and its lock
// nudge (#490), on synthetic rows and an invented time only.
import { masterProblems, windowOf, type MasterNudge } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { todayCheck } from '../contract.ts'
import { weightPlugin } from '../server/index.ts'
import { entries } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup(now = new Date('2026-03-05T14:00:00.000Z')) {
  const plugin = weightPlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({ db, now, owner: { timeZone: 'UTC' } })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, db, ctx, line }
}

describe('the weight master', () => {
  it('says whether the owner weighed in on the day', async () => {
    const { ctx, line } = setup()
    expect(await line()).toBeNull()
    await ctx.db.insert(entries).values({ day: '2026-03-01', lbs: 150, loggedAtText: 'x' })
    // In words, never a day key (#1442): the date, then "yesterday" on today's line.
    expect(await line()).toBe('No weigh-in yet; the last was on Sun, Mar 1.')
    await ctx.db.insert(entries).values({ day: '2026-03-04', lbs: 150, loggedAtText: 'x' })
    expect(await line()).toBe('No weigh-in yet; the last was yesterday.')
    await ctx.db.insert(entries).values({ day: DAY, lbs: 151, loggedAtText: 'x' })
    expect(await line()).toBe('Weighed in.')
  })

  it('meets weighInBy only on a day with a weigh-in, for the asked day whatever the clock', async () => {
    const want = { name: 'weighInBy', value: '07:30' }
    const next = '2026-03-06'
    for (const now of ['2026-03-05T14:00:00.000Z', '2026-03-06T14:00:00.000Z']) {
      const { plugin, ctx } = setup(new Date(now))
      const met = (day: string) => plugin.knows?.met?.(want, day, ctx)
      expect(await met(DAY)).toBe(false)
      await ctx.db.insert(entries).values({ day: DAY, lbs: 151, loggedAtText: 'x' })
      expect(await met(DAY)).toBe(true)
      expect(await met(next)).toBe(false)
      // Another want, or no time set, is never met by a weigh-in.
      expect(await plugin.knows?.met?.({ name: 'weighInBy', value: null }, DAY, ctx)).toBe(false)
      expect(await plugin.knows?.met?.({ name: 'other', value: '07:30' }, DAY, ctx)).toBe(false)
    }
  })

  it('answers weight.today logged only on a day with a weigh-in, by the owner’s day (#1419)', async () => {
    const plugin = weightPlugin()
    const db = testDb(plugin.migrations)
    const check = plugin.actions.find((a) => a.contract.name === 'weight.today')
    if (check === undefined) throw new Error('no weight.today')
    expect(check.contract).toMatchObject({ check: true, tool: false, mutates: false })
    // 23:30 UTC on the 4th is already the 5th one hour east: the owner's day decides.
    const ask = async (now: string) =>
      todayCheck.output.parse(
        await check.run(
          {},
          fakeContext({ db, now: new Date(now), owner: { timeZone: 'Etc/GMT-1' } }).ctx,
        ),
      )
    expect(await ask('2026-03-04T23:30:00.000Z')).toEqual({ logged: false })
    await db.insert(entries).values({ day: '2026-03-04', lbs: 150, loggedAtText: 'x' })
    expect(await ask('2026-03-04T23:30:00.000Z')).toEqual({ logged: false })
    await db.insert(entries).values({ day: DAY, lbs: 151, loggedAtText: 'x' })
    expect(await ask('2026-03-04T23:30:00.000Z')).toEqual({ logged: true })
    // The next day has none yet.
    expect(await ask('2026-03-05T23:30:00.000Z')).toEqual({ logged: false })
  })

  it('ships the weigh-in nudge off, with the lock ladder, and passes the master checks', () => {
    const { plugin } = setup()
    const master = plugin.manifest.master ?? {}
    expect(
      masterProblems('weight', master, {
        actions: plugin.actions.map((a) => ({
          name: a.contract.name,
          mutates: a.contract.mutates,
        })),
        commands: plugin.commands.map((c) => c.command),
        events: plugin.events.map((e) => e.topic),
      }),
    ).toEqual([])
    // No goal: the nudge never starts until the owner sets a time and switches it on.
    expect(master.wants?.parse({})).toEqual({ weighInBy: null })
    const [nudge] = (master.nudges ?? []) as MasterNudge[]
    expect(nudge).toMatchObject({
      name: 'weight.weighIn',
      startAt: { want: 'weighInBy' },
      resolveOn: { topic: 'weight.logged', want: 'weighInBy' },
      ladder: [
        { kind: 'lock', afterMinutes: 0 },
        { kind: 'message', afterMinutes: 45 },
      ],
    })
    expect(nudge === undefined ? null : windowOf(nudge)).toBe('untilDayEnd')
    expect(nudge?.text).toMatch(/weigh-in/)
  })
})
