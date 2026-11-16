// The Echo portal's sayings (#494) without its bridge running: what it keeps, and what its
// contract and log may carry. matter.js's own controller sees a saying's sensor in
// bridge.test.ts. Synthetic labels only.
import type { PluginContext, PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { addSaying, removeSaying, sayings } from '../contract.ts'
import { echoPlugin } from '../server/index.ts'

const T0 = new Date('2026-01-02T03:04:05.000Z').getTime()

/** Every line logged, with its fields, as text. */
function capture(lines: string[]): PluginLogger {
  const line = (a: unknown, b?: unknown) => {
    lines.push(`${JSON.stringify(a)} ${typeof b === 'string' ? b : ''}`)
  }
  return { debug: line, info: line, warn: line, error: line }
}

function setup(db = testDb(echoPlugin().migrations)) {
  const plugin = echoPlugin()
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
  return { logged, at, run, db }
}

describe('Echo sayings', () => {
  it('keeps sayings: ids it makes, labels 1 to 40 characters, at most 20, and none ships', async () => {
    const { at, run, logged } = setup()
    const { ctx, emitted } = at(0)
    expect(await run(sayings, {}, ctx)).toEqual({ choices: [] })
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
    // Ids and counts only: never a label.
    const text = [...logged, ...emitted.map((e) => JSON.stringify(e))].join('\n')
    expect(text).not.toContain('Saying A')
  })
})
