// /weight and its claimed message (#680), run as core runs them (ADR-0014). Synthetic weigh-ins on
// a fake clock; nothing here calls the assistant.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { weightPlugin } from '../server/index.ts'

const NOW = new Date('2026-03-05T14:00:00.000Z')

function setup(unit: 'kg' | 'lb' = 'lb') {
  const instance = weightPlugin()
  const db = testDb(instance.migrations)
  const f = fakeContext({
    now: NOW,
    db,
    owner: { timeZone: 'Europe/Madrid', units: { weight: unit, length: 'cm', temperature: 'c' } },
  })
  const command = instance.commands[0]
  if (command?.command !== 'weight') throw new Error('no /weight')
  const log = instance.actions.find((a) => a.contract.name === 'weight.log')
  if (log === undefined) throw new Error('no weight.log')
  const run = async (arg: string) => (await command.run(arg, f.ctx)).text
  const claim = async (text: string) => (await command.claim?.(text, f.ctx)) ?? null
  const logged = () => f.emitted.filter((e) => e.topic === 'weight.logged')
  const dash = async () => {
    const d = instance.actions.find((a) => a.contract.name === 'weight.dashboard')
    return (await d?.run({}, f.ctx)) as { series: { date: string; weight: number }[] }
  }
  return { f, run, claim, log, logged, dash }
}

describe('/weight', () => {
  it('saves today’s weigh-in once, with the unit and the 7-day average', async () => {
    const t = setup()
    await t.log.run({ weight: 125.0, date: '2026-02-26' }, t.f.ctx)
    t.f.emitted.length = 0
    expect(await t.run('123.4')).toBe(
      'Saved 123.4 lb. 7-day average 123.4, down 1.6 from the week before.',
    )
    expect(t.logged()).toEqual([
      {
        topic: 'weight.logged',
        payload: { day: '2026-03-05', replaced: false, at: NOW.toISOString() },
      },
    ])
    expect((await t.dash()).series.at(-1)).toMatchObject({ date: '2026-03-05', weight: 123.4 })
  })

  it('leads with the 7-day average against the week before, then the days in a row (#1434)', async () => {
    const t = setup('kg')
    for (const [date, weight] of [
      ['2026-02-24', 81.0],
      ['2026-02-26', 80.8],
      ['2026-03-02', 80.6],
      ['2026-03-03', 80.4],
      ['2026-03-04', 80.2],
    ] as const) {
      await t.log.run({ weight, date }, t.f.ctx)
    }
    expect(await t.run('80.0')).toBe(
      'Saved 80.0 kg. 7-day average 80.3, down 0.6 from the week before. 4 days in a row.',
    )
  })

  it('a second one the same day says what it replaced; a comma works, in kg too', async () => {
    const t = setup('kg')
    expect(await t.run('123.4')).toBe('Saved 123.4 kg. 7-day average 123.4.')
    expect(await t.run('123,8')).toBe('Saved 123.8 kg, replacing 123.4. 7-day average 123.8.')
    expect(await t.run('5')).toBe('Weight must be between 22.7 and 317.5 kg')
    expect(t.logged().map((e) => (e.payload as { replaced: boolean }).replaced)).toEqual([
      false,
      true,
    ])
  })

  it('saves nothing out of range or for a word, with the range line and the usage line', async () => {
    const t = setup()
    expect(await t.run('5')).toBe('Weight must be between 50 and 700 lbs')
    // Any number out of range, however long and whichever sign, gets the range line (#1194).
    for (const typed of ['99999', '-5', '0', '-123.4']) {
      expect(await t.run(typed)).toBe('Weight must be between 50 and 700 lbs')
    }
    expect(await t.run('abc')).toBe("Send /weight and today's weigh-in in lb, like /weight 80.0.")
    expect(t.f.emitted).toEqual([])
    expect((await t.dash()).series).toEqual([])
  })

  it('takes a unit after the number, with or without a space, and converts the other unit', async () => {
    const t = setup()
    expect(await t.run('220lb')).toBe('Saved 220.0 lb. 7-day average 220.0.')
    expect(await t.run('221.5 LBS')).toBe('Saved 221.5 lb, replacing 220.0. 7-day average 221.5.')
    expect(await t.run('100kg')).toBe(
      'Saved 220.5 lb (100.0 kg), replacing 221.5. 7-day average 220.5.',
    )
    expect(await t.run('220 stone')).toBe(
      "Send /weight and today's weigh-in in lb, like /weight 80.0.",
    )
    const k = setup('kg')
    expect(await k.run('220 pounds')).toBe('Saved 99.8 kg (220.0 lb). 7-day average 99.8.')
  })

  it('alone, answers today’s weigh-in, or that there is none yet with how old the last is', async () => {
    const t = setup()
    expect(await t.run('')).toBe('No weigh-in yet today, and none before it.')
    await t.log.run({ weight: 123.4, date: '2026-03-03' }, t.f.ctx)
    expect(await t.run('')).toBe('No weigh-in yet today. Last weighed Tue: 123.4 lb.')
    await t.run('123.0')
    expect(await t.run('')).toBe("Today's weigh-in: 123.0 lb. 7-day average 123.2.")
    expect(t.f.emitted.filter((e) => e.topic === 'weight.logged')).toHaveLength(2)
  })

  it('claims "weight <number> [unit]" alone, and nothing that only looks like it', async () => {
    const t = setup()
    expect(await t.claim('weight 80.0')).toBe('80.0')
    expect(await t.claim('Weight 80,0')).toBe('80,0')
    expect(await t.claim('  WEIGHT   123.4 ')).toBe('123.4')
    expect(await t.claim('weight 220lb')).toBe('220 lb')
    expect(await t.claim('weight 80 kg')).toBe('80 kg')
    for (const text of [
      '80.0',
      '220lb',
      'weight',
      'weight 80 kg today',
      'my weight is 80',
      'weight 80 81',
      'weight 80 reps',
      'weight 2026-03-05',
      'weight 7:30',
      'weight -80',
      '/weight 80',
    ]) {
      expect(await t.claim(text), text).toBeNull()
    }
    expect(t.f.emitted).toEqual([])
  })
})
