// Ring's line on the console's rail (#1272): its own `line` view, after the still, from the glance
// hook core asks. The day's line when the day had events; else when the last event was; nothing
// with no event held, which core shows as "No data yet". Synthetic events only.
import { COMPACT_STATE_TEXT, freeLine, LinePayload, sceneOf, type PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import { ringPlugin } from '../server/index.ts'
import { events, state } from '../server/schema.ts'

const plugin = ringPlugin()
const home = () =>
  fakeContext({
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
    db: testDb(plugin.migrations),
  })

/** What the rail reads, as core builds it: the hook's line parsed, or the free line. */
const railLine = async (ctx: PluginContext) => {
  const raw = await plugin.glance?.('line', ctx)
  return LinePayload.parse(raw ?? freeLine({ state: 'ready' }, null))
}

const event = (id: string, kind: string, at: string, detection: string | null = null) => ({
  id,
  cameraId: 'c1',
  kind,
  detection,
  at,
  source: 'core' as const,
})

describe("Ring's rail line", () => {
  it('is its own line view, first, where the free line stood', () => {
    expect(sceneOf(manifest.scene, true).glance.map((v) => [v.id, v.shape])).toEqual([
      ['line', 'line'],
      ['still', 'still'],
    ])
  })

  it('says "No data yet" with no event held', async () => {
    const { ctx } = home()
    expect(await plugin.glance?.('line', ctx)).toBeNull()
    expect((await railLine(ctx)).state).toBe(COMPACT_STATE_TEXT.empty)
  })

  it("names the last event on a quiet day, and the day's count on a day with events", async () => {
    const { ctx } = home()
    await ctx.db
      .insert(events)
      .values([
        event('e1', 'ding', '2026-03-01T10:00:00.000Z'),
        event('e2', 'motion', '2026-03-04T18:00:00.000Z', 'human'),
      ])
    // A quiet day Ring was read: the daily summary's line says so, and the rail says when the
    // last one was.
    await ctx.db
      .insert(state)
      .values({ id: 1, connection: 'ok', readAt: '2026-03-05T13:59:00.000Z' })
    expect(await plugin.knows?.dailyLine('2026-03-05', ctx)).toBe('No camera events.')
    expect(await railLine(ctx)).toEqual({
      value: 'Last person seen yesterday',
      state: '',
      tone: 'neutral',
    })

    await ctx.db.insert(events).values(event('e3', 'motion', '2026-03-05T09:00:00.000Z'))
    expect((await railLine(ctx)).value).toBe('1 camera event.')
  })

  it('counts the days back to a doorbell ring', async () => {
    const { ctx } = home()
    await ctx.db.insert(events).values(event('e1', 'ding', '2026-03-01T10:00:00.000Z'))
    expect((await railLine(ctx)).value).toBe('Last doorbell ring 4 days ago')
  })
})
