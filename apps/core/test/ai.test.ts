import Anthropic from '@anthropic-ai/sdk'
import { ActionError } from '@widgetbutler/sdk'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { pino } from 'pino'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Budget, DEFAULT_CAPS, type BudgetStatus, type Caps } from '../src/ai/budget.ts'
import { AiResponseError, anthropicClient } from '../src/ai/client.ts'
import { estimateTokens, type FakeReply, type FakeResponder } from '../src/ai/fake-client.ts'
import { SqliteLedger, type Ledger, type UsageEntry } from '../src/ai/ledger.ts'
import { startCore } from '../src/core.ts'
import type { SecretStore } from '../src/secrets/store.ts'
import { Semaphore } from '../src/semaphore.ts'
import { systemTimeZone } from '../src/time.ts'
import {
  fakeAi,
  MemoryLedger,
  randomToken,
  silentLogger,
  tempHome,
  testApp,
  testConfig,
} from './helpers.ts'

const NOW = new Date('2026-11-02T12:00:00Z')
const now = () => NOW
const CAPS: Caps = { ...DEFAULT_CAPS }

const spent = (usd: number, source = 'core:example', at = NOW): UsageEntry => ({
  at,
  source,
  model: 'claude-sonnet-5-5',
  usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
  usd,
  stop: 'end_turn',
  estimated: false,
})

const ledgerWith = (...entries: UsageEntry[]) => {
  const ledger = new MemoryLedger()
  ledger.entries.push(...entries)
  return ledger
}

const budgetOn = (ledger: Ledger, caps: Caps = CAPS, log = silentLogger()) =>
  new Budget({ ledger, log, timeZone: () => 'UTC', caps, now })

const code = (err: unknown) => (err instanceof ActionError ? err.code : String(err))

describe('Budget', () => {
  it('allows a call that exactly reaches the daily cap, and refuses one a hair over', async () => {
    const budget = budgetOn(ledgerWith(spent(0.3, 'core:a'), spent(0.4, 'core:b'), spent(0.25)))
    const r = await budget.reserve('core:c', 0.05)
    budget.release(r)
    const err: unknown = await budget.reserve('core:c', 0.050001).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ActionError)
    expect(err).toMatchObject({ code: 'ai_cap_reached', status: 429 })
    expect((err as Error).message).toBe(
      'This would pass the daily AI cap of $1.00: $0.95 is spent or in progress today, and this ' +
        'call could cost up to $0.05. It resets at midnight.',
    )
  })

  it('checks the month, the total and each caller’s day too', async () => {
    const earlier = new Date('2026-11-01T12:00:00Z')
    const lastMonth = new Date('2026-10-15T12:00:00Z')
    const monthly = budgetOn(ledgerWith(spent(4.9, 'core:a', earlier)), { ...CAPS, totalUsd: 10 })
    await expect(monthly.reserve('core:b', 0.2)).rejects.toThrow(/monthly AI cap of \$5\.00/)

    const total = budgetOn(ledgerWith(spent(4.9, 'core:a', lastMonth)))
    await expect(total.reserve('core:b', 0.2)).rejects.toThrow(/total AI cap of \$5\.00/)

    const caller = budgetOn(ledgerWith(spent(0.45)))
    await expect(caller.reserve('core:example', 0.1)).rejects.toThrow(
      /daily AI cap for core:example of \$0\.50/,
    )
    await caller.reserve('core:other', 0.1)
  })

  it('counts calls still in progress until they settle or are released', async () => {
    const ledger = new MemoryLedger()
    const budget = budgetOn(ledger)
    const a = await budget.reserve('core:a', 0.4)
    const b = await budget.reserve('core:b', 0.4)
    await expect(budget.reserve('core:c', 0.4)).rejects.toThrow(/\$0\.80 is spent or in progress/)
    expect((await budget.status()).reservedUsd).toBeCloseTo(0.8, 10)

    budget.release(a)
    await budget.settle(b, spent(0.01, 'core:b'))
    expect(ledger.entries).toHaveLength(1)
    const status = await budget.status()
    expect([status.reservedUsd, status.spend.today]).toEqual([0, 0.01])
    await budget.reserve('core:c', 0.4)
  })

  it('uses the lower of its own and the shared caps', async () => {
    const ledger = new MemoryLedger()
    ledger.shared = { dailyUsd: 0.5, totalUsd: 50 }
    const budget = budgetOn(ledger, { ...CAPS, callerDailyUsd: 1 })
    expect((await budget.status()).caps).toMatchObject({ dailyUsd: 0.5, totalUsd: 5 })
    await expect(budget.reserve('core:a', 0.6)).rejects.toThrow(/daily AI cap of \$0\.50/)
  })

  it('still counts a call it could not record', async () => {
    const ledger = new MemoryLedger()
    ledger.record = () => Promise.reject(new Error('disk full'))
    const budget = budgetOn(ledger)
    await budget.settle(await budget.reserve('core:a', 0.4), spent(0.4, 'core:a'))
    await expect(budget.reserve('core:b', 0.7)).rejects.toThrow(/daily AI cap of \$1\.00: \$0\.40/)
  })

  it('warns once a day when spend passes the warning share of the daily cap', async () => {
    const lines: { msg: string }[] = []
    const sink = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(JSON.parse(chunk.toString()) as { msg: string })
        done()
      },
    })
    const budget = budgetOn(new MemoryLedger(), CAPS, pino({ level: 'warn' }, sink))
    for (const usd of [0.5, 0.31, 0.01]) {
      await budget.settle(await budget.reserve(`core:p${String(usd)}`, usd), spent(usd, 'core:x'))
    }
    expect(lines.map((l) => l.msg)).toEqual(['AI spend today has passed 80% of the daily cap'])
  })
})

