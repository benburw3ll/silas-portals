// A portal asks core what a call would cost (#1153, ADR-0008): ctx.ai.estimateUsd() prices it
// with core's own costUsd() and search fee, calls nothing and records nothing, and the SDK's fake
// context answers the same, so a portal's tests see core's prices. Synthetic sizes only.
import { AI_MODELS, type AiEstimate } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { costUsd, PRICES, WEB_SEARCH_USD } from '../src/ai/pricing.ts'
import { fakeAi, MemoryLedger } from './helpers.ts'

const signal = () => new AbortController().signal

/** A short prompt, and one past every long-context threshold. */
const SIZES = [
  { promptTokens: 12_000, outputTokens: 2_000 },
  { promptTokens: 150_000, outputTokens: 3_000 },
]

describe('ctx.ai.estimateUsd', () => {
  it('is costUsd() for the same usage on each model, plus each search’s fee', async () => {
    const ledger = new MemoryLedger()
    const { ai, fake } = fakeAi({ ledger })
    const plugin = ai.forPlugin('zorbulon', signal())
    for (const model of AI_MODELS) {
      for (const size of SIZES) {
        const usage = {
          inputTokens: size.promptTokens,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: size.outputTokens,
        }
        expect(await plugin.estimateUsd({ model, ...size })).toBeCloseTo(costUsd(model, usage), 12)
        expect(await plugin.estimateUsd({ model, ...size, searches: 3 })).toBeCloseTo(
          costUsd(model, usage) + 3 * WEB_SEARCH_USD,
          12,
        )
      }
    }
    // Nothing was counted, called or recorded.
    expect(fake.counted).toHaveLength(0)
    expect(fake.requests).toHaveLength(0)
    expect(ledger.entries).toHaveLength(0)
  })

  it('answers during an assistant tool’s call, where asking for AI is refused', async () => {
    const { ai } = fakeAi()
    const tool = ai.forPlugin('zorbulon', signal(), { action: 'zorbulon.read', via: 'assistant' })
    await expect(
      tool.ask({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 }),
    ).rejects.toThrow(/never call AI/)
    const model = 'claude-haiku-5-5'
    expect(await tool.estimateUsd({ model, promptTokens: 1_000, outputTokens: 100 })).toBeCloseTo(
      (1_000 * PRICES[model].input + 100 * PRICES[model].output) / 1e6,
      12,
    )
  })

  it('refuses an estimate that is no call’s size, as a bad request is refused', async () => {
    const plugin = fakeAi().ai.forPlugin('zorbulon', signal())
    const bad = { model: 'claude-zorb-1', promptTokens: 10, outputTokens: 1 } as unknown
    await expect(plugin.estimateUsd(bad as AiEstimate)).rejects.toThrow(/Invalid AI estimate/)
    await expect(
      plugin.estimateUsd({ model: 'claude-haiku-5-5', promptTokens: -1, outputTokens: 1 }),
    ).rejects.toThrow(/Invalid AI estimate/)
  })

  it('answers the same in the SDK’s fake context, so a portal’s tests see core’s prices', async () => {
    const plugin = fakeAi().ai.forPlugin('zorbulon', signal())
    const { ai } = fakeContext().ctx
    for (const model of AI_MODELS) {
      for (const size of SIZES) {
        const estimate = { model, ...size, searches: 2 }
        expect(await ai.estimateUsd(estimate)).toBeCloseTo(await plugin.estimateUsd(estimate), 12)
      }
    }
  })
})
