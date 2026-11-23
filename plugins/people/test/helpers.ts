// What People's server tests share: running an action as core does. Invented people only.
import type { ActionContract, PluginContext } from '@silas/sdk'
import type { z } from 'zod'
import plugin from '../server/index.ts'

/** Runs an action as core does: the input parsed (defaults filled), the output checked. */
export async function run<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}