/** A responder that waits until `open()` is called, to hold calls in flight. */
function gate(reply: Awaited<ReturnType<FakeResponder>> = { text: 'ok' }) {
  let open: () => void = () => undefined
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  const respond: FakeResponder = async () => {
    await opened
    return reply
  }
  return { respond, open }
}

const ask = (text = 'Hello?') => ({
  model: 'claude-sonnet-5-5' as const,
  messages: [{ role: 'user' as const, content: text }],
  maxTokens: 4000,
})

describe('AiService', () => {
  it('sends a well-formed request and records its real cost', async () => {
    const { ai, fake, ledger } = fakeAi({
      now,
      respond: () => ({
        text: 'Hi!',
        usage: { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0, outputTokens: 20 },
      }),
    })
    const reply = await ai.ask(
      'example',
      {
        system: 'Be brief.',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'What is this?' },
              { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
            ],
          },
        ],
        maxTokens: 500,
        effort: 'low',
        cache: true,
      },
      new AbortController().signal,
    )
    expect(fake.requests).toEqual([
      {
        model: 'claude-opus-5-5',
        max_tokens: 500,
        system: [{ type: 'text', text: 'Be brief.', cache_control: { type: 'ephemeral' } }],
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'What is this?' },
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
              },
            ],
          },
        ],
        output_config: { effort: 'low' },
      },
    ])
    // Opus 5.5: 100 × $4 + 900 × $0.20 + 20 × $20, per million.
    const usd = (100 * 4 + 900 * 0.2 + 20 * 20) / 1e6
    expect(reply).toEqual({
      text: 'Hi!',
      stopReason: 'end_turn',
      model: 'claude-opus-5-5',
      usd,
      usage: { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0, outputTokens: 20 },
    })
    expect((ledger as MemoryLedger).entries).toEqual([
      expect.objectContaining({ source: 'core:example', usd, estimated: false, stop: 'end_turn' }),
    ])
  })

  it('sends a PDF as a document block, and refuses one over 10 MB', async () => {
    const { ai, fake } = fakeAi({ now })
    const pdf = Buffer.from('%PDF-1.7 synthetic').toString('base64')
    const send = (data: string) =>
      ai.ask(
        'example',
        {
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Read this.' },
                { type: 'document', mediaType: 'application/pdf', data },
              ],
            },
          ],
          maxTokens: 100,
        },
        new AbortController().signal,
      )
    await send(pdf)
    expect(fake.requests[0]?.messages[0]?.content).toEqual([
      { type: 'text', text: 'Read this.' },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf } },
    ])
    const tooBig = 'A'.repeat(Math.ceil((10 * 1024 * 1024) / 3) * 4 + 4)
    await expect(send(tooBig)).rejects.toThrow()
    expect(fake.requests).toHaveLength(1)
  })

  it('refuses malformed requests as bugs, before spending anything', async () => {
    const { ai, fake } = fakeAi()
    const signal = new AbortController().signal
    const bad = [
      { ...ask(), maxTokens: 0 },
      { ...ask(), messages: [{ role: 'assistant' as const, content: 'Sure.' }] },
      { ...ask(), cache: true },
      { ...ask(), model: 'gpt-5' as 'claude-opus-5-5' },
      { ...ask(), messages: [{ role: 'user' as const, content: [] }] },
    ]
    for (const request of bad) {
      const err: unknown = await ai.ask('example', request, signal).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(Error)
      expect(err).not.toBeInstanceOf(ActionError)
      expect((err as Error).message).toMatch(/^Invalid AI request from example/)
    }
    expect(fake.requests).toEqual([])
  })

  it('lets only the calls that fit through when 5 start together near the cap', async () => {
    // $0.90 spent today; each call could cost about $0.04 (4,000 output tokens at $10 per
    // million), so only two of the five fit under the $1 daily cap.
    const { respond, open } = gate({ text: 'ok', usage: { outputTokens: 100 } })
    const ledger = ledgerWith(spent(0.45, 'core:a'), spent(0.45, 'core:b'))
    const { ai, fake } = fakeAi({ respond, ledger, now })
    const signal = new AbortController().signal
    const calls = [1, 2, 3, 4, 5].map((i) => ai.ask(`p${String(i)}`, ask(), signal))
    const early = await Promise.allSettled(calls.slice(2))
    expect(early.map((r) => (r.status === 'rejected' ? code(r.reason) : 'ok'))).toEqual([
      'ai_cap_reached',
      'ai_cap_reached',
      'ai_cap_reached',
    ])
    open()
    const first = await Promise.all(calls.slice(0, 2))
    expect(first.map((r) => r.text)).toEqual(['ok', 'ok'])
    expect(fake.requests).toHaveLength(2)

    // Their real cost was tiny, so there is room again.
    const s = await ledger.spend(NOW, 'UTC')
    expect(s.today).toBeLessThan(0.91)
    await ai.ask('p6', ask(), signal)
  })

  it('returns checked JSON for structured output, with a strict schema', async () => {
    const schema = z.object({
      kind: z.enum(['fruit', 'vegetable']),
      grams: z.number().min(0),
      notes: z.string().default(''),
    })
    const { ai, fake } = fakeAi({ respond: () => ({ text: '{"kind":"fruit","grams":120}' }) })
    const reply = await ai.askJson('example', schema, ask(), new AbortController().signal)
    expect(reply.output).toEqual({ kind: 'fruit', grams: 120, notes: '' })
    expect(fake.requests[0]?.output_config?.format).toEqual({
      type: 'json_schema',
      schema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['fruit', 'vegetable'] },
          grams: { type: 'number', description: '{minimum: 0}' },
          notes: { type: 'string', description: '{default: ""}' },
        },
        required: ['kind', 'grams'],
        additionalProperties: false,
      },
    })
  })

  it('turns a declined, cut-off or mismatched structured reply into an error', async () => {
    const schema = z.object({ n: z.number() })
    const signal = new AbortController().signal
    const run = (respond: FakeResponder) =>
      fakeAi({ respond })
        .ai.askJson('example', schema, ask(), signal)
        .catch((e: unknown) => e)
    expect(code(await run(() => ({ stop: 'refusal' })))).toBe('ai_declined')
    expect(code(await run(() => ({ text: '{"n":', stop: 'max_tokens' })))).toBe('ai_incomplete')
    const wrong = await run(() => ({ text: '{"n":"one"}' }))
    expect(wrong).not.toBeInstanceOf(ActionError)
    expect((wrong as Error).message).toMatch(
      /did not match the requested schema \(n: invalid_type\)/,
    )
  })

  it('maps API failures to clear errors and charges nothing for a refused request', async () => {
    const headers = new Headers()
    const failing = (err: Error) => {
      const { ai, ledger } = fakeAi({
        respond: () => {
          throw err
        },
      })
      return {
        result: ai.ask('example', ask(), new AbortController().signal).catch((e: unknown) => e),
        ledger: ledger as MemoryLedger,
      }
    }
    const cases: [Error, string, number][] = [
      [
        new Anthropic.AuthenticationError(401, undefined, 'bad key', headers),
        'ai_key_invalid',
        503,
      ],
      [new Anthropic.RateLimitError(429, undefined, 'slow down', headers), 'ai_rate_limited', 429],
      [
        new Anthropic.InternalServerError(529, undefined, 'overloaded', headers),
        'ai_unavailable',
        503,
      ],
      [new Anthropic.APIConnectionError({ message: 'offline' }), 'ai_unavailable', 503],
    ]
    for (const [err, errCode, status] of cases) {
      const { result, ledger } = failing(err)
      expect(await result).toMatchObject({ code: errCode, status })
      expect(ledger.entries).toEqual([])
    }
    // A 400 means core built a bad request: a bug, passed on as it is.
    const bad = new Anthropic.BadRequestError(400, undefined, 'bad request', headers)
    expect(await failing(bad).result).toBe(bad)
  })

  it('charges the worst case for a reply that broke off', async () => {
    const { ai, ledger } = fakeAi({
      now,
      respond: () => {
        throw new AiResponseError(
          new Anthropic.APIError(undefined, undefined, 'overloaded', undefined),
        )
      },
    })
    const err = await ai
      .ask('example', ask(), new AbortController().signal)
      .catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'ai_unavailable' })
    const [e] = (ledger as MemoryLedger).entries
    expect(e).toMatchObject({ estimated: true, stop: 'failed', model: 'claude-sonnet-5-5' })
    expect(e?.usage.outputTokens).toBe(4000)
    expect(e?.usd).toBeGreaterThan(0.04)
  })

  it('on abort, frees the reservation if Claude had not begun answering, else charges it', async () => {
    const before = new AbortController()
    const waiting = fakeAi({
      respond: (_, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(signal.reason as Error)
          })
        }),
    })
    const pending = waiting.ai.ask('example', ask(), before.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    before.abort(new Error('caller went away'))
    await expect(pending).rejects.toThrow('caller went away')
    expect((waiting.ledger as MemoryLedger).entries).toEqual([])
    expect((await waiting.budget.status()).reservedUsd).toBe(0)

    const during = new AbortController()
    const answering = fakeAi({
      respond: (_, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new AiResponseError(signal.reason))
          })
        }),
    })
    const call = answering.ai.ask('example', ask(), during.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    during.abort(new Error('timed out'))
    await expect(call).rejects.toThrow('timed out')
    expect((answering.ledger as MemoryLedger).entries).toEqual([
      expect.objectContaining({ estimated: true, stop: 'aborted' }),
    ])
  })

  it('says so when no API key is stored', async () => {
    const secrets = { get: () => Promise.resolve(null) } as unknown as SecretStore
    const client = anthropicClient(secrets, 'anthropic.api-key')
    await expect(
      client.countTokens(
        { model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'hi' }] },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'ai_not_configured', status: 503 })
  })
})

