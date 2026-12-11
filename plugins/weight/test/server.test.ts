// The weight plugin on the server: weigh-ins and exports. Synthetic weigh-ins only; the export
// folder is fakeContext's in-memory one.
import { ActionError, type ActionImpl } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { Dashboard, History } from '../contract.ts'
import { weightPlugin } from '../server/index.ts'
import { localIso } from '../server/save.ts'

const NOW = new Date('2026-03-05T14:00:00.000Z')
const FILE = 'weight-log.csv'

const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b)

function setup(opts: { unit?: 'kg' | 'lb' } = {}) {
  const instance = weightPlugin()
  // An export folder the owner chose: only the plugin's own exports land in it.
  const files = new Map<string, Uint8Array>()
  const db = testDb(instance.migrations)
  const make = () =>
    fakeContext({
      now: NOW,
      db,
      files,
      owner: {
        timeZone: 'Europe/Madrid',
        units: { weight: opts.unit ?? 'lb', length: 'cm', temperature: 'c' },
      },
    })
  const action = (name: string): ActionImpl => {
    const found = instance.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  const job = (name: string) => {
    const found = instance.jobs.find((j) => j.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  return { instance, files, db, make, action, job }
}

describe('the weight plugin', () => {
  it('logs a weigh-in, exports the file in v0.1’s format and announces it', async () => {
    const t = setup()
    const f = t.make()
    expect(await t.action('weight.log').run({ weight: 179.6, date: '2026-03-02' }, f.ctx)).toEqual({
      unit: 'lb',
      saved: { date: '2026-03-02', weight: 179.6 },
      streak: 0,
      avg7: 179.6,
    })
    expect(await t.action('weight.log').run({ weight: 178.84 }, f.ctx)).toEqual({
      unit: 'lb',
      saved: { date: '2026-03-05', weight: 178.8 },
      streak: 1,
      avg7: 179.2,
    })
    expect(text(t.files.get(FILE))).toBe(
      [
        'date,weight_lbs,logged_at',
        '2026-03-02,179.6,2026-03-05T15:00:00.000+01:00',
        '2026-03-05,178.8,2026-03-05T15:00:00.000+01:00',
        '',
      ].join('\n'),
    )
    expect(f.emitted.slice(-2)).toEqual([
      { topic: 'weight.updated', payload: { at: NOW.toISOString(), count: 2 } },
      {
        topic: 'weight.logged',
        payload: { day: '2026-03-05', replaced: false, at: NOW.toISOString() },
      },
    ])

    // A past day's weigh-in is replaced when the call says so (#1398).
    const again = { weight: 178.5, date: '2026-03-02', replace: true }
    expect(await t.action('weight.log').run(again, f.ctx)).toEqual({
      unit: 'lb',
      saved: { date: '2026-03-02', weight: 178.5 },
      replaced: 179.6,
      streak: 1,
      avg7: 178.7,
    })
    const d = Dashboard.parse(await t.action('weight.dashboard').run({}, f.ctx))
    expect(d.todayEntry).toEqual({ weight: 178.8, loggedAt: NOW.toISOString() })
    expect(d.series.map((p) => p.date)).toEqual(['2026-03-02', '2026-03-05'])
  })

  it('says so when nothing is logged yet', async () => {
    const t = setup()
    expect(History.parse(await t.action('weight.history').run({}, t.make().ctx))).toEqual({
      unit: 'lb',
      count: 0,
      message: 'No weigh-ins logged yet.',
    })
  })

  it('answers a weigh-in with the run of days, the 7-day average and its change (#1145)', async () => {
    const t = setup()
    const log = (date: string, weight: number) =>
      t.action('weight.log').run({ weight, date }, t.make().ctx)
    // The 7 days before, then a run of three days up to yesterday.
    await log('2026-02-24', 184)
    await log('2026-03-02', 182)
    await log('2026-03-03', 181)
    await log('2026-03-04', 181)
    expect(await log('2026-03-05', 180)).toMatchObject({ streak: 4, avg7: 181, avg7Change: -3 })
    const after = setup()
    await after.action('weight.log').run({ weight: 181, date: '2026-03-03' }, after.make().ctx)
    // Yesterday was missed: the run starts again.
    expect(await after.action('weight.log').run({ weight: 180 }, after.make().ctx)).toMatchObject({
      streak: 1,
    })
  })

  it('keeps a past day’s weigh-in unless the call says to replace it; today’s it replaces (#1398)', async () => {
    const t = setup()
    const f = t.make()
    const run = (input: object) => t.action('weight.log').run(input, f.ctx)
    await run({ weight: 181, date: '2026-03-04' })
    await run({ weight: 180 })
    const emitted = f.emitted.length
    // "180.2 this am" taken as the day before: nothing saved, and the answer has that day's.
    await expect(run({ weight: 180.2, date: '2026-03-04' })).rejects.toMatchObject({
      code: 'day_has_weigh_in',
      status: 409,
      message: expect.stringContaining('2026-03-04 already has a weigh-in, 181 lb') as unknown,
    })
    expect(f.emitted).toHaveLength(emitted)
    const series = async () =>
      Dashboard.parse(await t.action('weight.dashboard').run({}, f.ctx)).series.map((p) => [
        p.date,
        p.weight,
      ])
    expect(await series()).toEqual([
      ['2026-03-04', 181],
      ['2026-03-05', 180],
    ])
    // Today's is replaced without asking (#1144), with or without its date.
    expect(await run({ weight: 180.2 })).toMatchObject({ replaced: 180 })
    expect(await run({ weight: 180.4, date: '2026-03-05' })).toMatchObject({ replaced: 180.2 })
    // The owner named the day, or said yes: replaced.
    expect(await run({ weight: 180.6, date: '2026-03-04', replace: true })).toMatchObject({
      saved: { date: '2026-03-04', weight: 180.6 },
      replaced: 181,
    })
    expect(await series()).toEqual([
      ['2026-03-04', 180.6],
      ['2026-03-05', 180.4],
    ])
  })

  it("refuses v0.1's out-of-range weights and future days", async () => {
    const t = setup()
    const run = (input: object) => t.action('weight.log').run(input, t.make().ctx)
    await expect(run({ weight: 49.9 })).rejects.toThrow(ActionError)
    await expect(run({ weight: 700.1 })).rejects.toThrow('between 50 and 700 lbs')
    await expect(run({ weight: 180, date: '2026-03-06' })).rejects.toMatchObject({
      code: 'future_date',
    })
    expect(t.files.size).toBe(0)
  })

  it("takes and shows the owner's unit, keeping lbs in the file", async () => {
    const t = setup({ unit: 'kg' })
    const f = t.make()
    expect(await t.action('weight.log').run({ weight: 80 }, f.ctx)).toEqual({
      unit: 'kg',
      saved: { date: '2026-03-05', weight: 80 },
      streak: 1,
      avg7: 80,
    })
    expect(text(t.files.get(FILE))).toMatch(/^date,weight_lbs,logged_at\n2026-03-05,176\.4,/)
    await expect(t.action('weight.log').run({ weight: 20 }, f.ctx)).rejects.toThrow(
      '22.7 and 317.5 kg',
    )
  })

  it("says a held weigh-in in words, in the owner's unit (#1117)", async () => {
    const t = setup({ unit: 'kg' })
    const f = t.make()
    const a = t.action('weight.log')
    const line = async (input: object) => await a.describe?.(a.contract.input.parse(input), f.ctx)
    expect(await line({ weight: 80.4 })).toBe('Log 80.4 kg for today')
    expect(await line({ weight: 80.4, date: '2026-03-05' })).toBe(
      'Log 80.4 kg for today, 2026-03-05',
    )
    await a.run({ weight: 81, date: '2026-03-02' }, f.ctx)
    // A past day's stays unless the call says to replace it (#1398), and the line says so.
    expect(await line({ weight: 80.2, date: '2026-03-02' })).toBe(
      'Log 80.2 kg for 2026-03-02: it already has 81 kg, so this saves nothing',
    )
    expect(await line({ weight: 80.2, date: '2026-03-02', replace: true })).toBe(
      'Log 80.2 kg for 2026-03-02, in place of 81 kg',
    )
  })

  it('sets, changes and clears the goal weight, and says a held one in words', async () => {
    const t = setup()
    const f = t.make()
    const a = t.action('weight.setGoal')
    const line = async (weight: number | null) =>
      await a.describe?.(a.contract.input.parse({ weight }), f.ctx)
    const board = async () => Dashboard.parse(await t.action('weight.dashboard').run({}, f.ctx))
    expect((await board()).goal).toBeNull()
    expect(await line(180)).toBe('Set the goal weight to 180 lb')
    await expect(a.run({ weight: 20 }, f.ctx)).rejects.toThrow('50 and 700 lbs')

    await t.action('weight.log').run({ weight: 190 }, f.ctx)
    expect(await a.run({ weight: 180 }, f.ctx)).toEqual({ unit: 'lb', goal: 180 })
    // The widget and the tile are told: the goal rides on weight.updated, with no weight in it.
    expect(f.emitted.at(-1)?.topic).toBe('weight.updated')
    expect(JSON.stringify(f.emitted.at(-1)?.payload)).not.toContain('180')
    const d = await board()
    expect([d.avg7, d.goal]).toEqual([
      { weight: 190, n: 1 },
      { weight: 180, toGo: 10, reached: false, toward: 'down' },
    ])
    expect(History.parse(await t.action('weight.history').run({}, f.ctx)).goal?.toGo).toBe(10)

    expect(await line(175)).toBe('Set the goal weight to 175 lb, in place of 180 lb')
    expect(await a.run({ weight: 175 }, f.ctx)).toEqual({ unit: 'lb', goal: 175, replaced: 180 })
    // The side a goal is reached from is the average's, not today's weigh-in's: at an average
    // of 191 with 189 on the scale today, a goal of 190 is still 1 lb down, not reached.
    const day = (n: number) => `2026-03-0${String(n)}`
    await t.action('weight.log').run({ weight: 193, date: day(3) }, f.ctx)
    await t.action('weight.log').run({ weight: 191, date: day(4) }, f.ctx)
    await t.action('weight.log').run({ weight: 189 }, f.ctx)
    await a.run({ weight: 190 }, f.ctx)
    expect((await board()).goal).toEqual({ weight: 190, toGo: 1, reached: false, toward: 'down' })
    await a.run({ weight: 175 }, f.ctx)
    expect(await line(null)).toBe('Clear the goal weight (175 lb)')
    expect(await a.run({ weight: null }, f.ctx)).toEqual({ unit: 'lb', goal: null, replaced: 175 })
    expect((await board()).goal).toBeNull()
  })

  it('exports nightly', async () => {
    const t = setup()
    await t.action('weight.log').run({ weight: 180 }, t.make().ctx)
    t.files.clear()
    await t.job('weight.export').run(t.make().job)
    expect(text(t.files.get(FILE))).toMatch(/^date,weight_lbs,logged_at\n2026-03-05,180\.0,/)
  })
})

describe('localIso', () => {
  it("writes the owner's local time with its offset, as v0.1's hub does", () => {
    expect(localIso(new Date('2026-07-01T12:34:56.789Z'), 'Europe/Madrid')).toBe(
      '2026-07-01T14:34:56.789+02:00',
    )
    // West of UTC: the minus sign.
    expect(localIso(new Date('2026-07-01T12:34:56.789Z'), 'America/Sao_Paulo')).toBe(
      '2026-07-01T09:34:56.789-03:00',
    )
    expect(localIso(new Date('2026-01-01T00:00:00.000Z'), 'Asia/Kolkata')).toBe(
      '2026-01-01T05:30:00.000+05:30',
    )
    expect(localIso(new Date('2026-01-01T00:00:00.000Z'), 'UTC')).toBe(
      '2026-01-01T00:00:00.000+00:00',
    )
  })
})
