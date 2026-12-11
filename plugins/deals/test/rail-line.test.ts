// Deals's line on the console's rail (#1272): its own `line` view, from the glance hook core asks.
// The day's line when the day has one; else the hunts on their way or waiting, the last hunt, the
// items watched or known; nothing with none, which core shows as "No data yet". Invented items.
import { COMPACT_STATE_TEXT, freeLine, LinePayload, sceneOf, type PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import plugin from '../server/index.ts'
import { hunts, items } from '../server/schema.ts'

const NOW = new Date('2026-03-10T12:00:00.000Z')
const T = '2026-03-07T15:00:00.000Z'

/** What the rail reads, as core builds it: the hook's line parsed to its shape, or the free line. */
const railLine = async (ctx: PluginContext) => {
  const raw = await plugin.glance?.('line', ctx)
  return LinePayload.parse(raw ?? freeLine({ state: 'ready' }, null))
}

const hunt = (id: string, status: string, finishedAt: string | null = null) => ({
  id,
  query: 'example item',
  depth: 'quick',
  status,
  askedVia: 'widget',
  finishedAt,
  createdAt: T,
  updatedAt: T,
})

describe("Deals's rail line", () => {
  it('is its own line view, in place of the free one', () => {
    expect(sceneOf(manifest.scene, true).glance).toEqual([
      { id: 'line', label: 'At a glance', shape: 'line' },
    ])
  })

  it('says "No data yet" with nothing held', async () => {
    const { ctx } = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect(await plugin.glance?.('line', ctx)).toBeNull()
    expect((await railLine(ctx)).state).toBe(COMPACT_STATE_TEXT.empty)
  })

  it('names the items, the last hunt, then the hunts waiting and on the way, on a quiet day', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const db = fake.ctx.db
    const item = { name: 'Example soap', key: 'example soap', source: 'chat' }
    await db.insert(items).values({ id: 'item-1', ...item, createdAt: T, updatedAt: T })
    expect((await railLine(fake.ctx)).value).toBe('1 thing known')

    await db.update(items).set({ watch: true }).where(eq(items.id, 'item-1'))
    await db.insert(hunts).values(hunt('hunt-1', 'done', T))
    // No hunt ended today: the daily summary's line stays empty.
    expect(await plugin.knows?.dailyLine('2026-03-10', fake.ctx)).toBeNull()
    expect(await railLine(fake.ctx)).toEqual({
      value: 'Last hunt 3 days ago',
      state: '1 watched',
      tone: 'neutral',
    })

    await db.insert(hunts).values(hunt('hunt-2', 'waiting'))
    expect(await railLine(fake.ctx)).toMatchObject({
      value: '1 hunt waiting',
      state: 'Waiting for budget',
    })

    await db.insert(hunts).values(hunt('hunt-3', 'queued'))
    expect((await railLine(fake.ctx)).value).toBe('1 hunt on the way')
  })

  it('counts only a finished hunt as the last hunt, never a failed or cancelled one', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const db = fake.ctx.db
    await db.insert(hunts).values(hunt('hunt-1', 'done', T))
    await db.insert(hunts).values(hunt('hunt-2', 'cancelled', NOW.toISOString()))
    await db.insert(hunts).values(hunt('hunt-3', 'failed', NOW.toISOString()))
    expect((await railLine(fake.ctx)).value).toBe('Last hunt 3 days ago')
  })

  it("says the day's own line when a hunt ended today", async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    await fake.ctx.db.insert(hunts).values(hunt('hunt-1', 'done', NOW.toISOString()))
    expect((await railLine(fake.ctx)).value).toBe('1 hunt done; nothing cheaper found.')
  })
})
