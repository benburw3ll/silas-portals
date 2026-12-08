// Body change over time on the server (#942): physique.progress with and without the Weight
// portal, physique.readProgress's choice of photos, the Monday job and its switch, the daily
// line on a read's day and physique.checkins in the owner's unit. The AI read itself is stubbed:
// its own tests are the AI lane's. Synthetic check-ins only.
import type { ActionImpl, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Progress, type ProgressReadT } from '../contract.ts'
import { physiquePlugin } from '../server/index.ts'
import { readBodyChange, type BodyReadArgs } from '../server/progress-read.ts'
import { checkins } from '../server/schema.ts'

vi.mock('../server/progress-read.ts', () => ({ readBodyChange: vi.fn() }))
const read = vi.mocked(readBodyChange)

/** A Monday. */
const MONDAY = new Date('2026-02-09T12:00:00.000Z')

const ENTRIES = [
  { date: '2026-01-05', weight: 200, photos: ['a.jpg'], scores: { Overall: 6 } },
  { date: '2026-01-12', weight: null, photos: ['b.jpg'], scores: null },
  // Less than 21 days before the newest: never the "month back" photo.
  { date: '2026-01-26', weight: null, photos: ['c.jpg'], scores: null },
  { date: '2026-02-03', weight: 196, photos: ['d.jpg', 'e.jpg'], scores: null },
  { date: '2026-02-05', weight: 195, photos: [], scores: null },
]

async function seed(db: PluginDb, entries: readonly object[] = ENTRIES) {
  await db.insert(checkins).values(entries.map((e, ord) => ({ ord, data: JSON.stringify(e) })))
}

