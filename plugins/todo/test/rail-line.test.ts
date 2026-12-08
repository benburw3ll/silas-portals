// To-do's line on the console's rail (#1042): its own `line` view, from the glance hook core asks.
// A running block, else the Backlog task that has waited longest, else today's next task, else
// what was done today, else how many tasks are open; nothing with no task at all, which core
// shows as "No data yet". Invented titles only.
import { COMPACT_STATE_TEXT, freeLine, LinePayload, sceneOf, type PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it, vi } from 'vitest'
import { add, closeDay, start, stop } from '../contract.ts'
import { manifest } from '../manifest.ts'
import plugin from '../server/index.ts'

// The AI modules aren't this test's: plain stand-ins, as server.test.ts has them.
vi.mock('../server/insights.ts', () => ({
  latestInsights: vi.fn(() => Promise.resolve(null)),
  askForInsights: vi.fn(),
  shrinkSteps: vi.fn(),
}))
vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

const T0 = Date.parse('2026-03-02T09:00:00.000Z')
const TOMORROW = '2026-03-03'

const action = (contract: unknown) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error('no such action')
  return found
}

/** What the rail reads, as core builds it: the hook's line parsed to its shape, or the free line. */
const railLine = async (ctx: PluginContext) => {
  const raw = await plugin.glance?.('line', ctx)
  return LinePayload.parse(raw ?? freeLine({ state: 'ready' }, null))
}

describe("To-do's rail line", () => {
  it('is its own line view, in place of the free one', () => {
    expect(sceneOf(manifest.scene, true).glance.map((v) => [v.id, v.shape])).toEqual([
      ['card', 'card'],
      ['line', 'line'],
      ['now', 'due'],
    ])
  })

  it('says "No data yet" with no task at all', async () => {
    const { ctx } = fakeContext({ now: new Date(T0), db: testDb(plugin.migrations) })
    expect(await plugin.glance?.('line', ctx)).toBeNull()
    expect((await railLine(ctx)).state).toBe(COMPACT_STATE_TEXT.empty)
  })

  it('counts the open tasks, names the next one, then the running block, with an empty Backlog', async () => {
    const db = testDb(plugin.migrations)
    const at = (min: number) => fakeContext({ now: new Date(T0 + min * 60_000), db }).ctx
    const ctx = at(0)
    // One for tomorrow: nothing on today's list, nothing done today, nothing in the Backlog.
    await action(add).run({ title: 'example task one', day: TOMORROW }, ctx)
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBeNull()
    expect(await railLine(ctx)).toEqual({ value: '1 open', state: '', tone: 'neutral' })

    await action(add).run({ title: 'example task three' }, ctx)
    expect(await railLine(ctx)).toEqual({
      value: 'example task three',
      state: 'next',
      tone: 'neutral',
    })

    await action(start).run({ minutes: 20 }, ctx)
    expect(await railLine(at(5))).toEqual({
      value: 'example task three',
      state: 'running',
      tone: 'info',
    })

    // Done, and nothing left on today's list: what was done today.
    await action(stop).run({ outcome: 'done' }, at(20))
    expect(await railLine(at(21))).toEqual({ value: '1 done today', state: '', tone: 'neutral' })
  })

  it('names the Backlog task that has waited longest, in owner days, until a timer runs', async () => {
    const db = testDb(plugin.migrations)
    const at = (min: number) => fakeContext({ now: new Date(T0 + min * 60_000), db }).ctx
    const ctx = at(0)
    await action(add).run({ title: 'example task one' }, ctx)
    await action(add).run({ title: 'example task two', day: null }, ctx)
    await action(add).run({ title: 'example task four', day: null }, at(1))
    // Today's next task waits behind it: the Backlog's oldest is the tile's pick.
    expect(await railLine(at(2))).toEqual({
      value: 'example task two',
      state: 'waiting since today',
      tone: 'neutral',
    })
    const twoDays = at(2 * 24 * 60)
    expect(await railLine(twoDays)).toMatchObject({
      value: 'example task two',
      state: 'waiting 2 days',
    })
    expect(await plugin.glance?.('now', twoDays)).toEqual({
      title: 'example task two',
      at: null,
      state: 'waiting 2 days',
    })
    // A running timer wins while it runs.
    await action(start).run({ minutes: 20 }, twoDays)
    expect(await railLine(twoDays)).toMatchObject({ value: 'example task one', state: 'running' })
  })

  it('reads "Done for today" on a closed day, ahead of the Backlog’s pick (#1437)', async () => {
    const db = testDb(plugin.migrations)
    const at = (min: number) => fakeContext({ now: new Date(T0 + min * 60_000), db }).ctx
    await action(add).run({ title: 'example task one' }, at(0))
    await action(add).run({ title: 'example task two', day: null }, at(0))
    await action(start).run({ minutes: 20 }, at(1))
    await action(stop).run({ outcome: 'done' }, at(21))
    await action(closeDay).run({}, at(22))
    expect(await railLine(at(23))).toEqual({
      value: 'Done for today',
      state: '1 done',
      tone: 'neutral',
    })
    expect(await plugin.glance?.('now', at(23))).toEqual({
      title: 'Done for today',
      at: null,
      state: 'done for today',
    })
    // The next morning the day is open again, and the Backlog's pick is back.
    expect(await railLine(at(24 * 60))).toMatchObject({ value: 'example task two' })
  })
})