describe('AiService.converse', () => {
  const lights: Anthropic.Tool = {
    name: 'lights_set',
    description: 'Turns a room’s lights on or off.',
    input_schema: {
      type: 'object',
      properties: { room: { type: 'string' }, on: { type: 'boolean' } },
      required: ['room', 'on'],
      additionalProperties: false,
    },
    strict: true,
  }
  const converse = (
    messages: Anthropic.MessageParam[] = [{ role: 'user', content: 'Kitchen off, please.' }],
  ) => ({
    model: 'claude-sonnet-5-5' as const,
    system: 'You run the house.',
    tools: [lights],
    messages,
    maxTokens: 4096,
    effort: 'low' as const,
    cache: true,
  })
  const thinking: Anthropic.ThinkingBlock = { type: 'thinking', thinking: '', signature: 'sig-1' }
  const call: Anthropic.ToolUseBlock = {
    type: 'tool_use',
    id: 'toolu_1',
    name: 'lights_set',
    input: { room: 'kitchen', on: false },
    caller: { type: 'direct' },
  }

  it('sends the tools, caches the prefix and the tail, and counts the tools too', async () => {
    const { ai, fake } = fakeAi({ now, respond: () => ({ content: [thinking, call] }) })
    const reply = await ai.converse(
      'assistant',
      { ...converse(), toolChoice: 'auto' },
      new AbortController().signal,
    )
    expect(fake.requests).toEqual([
      {
        model: 'claude-sonnet-5-5',
        max_tokens: 4096,
        messages: [{ role: 'user', content: 'Kitchen off, please.' }],
        tools: [lights],
        tool_choice: { type: 'auto' },
        system: [
          { type: 'text', text: 'You run the house.', cache_control: { type: 'ephemeral' } },
        ],
        output_config: { effort: 'low' },
        cache_control: { type: 'ephemeral' },
      },
    ])
    expect(fake.counted).toEqual([
      expect.objectContaining({ tools: [lights], tool_choice: { type: 'auto' } }),
    ])
    expect(reply).toMatchObject({
      content: [thinking, call],
      stopReason: 'tool_use',
      stopDetails: null,
      model: 'claude-sonnet-5-5',
    })
  })

  it('reserves the tools’ share of the prompt as well', async () => {
    const held: number[] = []
    for (const tools of [[], [lights]]) {
      const { respond, open } = gate()
      const { ai, budget } = fakeAi({ now, respond })
      const pending = ai.converse('assistant', { ...converse(), tools }, AbortSignal.timeout(5000))
      await vi.waitFor(async () => {
        const { reservedUsd } = await budget.status()
        expect(reservedUsd).toBeGreaterThan(0)
        held.push(reservedUsd)
      })
      open()
      await pending
    }
    const [without = 0, withTools = 0] = held
    // Each of the tool's estimated tokens is reserved at Sonnet's cache-write rate, plus 5%.
    const toolTokens = estimateTokens({ tools: [lights] }) - estimateTokens({})
    expect(withTools - without).toBeCloseTo((toolTokens * 1.05 * 2.5) / 1e6, 4)
  })

  it('gives tool calls and thinking blocks back exactly, for the next round', async () => {
    const replies: FakeReply[] = [{ content: [thinking, call] }, { text: 'The kitchen is off.' }]
    const { ai, fake, ledger } = fakeAi({ now, respond: () => replies.shift() ?? {} })
    const signal = new AbortController().signal
    const first = await ai.converse('assistant', converse(), signal)
    const history: Anthropic.MessageParam[] = [
      { role: 'user', content: 'Kitchen off, please.' },
      { role: 'assistant', content: first.content },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"on":false}' }],
      },
    ]
    const second = await ai.converse(
      'assistant',
      { ...converse(history), toolChoice: 'none' },
      signal,
    )
    expect(fake.requests[1]?.messages).toEqual(history)
    expect(fake.requests[1]?.messages[1]?.content).toEqual([thinking, call])
    expect(fake.requests[1]?.tool_choice).toEqual({ type: 'none' })
    expect(second).toMatchObject({ stopReason: 'end_turn' })
    expect(second.content).toEqual([{ type: 'text', text: 'The kitchen is off.', citations: null }])
    expect((ledger as MemoryLedger).entries.map((e) => e.source)).toEqual([
      'core:assistant',
      'core:assistant',
    ])
  })

  it('passes a refusal’s details on', async () => {
    const details: Anthropic.RefusalStopDetails = {
      type: 'refusal',
      category: 'cyber',
      explanation: 'Not that one.',
    }
    const { ai } = fakeAi({ respond: () => ({ stop: 'refusal', stopDetails: details }) })
    const reply = await ai.converse('assistant', converse(), new AbortController().signal)
    expect(reply).toMatchObject({ stopReason: 'refusal', stopDetails: details, content: [] })
  })

  it('refuses malformed requests as bugs, before spending anything', async () => {
    const { ai, fake } = fakeAi()
    const signal = new AbortController().signal
    const bad = [
      { ...converse(), maxTokens: 0 },
      { ...converse(), tools: [lights, lights] },
      converse([
        { role: 'user', content: 'Kitchen off.' },
        { role: 'assistant', content: 'Sure.' },
      ]),
      converse([]),
    ]
    for (const request of bad) {
      const err: unknown = await ai.converse('assistant', request, signal).catch((e: unknown) => e)
      expect(err).not.toBeInstanceOf(ActionError)
      expect((err as Error).message).toMatch(/^Invalid AI request from assistant/)
    }
    expect(fake.requests).toEqual([])
  })

  it('stops at the caps and charges a reply that broke off its worst case', async () => {
    const full = fakeAi({ ledger: ledgerWith(spent(0.49, 'core:assistant')), now })
    const err = await full.ai
      .converse('assistant', converse(), new AbortController().signal)
      .catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'ai_cap_reached', status: 429 })
    expect(full.fake.requests).toEqual([])

    const broken = fakeAi({
      now,
      respond: () => {
        throw new AiResponseError(new Anthropic.APIError(undefined, undefined, 'gone', undefined))
      },
    })
    await expect(
      broken.ai.converse('assistant', converse(), new AbortController().signal),
    ).rejects.toMatchObject({ code: 'ai_unavailable' })
    const [e] = (broken.ledger as MemoryLedger).entries
    expect(e).toMatchObject({ source: 'core:assistant', estimated: true, stop: 'failed' })
    expect(e?.usage.outputTokens).toBe(4096)
  })
})

