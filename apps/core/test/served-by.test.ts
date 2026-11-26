// ctx.automation and callerOf() (ADR-0068 decisions 2 and 4, condition 10): only the engine's own
// call says which automation, and core's record of a call's caller sits beside its context.
import { fakeContext } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { callerOf, ownersDoorCaller, servedBy, type CallerKind } from '../src/plugins/host.ts'

describe('servedBy', () => {
  it("names the automation for the engine's own call, and no other", () => {
    const { ctx } = fakeContext()
    expect(servedBy(ctx, { kind: 'automation', id: 'core.lights1' }).automation).toBe(
      'core.lights1',
    )
    const others: CallerKind[] = ['plugin', 'nudge', 'http', 'assistant', 'telegram', 'core']
    for (const kind of others) {
      expect(servedBy(ctx, { kind, id: 'core.lights1' }).automation).toBeNull()
    }
    expect(servedBy(ctx, undefined).automation).toBeNull()
    // The context a call was served with is never changed in place.
    expect(ctx.automation).toBeNull()
  })

  it("keeps the door's caller beside the context, and nothing for a context no call was made for", () => {
    const { ctx } = fakeContext()
    expect(callerOf(ctx)).toBeUndefined()
    const door = ownersDoorCaller('example')
    expect(callerOf(servedBy(ctx, door))).toBe(door)
    const run = servedBy(fakeContext().ctx, { kind: 'automation', id: 'core.lights1' })
    expect(callerOf(run)).toEqual({ kind: 'automation', id: 'core.lights1' })
  })
})
