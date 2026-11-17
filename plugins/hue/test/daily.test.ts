// The hue portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { huePlugin } from '../server/index.ts'
import { onSince } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = huePlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the hue master', () => {
  it('counts the rooms last seen on', async () => {
    const { ctx, line } = setup()
    expect(await line()).toBeNull()
    await ctx.db
      .insert(onSince)
      .values({ room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z', type: 'Room' })
    expect(await line()).toBe('Lights on in 1 room, as last seen.')
  })

  it('counts rooms only, as the body does: a zone on is not a room (#584)', async () => {
    const { ctx, line } = setup()
    await ctx.db.insert(onSince).values([
      { room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z', type: 'Room' },
      { room: '7', name: 'Zone B', since: '2026-03-05T12:00:00.000Z', type: 'Zone' },
      // Written before the type was kept: not counted until the next poll fills it.
      { room: '8', name: 'Room C', since: '2026-03-05T12:00:00.000Z' },
    ])
    expect(await line()).toBe('Lights on in 1 room, as last seen.')
  })

  it("adds the type to a home's existing rows, which keep their times (#584)", () => {
    const dir = fileURLToPath(new URL('../migrations/', import.meta.url))
    const ids = readdirSync(dir).sort()
    const sql = (id: string) => readFileSync(join(dir, id, 'migration.sql'), 'utf8')
    const last = ids.findIndex((id) => id.endsWith('_onsince_type'))
    expect(last).toBeGreaterThan(0)
    const db = new DatabaseSync(':memory:')
    for (const id of ids.slice(0, last)) db.exec(sql(id))
    db.exec(
      "INSERT INTO hue_onsince (room, name, since) VALUES ('1', 'Room A', '2026-03-05T12:00:00.000Z')",
    )
    for (const id of ids.slice(last)) db.exec(sql(id))
    expect(db.prepare('SELECT room, since, type FROM hue_onsince').all()).toEqual([
      { room: '1', since: '2026-03-05T12:00:00.000Z', type: null },
    ])
  })

  it('has no line for a past day: the table holds only now (#108)', async () => {
    const { plugin, ctx } = setup()
    await ctx.db
      .insert(onSince)
      .values({ room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z', type: 'Room' })
    expect(await plugin.knows?.dailyLine('2026-03-04', ctx)).toBeNull()
  })
})
