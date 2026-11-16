// The example's portal master (ADR-0025), the SDK's showcase: every section passes core's checks,
// and its hooks read only its own table. Synthetic notes only.
import { masterProblems } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import plugin from '../server/index.ts'
import { notes } from '../server/schema.ts'

describe('the example master', () => {
  it('passes the master checks, with every want shipped as no goal', () => {
    const master = plugin.manifest.master
    expect(master).toBeDefined()
    expect(
      masterProblems('example', master ?? {}, {
        actions: plugin.actions.map((a) => ({
          name: a.contract.name,
          mutates: a.contract.mutates,
        })),
        commands: plugin.commands.map((c) => c.command),
      }),
    ).toEqual([])
    expect(master?.wants?.parse({})).toEqual({
      notesPerDay: null,
      quietAfter: null,
      shortNotes: false,
      tone: null,
      noteBy: null,
    })
  })

  it('gives a daily line and says whether the notes goal is met', async () => {
    const { ctx } = fakeContext({
      db: testDb(plugin.migrations),
      now: new Date('2026-03-05T14:00:00.000Z'),
      owner: { timeZone: 'UTC' },
    })
    const day = '2026-03-05'
    expect(await plugin.knows?.dailyLine(day, ctx)).toBeNull()
    await ctx.db.insert(notes).values({ text: 'A note', createdAt: '2026-03-05T09:00:00.000Z' })
    expect(await plugin.knows?.dailyLine(day, ctx)).toBe('1 note written.')
    expect(await plugin.knows?.met?.({ name: 'notesPerDay', value: 1 }, day, ctx)).toBe(true)
    expect(await plugin.knows?.met?.({ name: 'notesPerDay', value: 2 }, day, ctx)).toBe(false)
  })
})
