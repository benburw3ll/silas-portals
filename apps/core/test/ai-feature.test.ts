// Every AI call's ledger row says what it was for: the action a portal served, or the job, command
// or alert button that ran (its site), so a month's spend reads by feature (`cli ai spend`).
import { describe, expect, it } from 'vitest'
import { aiUsage } from '../src/db/schema/core.ts'
import { formatSpend } from '../src/ops/ai.ts'
import { examplePlugin, testApp } from './helpers.ts'

describe('the AI ledger keeps each call’s feature', () => {
  it('names the action a portal served, or the site that ran', async () => {
    const t = await testApp({ plugins: [examplePlugin] })
    await t.host.call('example.ask', { question: 'A synthetic question?' })
    const site = t.host.context(
      'example',
      AbortSignal.timeout(5000),
      undefined,
      undefined,
      'example.heartbeat',
    )
    await site.ai.ask({
      system: 'Answer briefly.',
      messages: [{ role: 'user', content: 'A synthetic check' }],
      maxTokens: 64,
    })
    const rows = await t.db.orm.select().from(aiUsage)
    expect(rows.map((r) => [r.source, r.feature])).toEqual([
      ['core:example', 'example.ask'],
      ['core:example', 'example.heartbeat'],
    ])
  })

  it('prints a month by caller and feature, most first', () => {
    const lines = formatSpend({
      month: '2030-01',
      rows: [
        { source: 'core:assistant', feature: 'chat', usd: 0.3, calls: 110 },
        { source: 'telegram', feature: null, usd: 0.02, calls: 4 },
      ],
    })
    expect(lines[0]).toBe('AI spend in 2030-01: $0.32')
    expect(lines[1]).toMatch(/core:assistant\s+chat\s+110 calls\s+\$0\.30/)
    expect(lines[2]).toMatch(/telegram\s+\(no feature\)\s+4 calls/)
    expect(formatSpend({ month: '2030-02', rows: [] })).toEqual(['No AI calls in 2030-02.'])
  })
})
