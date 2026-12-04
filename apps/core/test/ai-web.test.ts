// Claude with the web tools: the tools a call is given, what it costs, the worst case it
// reserves, the sources it answers with and a turn the API pauses. Never the real API.
import type Anthropic from '@anthropic-ai/sdk'
import { ActionError, type AiRequest } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { DEFAULT_CAPS } from '../src/ai/budget.ts'
import { costUsd, WEB_FETCH_MAX_TOKENS } from '../src/ai/pricing.ts'
import { MAX_WEB_CONTINUATIONS } from '../src/ai/service.ts'
import { fakeAi, MemoryLedger } from './helpers.ts'

const NOW = new Date('2026-11-02T12:00:00Z')
const signal = () => new AbortController().signal

/** The AI service on the fake client, with the ledger it records to. */
const fakeWeb = (opts: Parameters<typeof fakeAi>[0] = {}) => {
  const ledger = new MemoryLedger()
  return { ...fakeAi({ now: () => NOW, ...opts, ledger }), ledger }
}

const hunt = (
  web: AiRequest['web'],
  model: AiRequest['model'] = 'claude-sonnet-5-5',
): AiRequest => ({
  model,
  messages: [{ role: 'user', content: 'Find a cheaper price for a synthetic item.' }],
  maxTokens: 2000,
  ...(web === undefined ? {} : { web }),
})

const spent = (entries: readonly { usd: number }[]) => entries.reduce((s, e) => s + e.usd, 0)

const direct = { type: 'direct' } as const

const searched = (
  id: string,
  ...pages: [url: string, title: string][]
): Anthropic.ContentBlock[] => [
  { type: 'server_tool_use', id, name: 'web_search', input: { query: 'q' }, caller: direct },
  {
    type: 'web_search_tool_result',
    tool_use_id: id,
    caller: direct,
    content: pages.map(([url, title]) => ({
      type: 'web_search_result',
      url,
      title,
      encrypted_content: 'synthetic',
      page_age: null,
    })),
  },
]

