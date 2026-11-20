// The owner's master values (ADR-0025): a change's `null` takes the owner's value back out, for
// every kind of want. And a daily line cut to its limit stays whole characters (#108). Synthetic
// portals only.
import { defineManifest, defineMaster, definePlugin, MAX_DAILY_LINE_CHARS } from '@silas/sdk'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { cleanLine, fit, MasterSettingError, MasterStore } from '../src/masters/masters.ts'
import { parseMasterArgs } from '../src/ops/masters.ts'

const zorbwant = definePlugin({
  manifest: defineManifest({
    id: 'zorbwant',
    name: 'Zorbwant',
    version: '0.1.0',
    description: 'A portal with a number want and a switch want, for the tests.',
    apiVersion: 1,
    master: defineMaster({
      wants: z.object({
        laps: z.int().min(1).nullable().default(null).describe('Laps a day'),
        short: z.boolean().default(false).describe('Keep it short'),
      }),
    }),
  }),
  actions: [],
  knows: { dailyLine: () => null },
})

async function store() {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return MasterStore.open(db)
}

describe('a want taken back out', () => {
  it('drops the owner’s value of a switch want as of a number want, and still checks a value', async () => {
    const masters = await store()
    await masters.update(zorbwant, { wants: { laps: 4, short: true } })
    expect(masters.values('zorbwant').wants).toEqual({ laps: 4, short: true })

    // `cli masters set zorbwant want.short=default want.laps=default` sends nulls.
    await masters.update(zorbwant, { wants: { short: null, laps: null } })
    expect(masters.values('zorbwant').wants).toEqual({})

    await expect(masters.update(zorbwant, { wants: { short: 3 } })).rejects.toThrow(
      MasterSettingError,
    )
  })

  it('takes a may back out with "null" as with "default" (cli masters set)', () => {
    expect(parseMasterArgs(['may.zorbwant.go=null', 'may.zorbwant.stop=default'])).toEqual({
      may: { 'zorbwant.go': null, 'zorbwant.stop': null },
    })
    expect(parseMasterArgs(['may.zorbwant.go=ask'])).toEqual({ may: { 'zorbwant.go': 'ask' } })
  })

  it('refuses a want named like an object’s own property as it refuses any other unknown one', async () => {
    const masters = await store()
    for (const field of ['constructor', 'toString', '__proto__']) {
      await expect(
        masters.update(zorbwant, { wants: JSON.parse(`{"${field}": 1}`) as Record<string, 1> }),
      ).rejects.toThrow(new MasterSettingError(`"${field}" isn't one of its wants`))
    }
    expect(masters.values('zorbwant').wants).toEqual({})
  })
})

describe('a line cut to its limit', () => {
  it('never ends on half of an emoji, in a daily line or a fitted part', () => {
    const log = pino({ level: 'silent' })
    // The emoji's two UTF-16 halves straddle the cut.
    const line = `${'a'.repeat(MAX_DAILY_LINE_CHARS - 2)}\u{1F3CB}${'b'.repeat(20)}`
    const cut = cleanLine(line, 'zorbwant', log)
    expect(cut.isWellFormed()).toBe(true)
    expect(cut.endsWith('…')).toBe(true)
    expect(cut.length).toBeLessThanOrEqual(MAX_DAILY_LINE_CHARS)

    const [part = ''] = fit(
      [{ id: 'zorbwant', text: `${'a'.repeat(48)}\u{1F3CB}tail` }],
      { one: 50, total: 100 },
      log,
      'test',
    )
    expect(part.isWellFormed()).toBe(true)
    expect(part.endsWith('…')).toBe(true)
    expect(part.length).toBeLessThanOrEqual(50)
  })
})
