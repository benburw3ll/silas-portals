// A fill under way, for a test that asks again while one runs (#1332): the confirm's hand-over is
// caught, run with a browser that never answers, and given back once its row runs.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { expect, vi } from 'vitest'
import type { z } from 'zod'
import { basketConfirm } from '../contract.ts'
import { fills } from '../server/schema.ts'

type Run = <I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
) => Promise<z.output<O>>

/** A browser call that never answers. */
const never = () => new Promise<never>(() => undefined)

/** Confirms on `ctx` and holds its fill at its first page; answers once the fill's row runs. */
export async function fillUnderWay(run: Run, ctx: PluginContext): Promise<void> {
  const held: { work?: (later: PluginContext) => Promise<void> } = {}
  await run(
    basketConfirm,
    {},
    {
      ...ctx,
      after: (work) => {
        held.work = work
      },
    },
  )
  const stuck: PluginContext = {
    ...ctx,
    browser: { ...ctx.browser, act: never, get: never, getDrawn: never },
  }
  void held.work?.(stuck)
  await vi.waitFor(async () => {
    expect(await ctx.db.select().from(fills).where(eq(fills.state, 'running'))).toHaveLength(1)
  })
}