describe('AI in a running core beside v0.1', () => {
  it('counts v0.1’s spend, appends its own calls there and keeps a copy in its table', async () => {
    const { home, cleanup } = await tempHome()
    const legacy = join(home, 'legacy')
    await mkdir(join(legacy, 'hub'), { recursive: true })
    await mkdir(join(legacy, 'data'))
    await writeFile(
      join(legacy, 'hub', 'ai-config.json'),
      JSON.stringify({
        default_model: 'claude-sonnet-5-5',
        caps: { daily_usd: 1, monthly_usd: 5, total_usd: 5 },
        prices_per_million_usd: {
          'claude-sonnet-5-5': { input: 2, cached_input: 0.2, output: 10 },
        },
      }),
    )
    const legacyLine = {
      time: new Date().toISOString(),
      source: 'telegram',
      model: 'claude-sonnet-5-5',
      prompt_tokens: 0,
      cached_tokens: 0,
      cache_write_tokens: 0,
      completion_tokens: 10_000,
      reasoning_tokens: 0,
      stop: 'end_turn',
    }
    await writeFile(join(legacy, 'data', 'ai-usage.jsonl'), JSON.stringify(legacyLine) + '\r\n')
    const token = randomToken()
    const core = await startCore(
      testConfig(home, { legacyRoot: legacy, devPlugins: true, bootstrapToken: token }),
      { stdout: false },
    )
    try {
      const base = `http://127.0.0.1:${String(core.port)}/v1`
      const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
      const res = await fetch(`${base}/actions/example.ask`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ question: 'Hi?' }),
      })
      const { output } = (await res.json()) as { output: { usd: number } }

      const status = (await (await fetch(`${base}/ai/usage`, { headers })).json()) as BudgetStatus
      expect(status.ledger).toBe('legacy')
      expect(status.spend.calls).toBe(2)
      expect(status.spend.todayBySource).toEqual({
        telegram: expect.closeTo(0.1, 10) as number,
        'core:example': output.usd,
      })
      const lines = (await readFile(join(legacy, 'data', 'ai-usage.jsonl'), 'utf8')).split('\r\n')
      expect(JSON.parse(lines[1] ?? '')).toMatchObject({ source: 'core:example', usd: output.usd })
      expect(await new SqliteLedger(core.db).spend(new Date(), systemTimeZone())).toMatchObject({
        calls: 1,
        total: output.usd,
      })
    } finally {
      await core.stop('test done')
      await cleanup()
    }
  })
})