describe('AiService with the web tools', () => {
  it('gives Claude the tools within the limits and records the search fees', async () => {
    const { ai, fake, ledger } = fakeWeb({
      respond: () => ({
        text: 'Found one.',
        usage: { inputTokens: 30_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 500 },
        web: { searches: 3, fetches: 1 },
      }),
    })
    const reply = await ai.ask(
      'deals',
      hunt({ maxSearches: 3, maxFetches: 2, allowedDomains: ['example.com'] }),
      signal(),
    )
    expect(fake.requests[0]?.tools).toEqual([
      {
        type: 'web_search_20250305',
        name: 'web_search',
        max_uses: 3,
        allowed_domains: ['example.com'],
      },
      {
        type: 'web_fetch_20250910',
        name: 'web_fetch',
        max_uses: 2,
        max_content_tokens: WEB_FETCH_MAX_TOKENS,
        allowed_domains: ['example.com'],
      },
    ])
    // The tokens, and three searches at $0.01 each.
    const usage = {
      inputTokens: 30_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 500,
    }
    const usd = costUsd('claude-sonnet-5-5', usage) + 0.03
    expect(reply).toMatchObject({
      text: 'Found one.',
      web: { searches: 3, fetches: 1, sources: [] },
    })
    expect(reply.usd).toBeCloseTo(usd, 10)
    expect(ledger.entries).toMatchObject([
      { source: 'core:deals', usd: reply.usd, stop: 'end_turn' },
    ])

    // Haiku gets the basic tools, and no fetch tool when no pages are allowed.
    await ai.ask('deals', hunt({ maxSearches: 1 }, 'claude-haiku-5-5'), signal())
    expect(fake.requests[1]?.tools).toEqual([
      { type: 'web_search_20250305', name: 'web_search', max_uses: 1 },
    ])
    // A call that only opens the pages it was given gets no search tool, and pays no search fee.
    await ai.ask('deals', hunt({ maxSearches: 0, maxFetches: 3 }, 'claude-haiku-5-5'), signal())
    expect(fake.requests[2]?.tools).toEqual([
      {
        type: 'web_fetch_20250910',
        name: 'web_fetch',
        max_uses: 3,
        max_content_tokens: WEB_FETCH_MAX_TOKENS,
      },
    ])
  })

  it('refuses before calling when the caps can’t cover the web worst case', async () => {
    const { ai, fake, ledger } = fakeWeb({ caps: { ...DEFAULT_CAPS, callerDailyUsd: 0.1 } })
    // Five searches whose results Claude may read again at each step pass $0.10; the same
    // question without the web doesn't.
    const err: unknown = await ai
      .ask('deals', hunt({ maxSearches: 5 }), signal())
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ActionError)
    expect(err).toMatchObject({ code: 'ai_cap_reached' })
    expect(fake.requests).toEqual([])
    expect(fake.counted).toHaveLength(1)
    await ai.ask('deals', hunt(undefined), signal())
    expect(fake.requests).toHaveLength(1)

    // Limits out of range, both domain lists, and askJson with the web: refused, nothing sent.
    for (const web of [
      { maxSearches: 21 },
      { maxSearches: 0 },
      { maxSearches: 1, maxFetches: 11 },
      { maxSearches: 1, allowedDomains: ['example.com'], blockedDomains: ['example.org'] },
      { maxSearches: 1, allowedDomains: ['https://example.com'] },
    ]) {
      await expect(ai.ask('deals', hunt(web), signal())).rejects.toThrow(/Invalid AI request/)
    }
    const json = ai.askJson(
      'deals',
      z.object({ price: z.number() }),
      hunt({ maxSearches: 1 }),
      signal(),
    )
    await expect(json).rejects.toThrow(/askJson can't use the web tools/)
    await expect(json).rejects.not.toBeInstanceOf(ActionError)
    expect(fake.requests).toHaveLength(1)
    expect(ledger.entries).toHaveLength(1)
  })

  it('answers with each page found, opened or cited once', async () => {
    const { ai } = fakeWeb({
      respond: () => ({
        content: [
          ...searched(
            'srvtoolu_1',
            ['https://example.com/a', 'Page A'],
            ['https://example.org/b', 'Page B'],
            ['https://example.com/a', 'Page A again'],
          ),
          {
            type: 'server_tool_use',
            id: 'srvtoolu_2',
            name: 'web_fetch',
            input: {},
            caller: direct,
          },
          {
            type: 'web_fetch_tool_result',
            tool_use_id: 'srvtoolu_2',
            caller: direct,
            content: {
              type: 'web_fetch_result',
              url: 'https://example.org/b',
              retrieved_at: null,
              content: {
                type: 'document',
                title: 'Page B, opened',
                citations: null,
                source: { type: 'text', media_type: 'text/plain', data: 'synthetic page' },
              },
            },
          },
          { type: 'text', text: 'The best price ', citations: null },
          {
            type: 'text',
            text: 'is lower here.',
            citations: [
              {
                type: 'web_search_result_location',
                url: 'https://example.net/c',
                title: null,
                cited_text: 'synthetic',
                encrypted_index: 'synthetic',
              },
              {
                type: 'web_search_result_location',
                url: 'https://example.com/a',
                title: 'Page A',
                cited_text: 'synthetic',
                encrypted_index: 'synthetic',
              },
            ],
          },
        ],
        web: { searches: 1, fetches: 1 },
      }),
    })
    const reply = await ai.ask('deals', hunt({ maxSearches: 2, maxFetches: 1 }), signal())
    expect(reply.text).toBe('The best price is lower here.')
    expect(reply.web?.sources).toEqual([
      { url: 'https://example.com/a', title: 'Page A' },
      { url: 'https://example.org/b', title: 'Page B' },
      { url: 'https://example.net/c', title: null },
    ])
  })

  it('goes on with a paused turn within what is left, a bounded number of times', async () => {
    const { ai, fake, ledger } = fakeWeb({
      respond: (params) =>
        params.messages.length === 1
          ? {
              content: searched('srvtoolu_1', ['https://example.com/a', 'Page A']),
              stop: 'pause_turn',
              web: { searches: 2 },
            }
          : { text: 'Done.', web: { searches: 1 } },
    })
    const reply = await ai.ask('deals', hunt({ maxSearches: 4 }), signal())
    expect(fake.requests).toHaveLength(2)
    const resumed = fake.requests[1]
    expect(resumed?.messages.at(-1)).toMatchObject({ role: 'assistant' })
    expect(resumed?.tools).toMatchObject([{ name: 'web_search', max_uses: 2 }])
    expect(ledger.entries).toHaveLength(2)
    expect(reply.usd).toBeCloseTo(spent(ledger.entries), 10)
    expect(reply).toMatchObject({
      text: 'Done.',
      stopReason: 'end_turn',
      web: {
        searches: 3,
        fetches: 0,
        sources: [{ url: 'https://example.com/a', title: 'Page A' }],
      },
    })

    // A turn that keeps pausing stops after MAX_WEB_CONTINUATIONS more calls.
    const paused = fakeWeb({ respond: () => ({ text: 'Still looking.', stop: 'pause_turn' }) })
    const stuck = await paused.ai.ask('deals', hunt({ maxSearches: 1 }), signal())
    expect(paused.fake.requests).toHaveLength(1 + MAX_WEB_CONTINUATIONS)
    expect(stuck.stopReason).toBe('pause_turn')
  })
})
