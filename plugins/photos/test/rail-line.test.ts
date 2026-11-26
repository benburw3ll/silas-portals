// Photos's line on the console's rail (#1272): its own `line` view, from the glance hook core asks.
// The day's line when the day has one; else how many are kept and when the newest came; nothing
// with none kept, which core shows as "No data yet". Synthetic bytes behind a JPEG header.
import {
  COMPACT_STATE_TEXT,
  freeLine,
  LinePayload,
  sceneOf,
  type IncomingPhoto,
  type PluginContext,
} from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import plugin from '../server/index.ts'

const NOW = new Date('2026-01-02T12:00:00.000Z')
const LATER = new Date('2026-01-06T12:00:00.000Z')

const photoOf = (): IncomingPhoto => ({
  mediaType: 'image/jpeg',
  data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(64)]),
  width: 800,
  height: 600,
  caption: '',
})

/** What the rail reads, as core builds it: the hook's line parsed to its shape, or the free line. */
const railLine = async (ctx: PluginContext) => {
  const raw = await plugin.glance?.('line', ctx)
  return LinePayload.parse(raw ?? freeLine({ state: 'ready' }, null))
}

describe("Photos's rail line", () => {
  it('is its own line view, in place of the free one', () => {
    expect(sceneOf(manifest.scene, true).glance).toEqual([
      { id: 'line', label: 'At a glance', shape: 'line' },
    ])
  })

  it('says "No data yet" with none kept', async () => {
    const { ctx } = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect(await plugin.glance?.('line', ctx)).toBeNull()
    expect((await railLine(ctx)).state).toBe(COMPACT_STATE_TEXT.empty)
  })

  it("says the day's line, then how many are kept on a day with none", async () => {
    const db = testDb(plugin.migrations)
    const today = fakeContext({ now: NOW, db }).ctx
    await plugin.keepPhoto?.(photoOf(), today)
    await plugin.keepPhoto?.(photoOf(), today)
    expect((await railLine(today)).value).toBe('2 photos kept.')

    // Four days on, none came: the daily summary's line stays empty, the rail's doesn't.
    const later = fakeContext({ now: LATER, db }).ctx
    expect(await plugin.knows?.dailyLine(later.dayOf(), later)).toBeNull()
    expect(await railLine(later)).toEqual({
      value: '2 photos',
      state: 'Newest 4 days ago',
      tone: 'neutral',
    })
  })
})