describe('Semaphore', () => {
  it('runs at most the limit at once, in order, and lets a waiter give up', async () => {
    const s = new Semaphore(1)
    const release = await s.acquire()
    const order: string[] = []
    const b = s.run(() => {
      order.push('b')
      return Promise.resolve()
    })
    const gaveUp = new AbortController()
    const c = s.acquire(gaveUp.signal)
    const d = s.run(() => {
      order.push('d')
      return Promise.resolve()
    })
    gaveUp.abort(new Error('gave up'))
    await expect(c).rejects.toThrow('gave up')
    expect(order).toEqual([])
    release()
    release()
    await Promise.all([b, d])
    expect(order).toEqual(['b', 'd'])
  })
})

describe('AI over HTTP', () => {
  it('runs an AI action for a widget and reports spend to admins only', async () => {
    const t = await testApp({ respond: () => ({ text: 'Paris.' }) })
    const widget = (await t.tokens.create('widget:example', ['plugin:example'])).token
    const res = await t.call('POST', '/v1/actions/example.ask', {
      token: widget,
      body: { question: 'Capital of France?' },
    })
    expect(res.status).toBe(200)
    const { output } = (await res.json()) as { output: { answer: string; usd: number } }
    expect(output.answer).toBe('Paris.')
    expect(output.usd).toBeGreaterThan(0)
    expect(t.fakeAi.requests[0]?.model).toBe('claude-haiku-5-5')

    expect((await t.call('GET', '/v1/ai/usage', { token: widget })).status).toBe(403)
    const usage = await t.call('GET', '/v1/ai/usage', { token: t.admin })
    expect(await usage.json()).toEqual({
      ledger: 'core',
      spend: {
        today: output.usd,
        month: output.usd,
        total: output.usd,
        calls: 1,
        todayCalls: 1,
        todayBySource: { 'core:example': output.usd },
      },
      caps: DEFAULT_CAPS,
      reservedUsd: 0,
    })
  })

  it('answers 429 with the reason when a cap is reached', async () => {
    const t = await testApp()
    await new SqliteLedger(t.db).record(spent(1, 'core:other', new Date()), 'UTC')
    const res = await t.call('POST', '/v1/actions/example.ask', {
      token: t.admin,
      body: { question: 'Still there?' },
    })
    expect(res.status).toBe(429)
    expect(await res.json()).toMatchObject({
      error: 'ai_cap_reached',
      message: expect.stringMatching(/daily AI cap of \$1\.00/) as string,
    })
    expect(t.fakeAi.requests).toEqual([])
  })
})
