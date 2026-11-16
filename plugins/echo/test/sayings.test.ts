// The Echo portal's sayings (#494) on a stand-in bridge, with a fake clock and fake timers: the
// hold of 30 seconds per saying, the close 5 seconds after the open, one echo.said per flip, the
// close on stop, the hold kept over a restart by last_said_at, and the steps for a bridge that
// isn't paired. matter.js's own controller sees the flip in bridge.test.ts. Synthetic labels only.
import type { PluginContext, PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { addSaying, removeSaying, said, say, sayings } from '../contract.ts'
import type { Bridge, BridgeOptions } from '../server/bridge.ts'
import { echoPlugin, PAIR_STEP } from '../server/index.ts'

const T0 = new Date('2026-01-02T03:04:05.000Z').getTime()

/** A stand-in for the matter.js bridge: paired unless told, and every flip it was told. */
function standIn(paired = true) {
  const flips: [string, boolean][] = []
  const starts: BridgeOptions[] = []
  const bridge = {
    port: 0,
    view: () => ({ commissioned: paired, controllers: [], window: null }),
    windowOpen: () => false,
    addSaying: () => Promise.resolve(),
    removeSaying: () => Promise.resolve(),
    setSaying: (id: string, open: boolean) => {
      flips.push([id, open])
      return Promise.resolve()
    },
    stop: () => Promise.resolve(),
  }
  const startBridge = (opts: BridgeOptions) => {
    starts.push(opts)
    return Promise.resolve(bridge as unknown as Bridge)
  }
  return { flips, starts, startBridge }
}

/** Every line logged, with its fields, as text. */
function capture(lines: string[]): PluginLogger {
  const line = (a: unknown, b?: unknown) => {
    lines.push(`${JSON.stringify(a)} ${typeof b === 'string' ? b : ''}`)
  }
  return { debug: line, info: line, warn: line, error: line }
}

function setup(paired = true, db = testDb(echoPlugin().migrations)) {
  const fake = standIn(paired)
  const closes: { ms: number; run: () => void }[] = []
  const plugin = echoPlugin({
    startBridge: fake.startBridge,
    sayAfter: (ms, run) => {
      const t = { ms, run }
      closes.push(t)
      return () => {
        closes.splice(closes.indexOf(t), 1)
      }
    },
  })
  const logged: string[] = []
  /** A context at `ms` after T0 on the same database. */
  const at = (ms: number) =>
    fakeContext({ now: new Date(T0 + ms), db, log: capture(logged), secrets: new Map() })
  const run = async <C extends { name: string; output: z.ZodType }>(
    contract: C,
    input: object,
    ctx: PluginContext,
  ): Promise<z.output<C['output']>> => {
    const found = plugin.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error('no such action')
    return contract.output.parse(await found.run(input, ctx)) as z.output<C['output']>
  }
  const start = async () => {
    const handle = await plugin.service?.start(at(0).ctx, new AbortController().signal)
    if (handle === undefined) throw new Error('no service')
    return handle
  }
  return { ...fake, closes, logged, at, run, start, db }
}

describe('Echo sayings', () => {
  it('keeps sayings: ids it makes, labels 1 to 40 characters, at most 20, and none ships', async () => {
    const { at, run } = setup()
    const { ctx } = at(0)
    expect(await run(sayings, {}, ctx)).toEqual({ choices: [], wait: {} })
    const { choices } = await run(addSaying, { label: 'Saying A' }, ctx)
    expect(choices[0]?.id).toMatch(/^sy-[a-z]{8}$/)
    expect(addSaying.input.safeParse({ label: '' }).success).toBe(false)
    expect(addSaying.input.safeParse({ label: 'x'.repeat(41) }).success).toBe(false)
    for (let i = 1; i < 20; i++) await run(addSaying, { label: `Saying ${String(i)}` }, ctx)
    await expect(run(addSaying, { label: 'Saying B' }, ctx)).rejects.toMatchObject({
      code: 'too_many',
    })
    expect((await run(sayings, {}, ctx)).choices).toHaveLength(20)
    const id = choices[0]?.id ?? ''
    expect((await run(removeSaying, { sayingId: id }, ctx)).choices).toHaveLength(19)
    await expect(run(removeSaying, { sayingId: id }, ctx)).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('flips open, closes after 5 seconds, publishes echo.said once, and holds that saying for 30 seconds only', async () => {
    const { at, run, start, flips, closes, starts } = setup()
    const first = at(0)
    const a = (await run(addSaying, { label: 'Saying A' }, first.ctx)).choices[0]?.id ?? ''
    const b = (await run(addSaying, { label: 'Saying B' }, first.ctx)).choices[1]?.id ?? ''
    const handle = await start()
    // The bridge starts with every saying, each set closed as it's added.
    expect(starts[0]?.sayings?.map((s) => s.id)).toEqual([a, b])
    expect(await run(say, { sayingId: a }, first.ctx)).toEqual({ said: true })
    expect(flips).toEqual([[a, true]])
    expect(closes.map((c) => c.ms)).toEqual([5_000])
    expect(first.emitted.filter((e) => e.topic === said.topic)).toEqual([
      { topic: said.topic, payload: { sayingId: a, at: new Date(T0).toISOString() } },
    ])
    closes.shift()?.run()
    expect(flips).toEqual([
      [a, true],
      [a, false],
    ])
    // Inside the 30 seconds: nothing flips, and no event.
    const soon = at(10_500)
    expect(await run(say, { sayingId: a }, soon.ctx)).toEqual({ said: false, retryInSeconds: 20 })
    expect((await run(sayings, {}, soon.ctx)).wait).toEqual({ [a]: 20, [b]: 0 })
    expect(soon.emitted.filter((e) => e.topic === said.topic)).toEqual([])
    // Another saying is not held back.
    expect(await run(say, { sayingId: b }, soon.ctx)).toEqual({ said: true })
    expect(await run(say, { sayingId: a }, at(29_999).ctx)).toEqual({
      said: false,
      retryInSeconds: 1,
    })
    expect(await run(say, { sayingId: a }, at(30_000).ctx)).toEqual({ said: true })
    expect(flips.filter(([, open]) => open)).toEqual([
      [a, true],
      [b, true],
      [a, true],
    ])
    await handle.stop()
  })

  it('lets one of two calls in the same tick flip', async () => {
    const { at, run, start, flips } = setup()
    const { ctx, emitted } = at(0)
    const a = (await run(addSaying, { label: 'Saying A' }, ctx)).choices[0]?.id ?? ''
    const handle = await start()
    const answers = await Promise.all([
      run(say, { sayingId: a }, ctx),
      run(say, { sayingId: a }, ctx),
    ])
    expect(answers).toContainEqual({ said: true })
    expect(answers).toContainEqual({ said: false, retryInSeconds: 30 })
    expect(flips).toEqual([[a, true]])
    expect(emitted.filter((e) => e.topic === said.topic)).toHaveLength(1)
    await handle.stop()
  })

  it('closes an open saying at once on stop, and keeps the hold over a restart by last_said_at', async () => {
    const db = testDb(echoPlugin().migrations)
    const one = setup(true, db)
    const a = (await one.run(addSaying, { label: 'Saying A' }, one.at(0).ctx)).choices[0]?.id ?? ''
    const handle = await one.start()
    expect(await one.run(say, { sayingId: a }, one.at(0).ctx)).toEqual({ said: true })
    await handle.stop()
    expect(one.flips).toEqual([
      [a, true],
      [a, false],
    ])
    expect(one.closes).toEqual([])
    // A new core: nothing in memory, the saved time holds the saying.
    const two = setup(true, db)
    const again = await two.start()
    expect(await two.run(say, { sayingId: a }, two.at(12_000).ctx)).toEqual({
      said: false,
      retryInSeconds: 18,
    })
    expect(await two.run(say, { sayingId: a }, two.at(30_000).ctx)).toEqual({ said: true })
    await again.stop()
  })

  it('answers not_found for an unknown saying, and the step to take when the bridge is unpaired or stopped', async () => {
    const unpaired = setup(false)
    const { ctx } = unpaired.at(0)
    const a = (await unpaired.run(addSaying, { label: 'Saying A' }, ctx)).choices[0]?.id ?? ''
    await expect(unpaired.run(say, { sayingId: 'sy-zzzzzzzz' }, ctx)).rejects.toMatchObject({
      code: 'not_found',
    })
    // Stopped: the bridge isn't running yet.
    await expect(unpaired.run(say, { sayingId: a }, ctx)).rejects.toMatchObject({
      code: 'not_set_up',
    })
    const handle = await unpaired.start()
    await expect(unpaired.run(say, { sayingId: a }, ctx)).rejects.toMatchObject({
      code: 'not_set_up',
      message: PAIR_STEP,
    })
    expect(unpaired.flips).toEqual([])
    await handle.stop()
  })

  it('counts the sayings triggered on a day, and keeps labels out of its log and events', async () => {
    const { at, run, start, logged } = setup()
    const { ctx, emitted } = at(0)
    const plugin = echoPlugin()
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBeNull()
    const ids = (await run(addSaying, { label: 'Saying A' }, ctx)).choices.map((c) => c.id)
    ids.push((await run(addSaying, { label: 'Saying B' }, ctx)).choices[1]?.id ?? '')
    const handle = await start()
    await run(say, { sayingId: ids[0] ?? '' }, ctx)
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBe('1 Echo saying triggered.')
    await run(say, { sayingId: ids[1] ?? '' }, ctx)
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBe('2 Echo sayings triggered.')
    expect(await plugin.knows?.dailyLine('2026-01-01', ctx)).toBeNull()
    await handle.stop()
    const text = [...logged, ...emitted.map((e) => JSON.stringify(e))].join('\n')
    expect(text).not.toContain('Saying A')
    expect(text).not.toContain('Saying B')
    expect(Object.keys(said.payload.shape)).toEqual(['sayingId', 'at'])
  })
})
