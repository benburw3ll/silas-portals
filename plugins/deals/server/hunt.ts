// The hunt itself (search lane): Claude with web search, one short call per angle (plan.ts), then
// one call that turns the findings into offers. Web pages are untrusted: nothing in them is an
// instruction, and an offer's link must be one the search really returned.
import type { PluginContext } from '@silas/sdk'
import type { HuntOutcome, HuntRequest } from './types.ts'

export const runHunt = (_req: HuntRequest, _ctx: PluginContext): Promise<HuntOutcome> =>
  Promise.reject(new Error('deals: runHunt is not built yet'))
