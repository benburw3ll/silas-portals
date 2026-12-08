// The hue portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
  it('names the rooms last seen on', async () => {
    const { ctx, line } = setup()
    expect(await line()).toBeNull()
    await ctx.db
      .insert(onSince)
      .values({ room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z', type: 'Room' })
    expect(await line()).toBe('Lights on in Room A.')
    await ctx.db.insert(onSince).values([
      { room: '2', name: 'Room B', since: '2026-03-05T12:01:00.000Z', type: 'Room' },
      { room: '3', name: 'Room C', since: '2026-03-05T12:02:00.000Z', type: 'Room' },
      { room: '4', name: 'Room D', since: '2026-03-05T12:03:00.000Z', type: 'Room' },
    ])
    expect(await line()).toBe('Lights on in Room A, Room B, Room C and 1 more.')
  })

  it('counts rooms only, as the body does: a zone on is not a room (#584)', async () => {
    const { ctx, line } = setup()
    await ctx.db.insert(onSince).values([
      { room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z', type: 'Room' },
      { room: '7', name: 'Zone B', since: '2026-03-05T12:00:00.000Z', type: 'Zone' },
      // Written before the type was kept: not counted until the next poll fills it.
      { room: '8', name: 'Room C', since: '2026-03-05T12:00:00.000Z' },
    ])
    expect(await line()).toBe('Lights on in Room A.')
  })

  it("adds the type to a home's existing rows, which keep their times (#584)", async () => {
    // The real migrations, with a row written just before the type's migration, as a home has.
    const dir = fileURLToPath(new URL('../migrations/', import.meta.url))
    const ids = readdirSync(dir).sort()
    const typed = ids.find((id) => id.endsWith('_onsince_type'))
    expect(typed).toBeDefined()
    const home = mkdtempSync(join(tmpdir(), 'hue-migrate-'))
    try {
      for (const id of ids) cpSync(join(dir, id), join(home, id), { recursive: true })
      // Same time, and "_a…" sorts before "_onsince_type".
      const seed = join(home, `${(typed ?? '').slice(0, 15)}a_home_row`)
      mkdirSync(seed)
      writeFileSync(
        join(seed, 'migration.sql'),
        "INSERT INTO hue_onsince (room, name, since) VALUES ('1', 'Room A', '2026-03-05T12:00:00.000Z');",
      )
      const order = readdirSync(home).sort()
      expect(order.indexOf(typed ?? '')).toBe(order.indexOf(basename(seed)) + 1)
      const db = testDb(pathToFileURL(`${home}/`))
      expect(await db.select().from(onSince)).toEqual([
        // Later migrations add columns: kept_at (#1240) starts empty.
        { room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z', type: null, keptAt: null },
      ])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
    // It copies every migration to a folder and runs them all: past the default 5 s on a busy
    // runner (it timed out in CI on #610).
  }, 30_000)

  it('has no line for a past day: the table holds only now (#108)', async () => {
    const { plugin, ctx } = setup()
    await ctx.db
      .insert(onSince)
      .values({ room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z', type: 'Room' })
    expect(await plugin.knows?.dailyLine('2026-03-04', ctx)).toBeNull()
  })
})
