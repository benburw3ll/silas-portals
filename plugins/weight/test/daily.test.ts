// The weight portal master (ADR-0025): its daily line, `met` for the weigh-in time and its lock
// nudge (#490), on synthetic rows and an invented time only.
import { masterProblems, windowOf, type MasterNudge } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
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
    expect(await line()).toBe('No weigh-in yet; the last was on 2026-03-01.')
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
    expect(nudge === undefined ? null : windowOf(nudge)).toBe('untilQuiet')
    // A declared nudge has no switch of its own: it is off until the owner's values say on.
    expect(nudge).not.toHaveProperty('on')
    expect(nudge?.text).toMatch(/weigh-in/)
  })
})