function setup(opts: { unit?: 'kg' | 'lb'; weight?: (input: unknown) => unknown } = {}) {
  const plugin = physiquePlugin()
  const db = testDb(plugin.migrations)
  const make = (now: Date = MONDAY) =>
    fakeContext({
      now,
      db,
      owner: {
        timeZone: 'UTC',
        units: { weight: opts.unit ?? 'lb', length: 'cm', temperature: 'c' },
      },
      ...(opts.weight === undefined ? {} : { calls: { 'weight.history': opts.weight } }),
    })
  const action = (name: string): ActionImpl => {
    const found = plugin.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  const call = async (name: string, input: unknown = {}, now?: Date) => {
    const a = action(name)
    const c = make(now)
    const out: unknown = await a.run(a.contract.input.parse(input), c.ctx)
    return { out: a.contract.output.parse(out) as Record<string, unknown>, c }
  }
  const job = async (now: Date) => {
    const j = plugin.jobs.find((x) => x.name === 'physique.progress')
    if (j === undefined) throw new Error('physique.progress')
    const c = make(now)
    await j.run(c.job)
    return c
  }
  return { plugin, db, make, call, job }
}

beforeEach(() => {
  read.mockReset()
  read.mockImplementation((_ctx, args: BodyReadArgs) => {
    const r: ProgressReadT = {
      weekOf: args.weekOf,
      summary: 'Synthetic read.',
      regions: [{ region: 'Chest', trend: 'same', note: 'Synthetic note.' }],
      withWeight: null,
      confidence: 'low',
      next: ['Synthetic focus'],
      compared: [],
      judgedAt: MONDAY.toISOString(),
      model: 'fake-model',
    }
    return Promise.resolve({ read: r, usd: 0.01 })
  })
})

describe('physique.readProgress', () => {
  it('compares the week’s newest photos with a month back and the first, then saves the read', async () => {
    const s = setup()
    await seed(s.db)
    const { out, c } = await s.call('physique.readProgress')
    expect(out).toMatchObject({ read: { weekOf: '2026-02-02' }, reason: null, usd: 0.01 })
    expect(read).toHaveBeenCalledOnce()
    expect(read.mock.calls[0]?.[1]).toMatchObject({ weekOf: '2026-02-02', now: 3, earlier: [1, 0] })
    expect(c.emitted.map((e) => e.topic)).toEqual(['physique.progressRead', 'physique.updated'])
    expect(c.emitted[0]?.payload).toEqual({ weekOf: '2026-02-02', at: MONDAY.toISOString() })

    const p = Progress.parse((await s.call('physique.progress')).out)
    expect(p.read?.summary).toBe('Synthetic read.')
    expect(p.auto).toBe(true)
  })

  it('answers why when there is nothing to read, with no AI call', async () => {
    const s = setup()
    await seed(s.db)
    expect((await s.call('physique.readProgress', { weekOf: '2026-01-19' })).out).toEqual({
      read: null,
      reason: 'no-photos',
      usd: 0,
    })
    const lone = setup()
    await seed(lone.db, [ENTRIES[0] as object])
    expect((await lone.call('physique.readProgress')).out.reason).toBe('no-earlier')
    expect(read).not.toHaveBeenCalled()
  })
})

describe('the Monday job', () => {
  it('reads the week just ended once, skips a week without photos, and keeps to the switch', async () => {
    const s = setup()
    await seed(s.db)
    // The week of 2026-01-19 had no check-in.
    await s.job(new Date('2026-01-26T05:00:00.000Z'))
    expect(read).not.toHaveBeenCalled()

    await s.job(MONDAY)
    await s.job(MONDAY)
    expect(read).toHaveBeenCalledOnce()
    expect(read.mock.calls[0]?.[1].weekOf).toBe('2026-02-02')

    expect((await s.call('physique.setProgressAuto', { on: false })).out).toEqual({ auto: false })
    await s.job(new Date('2026-02-02T05:00:00.000Z'))
    expect(read).toHaveBeenCalledOnce()
    expect(Progress.parse((await s.call('physique.progress')).out).auto).toBe(false)
  })
})

describe('physique.progress', () => {
  it("uses the Weight portal's weigh-ins, and the check-ins' when Weight is off", async () => {
    const withWeight = setup({
      weight: () => ({
        unit: 'lb',
        count: 2,
        entries: [
          { date: '2026-02-03', weight: 190 },
          { date: '2026-02-04', weight: 191 },
        ],
      }),
    })
    await seed(withWeight.db)
    const p = Progress.parse((await withWeight.call('physique.progress', { weeks: 3 })).out)
    expect(p.weeks.map((w) => [w.weekOf, w.weight, w.weighIns])).toEqual([
      ['2026-02-02', 190.5, 2],
      ['2026-01-26', null, 0],
    ])

    const off = setup()
    await seed(off.db)
    const q = Progress.parse((await off.call('physique.progress', { weeks: 2 })).out)
    expect(q.weeks[0]).toMatchObject({ weekOf: '2026-02-02', weight: 195.5, weighIns: 2 })
    expect(q.line).toBe('Overall 6')
  })

  it('gives the trend as the daily line on the day a read lands', async () => {
    const s = setup()
    await seed(s.db)
    await s.call('physique.readProgress')
    const { ctx } = s.make()
    expect(await s.plugin.knows?.dailyLine('2026-02-09', ctx)).toMatch(/^Overall 6/)
    expect(await s.plugin.knows?.dailyLine('2026-02-08', ctx)).toBe('Last check-in on Thu, Feb 5.')
  })
})

describe('physique.checkins', () => {
  it('answers weights in the owner’s unit', async () => {
    const s = setup({ unit: 'kg' })
    await seed(s.db)
    const out = (await s.call('physique.checkins', { limit: 5 })).out.checkins as {
      weight: number | null
    }[]
    expect(out.map((c) => c.weight)).toEqual([90.7, null, null, 88.9, 88.5])
  })
})

describe("the weight on each check-in's day", () => {
  /** Weight's log as weight.history answers a stretch: only the weigh-ins inside it. */
  const log = [
    { date: '2026-01-04', weight: 201 },
    { date: '2026-02-03', weight: 190 },
  ]
  const history = (input: unknown) => {
    const { from = '', to = '9999' } = input as { from?: string; to?: string }
    const entries = log.filter((e) => e.date >= from && e.date <= to)
    return { unit: 'lb', count: entries.length, entries }
  }

  it("takes that day's weigh-in, else the newest of the 7 days before, for the body and Silas", async () => {
    const s = setup({ weight: history })
    await seed(s.db)
    const { out } = await s.call('physique.dashboard')
    const days = (out.checkins as { date: string; weighIn: unknown }[]).map((c) => [
      c.date,
      c.weighIn,
    ])
    expect(days).toEqual([
      ['2026-01-05', { date: '2026-01-04', weight: 201 }],
      // The weigh-in of 01-04 is 8 days back: too old to be this photo's weight.
      ['2026-01-12', null],
      ['2026-01-26', null],
      ['2026-02-03', { date: '2026-02-03', weight: 190 }],
      ['2026-02-05', { date: '2026-02-03', weight: 190 }],
    ])
    const tool = await s.call('physique.checkins', { limit: 2 })
    expect((tool.out.checkins as { weighIn: unknown }[]).map((c) => c.weighIn)).toEqual([
      { date: '2026-02-03', weight: 190 },
      { date: '2026-02-03', weight: 190 },
    ])
  })

  it('reads a long log in stretches Weight answers day by day, skipping stretches no photo needs', async () => {
    const asked: [string, string][] = []
    // As Weight answers: over 90 days of daily weigh-ins comes back as weekly averages only.
    const daily = (input: unknown) => {
      const { from = '', to = '' } = input as { from?: string; to?: string }
      asked.push([from, to])
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1
      if (days > 90) return { unit: 'lb', count: days, weeklyAvg: [{ weekOf: from, avg: 1, n: 7 }] }
      const entries = [
        { date: '2025-06-01', weight: 180 },
        { date: '2026-02-05', weight: 181 },
      ].filter((e) => e.date >= from && e.date <= to)
      return { unit: 'lb', count: entries.length, entries }
    }
    const s = setup({ weight: daily })
    await seed(s.db, [
      { date: '2025-06-02', weight: null, photos: ['a.jpg'], scores: null },
      { date: '2026-02-05', weight: null, photos: ['b.jpg'], scores: null },
    ])
    const { out } = await s.call('physique.dashboard')
    expect((out.checkins as { weighIn: unknown }[]).map((c) => c.weighIn)).toEqual([
      { date: '2025-06-01', weight: 180 },
      { date: '2026-02-05', weight: 181 },
    ])
    // Every read is 90 days at most, and the months between the two photos aren't read.
    expect(asked.every(([f, t]) => (Date.parse(t) - Date.parse(f)) / 86_400_000 < 90)).toBe(true)
    expect(asked).toHaveLength(2)
  })

  it('falls back to the weight saved with the check-in when Weight is off', async () => {
    const s = setup()
    await seed(s.db)
    const { out } = await s.call('physique.dashboard')
    expect((out.checkins as { weighIn: unknown }[]).map((c) => c.weighIn)).toEqual([
      { date: '2026-01-05', weight: 200 },
      null,
      null,
      { date: '2026-02-03', weight: 196 },
      { date: '2026-02-05', weight: 195 },
    ])
  })
})
