// The gratitude portal master (ADR-0025): its daily line, `met` for the entry time and its lock
// nudge (#490), on synthetic rows and an invented time only.
import { masterProblems, windowOf, type MasterNudge } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { gratitudePlugin } from '../server/index.ts'
import { entries } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup(now = new Date('2026-03-05T14:00:00.000Z')) {
  const plugin = gratitudePlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({ db, now, owner: { timeZone: 'UTC' } })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

const entry = (day: string, slot: number) => ({
  day,
  slot,
  text: 'Something',
  correction: false,
  savedAtText: 'x',
})

describe('the gratitude master', () => {
  it('counts the day’s entries', async () => {
    const { plugin, ctx, line } = setup()
    expect(await line()).toBe('No gratitude entries yet.')
    // A past day is over: no "yet" (#108).
    expect(await plugin.knows?.dailyLine('2026-03-04', ctx)).toBe('No gratitude entries.')
    for (const slot of [1, 2]) await ctx.db.insert(entries).values(entry(DAY, slot))
    expect(await line()).toBe('2 gratitude entries.')
  })

  it('meets entryBy only on a day with an entry, for the asked day whatever the clock', async () => {
    const want = { name: 'entryBy', value: '07:30' }
    const next = '2026-03-06'
    for (const now of ['2026-03-05T14:00:00.000Z', '2026-03-06T14:00:00.000Z']) {
      const { plugin, ctx } = setup(new Date(now))
      const met = (day: string) => plugin.knows?.met?.(want, day, ctx)
      expect(await met(DAY)).toBe(false)
      await ctx.db.insert(entries).values(entry(DAY, 2))
      expect(await met(DAY)).toBe(true)
      expect(await met(next)).toBe(false)
      expect(await plugin.knows?.met?.({ name: 'entryBy', value: null }, DAY, ctx)).toBe(false)
      expect(await plugin.knows?.met?.({ name: 'other', value: '07:30' }, DAY, ctx)).toBe(false)
    }
  })

  it('ships the entry nudge off, with the lock ladder, and passes the master checks', () => {
    const { plugin } = setup()
    const master = plugin.manifest.master ?? {}
    expect(
      masterProblems('gratitude', master, {
        actions: plugin.actions.map((a) => ({
          name: a.contract.name,
          mutates: a.contract.mutates,
        })),
        commands: plugin.commands.map((c) => c.command),
        events: plugin.events.map((e) => e.topic),
      }),
    ).toEqual([])
    expect(master.wants?.parse({})).toEqual({ entryBy: null })
    const [nudge] = (master.nudges ?? []) as MasterNudge[]
    expect(nudge).toMatchObject({
      name: 'gratitude.entry',
      startAt: { want: 'entryBy' },
      resolveOn: { topic: 'gratitude.added', want: 'entryBy' },
      ladder: [
        { kind: 'lock', afterMinutes: 0 },
        { kind: 'message', afterMinutes: 45 },
      ],
    })
    expect(nudge === undefined ? null : windowOf(nudge)).toBe('untilQuiet')
    expect(nudge).not.toHaveProperty('on')
    expect(nudge?.text).toMatch(/gratitude entry/)
  })
})
