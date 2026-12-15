import type Anthropic from '@anthropic-ai/sdk'
import {
  ActionError,
  defineAction,
  defineManifest,
  definePlugin,
  failing,
  implement,
  needsSetup,
  type PortalStatus,
} from '@silas/sdk'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import {
  CHECK_NOW,
  promisesLater,
  REFUSAL_REASONS,
  REFUSED,
  TOOL_ROUNDS,
} from '../src/assistant/loop.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import { RAN_HEAD } from '../src/assistant/notes.ts'
import { NEEDS_SETUP, sentStamp } from '../src/assistant/prompt.ts'
import { startCore } from '../src/core.ts'
import { tempHome, testApp, testConfig } from './helpers.ts'

/** A synthetic lights plugin: one read, one write and one that always fails. */
const lights = definePlugin({
  manifest: defineManifest({
    id: 'lights',
    name: 'Lights',
    version: '0.1.0',
    description: 'Room lights.',
    apiVersion: 1,
  }),
  actions: [
    implement(
      defineAction({
        name: 'lights.status',
        description: 'Which rooms are on.',
        input: z.object({}),
        output: z.object({ on: z.array(z.string()) }),
      }),
      () => ({ on: ['kitchen'] }),
    ),
    implement(
      defineAction({
        name: 'lights.set',
        description: 'Turns a room on or off.',
        input: z.object({ room: z.string(), on: z.boolean() }),
        output: z.object({ room: z.string(), on: z.boolean() }),
        mutates: true,
      }),
      (input) => input,
    ),
    implement(
      defineAction({
        name: 'lights.broken',
        description: 'Always fails.',
        input: z.object({}),
        output: z.object({}),
      }),
      () => {
        throw new ActionError('bridge_down', 'The bridge is not answering.', 503)
      },
    ),
  ],
})

let ids = 0
const use = (name: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input,
  caller: { type: 'direct' },
})
const thinking: Anthropic.ThinkingBlock = { type: 'thinking', thinking: '', signature: 'sig' }

/** Answers each request with the next scripted reply, then with plain text. */
const script =
  (...replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Done.' }

const appWith = (respond: FakeResponder) => testApp({ plugins: [lights], respond })

const ask = (t: Awaited<ReturnType<typeof testApp>>, text: string) =>
  t.assistant.ask('hub', 'hub', text, new AbortController().signal)

/** A question from today as chat memory gives it to Claude (#637): stamped with when it was sent. */
const asked = (text: string): unknown =>
  expect.stringMatching(
    new RegExp(`^\\[\\w{3} \\w{3} \\d{1,2}, \\d{1,2}:\\d{2} [AP]M, today\\]\\n${text}$`),
  )

/** The tool results in one request's last message. */
const resultsOf = (req: Anthropic.MessageCreateParamsNonStreaming | undefined) =>
  (req?.messages.at(-1)?.content as Anthropic.ToolResultBlockParam[] | undefined) ?? []

describe('model routing (#139)', () => {
  const HAIKU = 'claude-haiku-5-5'
  const SONNET = 'claude-sonnet-5-5'
  const models = (t: Awaited<ReturnType<typeof testApp>>) => t.fakeAi.requests.map((r) => r.model)

  it('runs a plain message on Haiku at low effort, escalates on a signal, and sticks', async () => {
    const t = await appWith(() => ({ text: 'Sure.' }))
    expect(await ask(t, 'den lamp off')).toMatchObject({ model: HAIKU, reason: 'plain' })
    expect(t.fakeAi.requests[0]?.output_config).toEqual({ effort: 'low' })
    expect(await ask(t, 'why does the den lamp flicker')).toMatchObject({
      model: SONNET,
      reason: 'analysis',
    })
    expect(await ask(t, 'and the porch one?')).toMatchObject({ model: SONNET, reason: 'sticky' })
    await t.assistant.reset('hub', 'hub')
    expect(await ask(t, 'and the porch one?')).toMatchObject({ model: HAIKU, reason: 'plain' })
    expect(models(t)).toEqual([HAIKU, SONNET, SONNET, HAIKU])
    // The hub's "Try it" can pick a model.
    expect(
      await t.host.call('assistant.ask', { text: 'hello', model: 'claude-opus-5-5' }),
    ).toMatchObject({ ok: true, output: { model: 'claude-opus-5-5', reason: 'explicit' } })
  })

  it('retries a cut-short turn that only read, once, on Sonnet, from the same history', async () => {
    const t = await appWith(
      script(
        { content: [thinking, use('lights_status')] },
        { text: 'The kitch', stop: 'max_tokens' },
        { text: 'The kitchen is on.' },
      ),
    )
    const result = await ask(t, 'which rooms are on')
    expect(result).toMatchObject({
      text: 'The kitchen is on.',
      stop: 'answered',
      model: SONNET,
      reason: 'retry',
      rounds: 3,
    })
    expect(models(t)).toEqual([HAIKU, HAIKU, SONNET])
    // None of Haiku's blocks: just the message, as the first round had it.
    expect(t.fakeAi.requests[2]?.messages).toEqual(t.fakeAi.requests[0]?.messages)
    // Counted and remembered as one turn.
    await ask(t, 'thanks')
    expect(t.fakeAi.requests.at(-1)?.messages.slice(0, -1)).toEqual([
      { role: 'user', content: asked('which rooms are on') },
      { role: 'assistant', content: 'The kitchen is on.' },
    ])
  })

  it('never retries a turn whose write went through', async () => {
    const t = await appWith(
      script(
        { content: [use('lights_set', { room: 'den', on: false })] },
        { text: 'Den is o', stop: 'max_tokens' },
      ),
    )
    const result = await ask(t, 'den off')
    expect(result).toMatchObject({ stop: 'cut-short', model: HAIKU, reason: 'plain' })
    expect(models(t)).toEqual([HAIKU, HAIKU])
    expect(result.ran).toEqual([expect.objectContaining({ writes: true, outcome: 'done' })])
  })

  it('keeps the first answer when the retry cannot run', async () => {
    const t = await appWith((params) => {
      if (params.model === SONNET) throw new Error('synthetic outage')
      return { text: 'Partial', stop: 'max_tokens' }
    })
    expect(await ask(t, 'which rooms')).toMatchObject({
      text: 'Partial …(cut short)',
      stop: 'cut-short',
      model: HAIKU,
      reason: 'plain',
    })
    expect(models(t)).toEqual([HAIKU, SONNET])
  })

  it('keeps the first answer when the caps refuse the retry', async () => {
    const t = await appWith(script({ text: 'Partial', stop: 'max_tokens' }))
    await t.assistant.store.update({ model: { maxTokens: 16_000 } })
    // $0.95 spent: Haiku's worst case fits under $1 a day, Sonnet's ($0.16) does not.
    t.db.sqlite.exec(
      `INSERT INTO ai_usage (at, day, source, model, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, usd, stop, estimated)
       VALUES ('${new Date().toISOString()}', '${new Date().toISOString().slice(0, 10)}', 'core:other', 'claude-sonnet-5-5', 0, 0, 0, 0, 0.95, 'end_turn', 0)`,
    )
    expect(await ask(t, 'which rooms')).toMatchObject({
      text: 'Partial …(cut short)',
      stop: 'cut-short',
      model: HAIKU,
      reason: 'plain',
    })
    expect(models(t)).toEqual([HAIKU])
  })

  it('does not carry a model picked in "Try it" over to the next message', async () => {
    const t = await appWith(() => ({ text: 'Sure.' }))
    await t.host.call('assistant.ask', { text: 'hello', model: SONNET })
    expect(await ask(t, 'and now?')).toMatchObject({ model: HAIKU, reason: 'plain' })
  })
})

describe('the tool loop', () => {
  it('runs parallel calls together, sends their results back in one message, and answers', async () => {
    const calls = [use('lights_status'), use('lights_set', { room: 'kitchen', on: false })]
    const t = await appWith(script({ content: [thinking, ...calls] }, { text: 'Kitchen is off.' }))
    const result = await ask(t, 'kitchen off')
    expect(result).toMatchObject({
      text: 'Kitchen is off.',
      tools: ['lights_status', 'lights_set'],
      rounds: 2,
      stop: 'answered',
    })
    const [first, second] = t.fakeAi.requests
    expect(first?.messages).toEqual([
      { role: 'user', content: expect.stringMatching(/^\[.+\]\nkitchen off$/) as unknown },
    ])
    expect(first?.tools?.map((x) => (x as Anthropic.Tool).name)).toEqual([
      'lights_status',
      'lights_set',
      'lights_broken',
      'assistant_rules',
      'assistant_memory',
      'assistant_propose',
      'assistant_automations',
      // The console's tiles (#977).
      'assistant_desktop',
      'assistant_setTiles',
      // Reading back the days (#1000): offered whatever portals a message touches.
      'assistant_days',
      'assistant_noticed',
      // The timeline's query tools (#107): whole, since the turn sends no search to defer them to.
      'assistant_timeline',
      'assistant_trend',
      'assistant_compare',
      'assistant_correlate',
    ])
    expect(first?.tool_choice).toEqual({ type: 'auto' })
    // Claude's turn goes back exactly as it came, then both results together.
    expect(second?.messages.slice(1)).toEqual([
      { role: 'assistant', content: [thinking, ...calls] },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: calls[0]?.id, content: '{"on":["kitchen"]}' },
          {
            type: 'tool_result',
            tool_use_id: calls[1]?.id,
            content: '{"room":"kitchen","on":false}',
          },
        ],
      },
    ])
    // The same prompt and tools on every round, so the cache and thinking hold.
    expect(second?.system).toEqual(first?.system)
    expect(second?.tools).toEqual(first?.tools)
  })

  it('never runs or holds a tool call that max_tokens cut off, and tells Claude so', async () => {
    // The reply ends inside its last block: that call's input is only the part that arrived.
    const calls = [
      use('lights_set', { room: 'kitchen', on: false }),
      use('lights_set', { room: 'den', on: false }),
    ]
    const t = await appWith(
      script({ content: calls, stop: 'max_tokens' }, { text: 'Kitchen off.' }),
    )
    const result = await ask(t, 'kitchen and den off')
    // The complete call before it ran; the cut one did not.
    expect(result.ran).toEqual([expect.objectContaining({ tool: 'lights_set', outcome: 'done' })])
    expect(result.tools).toEqual(['lights_set', 'lights_set'])
    const [done, cut] = resultsOf(t.fakeAi.requests[1])
    expect(done).toEqual({
      type: 'tool_result',
      tool_use_id: calls[0]?.id,
      content: '{"room":"kitchen","on":false}',
    })
    expect(cut).toMatchObject({ tool_use_id: calls[1]?.id, is_error: true })
    expect(JSON.parse(cut?.content as string)).toMatchObject({ error: 'failed', code: 'cut_off' })

    // An old message holds every change for the owner's yes (#86): a cut one is not held either.
    const late = await appWith(
      script({ content: [use('lights_set', { room: 'den', on: false })], stop: 'max_tokens' }),
    )
    const held = await late.assistant.ask('hub', 'hub', 'den off', new AbortController().signal, {
      late: { sentAt: new Date(Date.now() - 3_600_000) },
    })
    expect(held.held).toBeUndefined()
    expect(held.ran).toEqual([])
    expect(resultsOf(late.fakeAi.requests[1])[0]).toMatchObject({ is_error: true })
  })

  it('treats a reply the context window cut off like one max_tokens cut off', async () => {
    // It too ends inside its last block: the call there never runs, and the text is cut short.
    const cut = use('lights_set', { room: 'den', on: false })
    const t = await appWith(
      script(
        { content: [cut], stop: 'model_context_window_exceeded' },
        { content: [use('lights_set', { room: 'hall', on: false })] },
        { text: 'Hall is o', stop: 'model_context_window_exceeded' },
      ),
    )
    const result = await ask(t, 'den and hall off')
    expect(resultsOf(t.fakeAi.requests[1])[0]).toMatchObject({
      tool_use_id: cut.id,
      is_error: true,
    })
    expect(JSON.parse(resultsOf(t.fakeAi.requests[1])[0]?.content as string)).toMatchObject({
      code: 'cut_off',
    })
    // Only the whole call (the hall's) ran; the answer after it says it was cut short.
    expect(result.ran).toEqual([expect.objectContaining({ tool: 'lights_set', outcome: 'done' })])
    expect(result).toMatchObject({ text: 'Hall is o …(cut short)', stop: 'cut-short' })
  })

  it('saves both rules when one reply adds two', async () => {
    // Parallel calls run together: each change to Silas's settings must build on the one before.
    const t = await appWith(
      script(
        {
          content: [
            use('assistant_rules', { action: 'add', text: 'Always answer in one line' }),
            use('assistant_rules', { action: 'add', text: 'Never use emoji' }),
          ],
        },
        { text: 'Both rules are saved.' },
      ),
    )
    await t.assistant.store.update({ rules: [] })
    const result = await ask(t, 'from now on answer in one line, and never use emoji')
    expect(result.ran.map((r) => r.outcome)).toEqual(['done', 'done'])
    expect(t.assistant.store.get().rules.map((r) => r.text)).toEqual([
      'Always answer in one line',
      'Never use emoji',
    ])
  })

  it('sends an answer that promises a later check back once, to check now', async () => {
    const t = await appWith(
      script(
        { text: "The hall is on. I'll check the lights to make sure it saved." },
        { content: [use('lights_status')] },
        { text: 'Checked: the kitchen is on.' },
      ),
    )
    expect(await ask(t, 'hall on')).toMatchObject({
      text: 'Checked: the kitchen is on.',
      stop: 'answered',
      rounds: 3,
      tools: ['lights_status'],
    })
    expect(t.fakeAi.requests[1]?.messages.at(-1)).toEqual({ role: 'user', content: CHECK_NOW })
    expect(t.fakeAi.requests[1]?.tool_choice).toEqual({ type: 'auto' })

    // Once only: a second promise is the answer.
    const again = await appWith(() => ({ text: 'Let me get back to you on that.' }))
    expect(await ask(again, 'hall on')).toMatchObject({ rounds: 2, stop: 'answered' })
    expect(again.fakeAi.requests).toHaveLength(2)

    expect(promisesLater('I’ll check the plan to make sure it saved.')).toBe(true)
    expect(promisesLater('Let me verify that for you.')).toBe(true)
    // What a portal does, or what waits on the owner's next message, is no promise to come back.
    expect(promisesLater("Tell me what you've had and I'll tick it off.")).toBe(false)
    expect(promisesLater("Tell me when you're done and I'll check them off.")).toBe(false)
    expect(promisesLater("I'll check in at 8 PM, as the plan says.")).toBe(false)
  })

  it(`stops tools after ${String(TOOL_ROUNDS)} rounds and asks for an answer without them`, async () => {
    const t = await appWith((params) =>
      params.tool_choice?.type === 'none'
        ? { text: 'Giving up on more checks.' }
        : { content: [use('lights_status')] },
    )
    const result = await ask(t, 'keep checking')
    const rounds = [...Array<string>(TOOL_ROUNDS).fill('auto'), 'none']
    // Haiku used every tool round with only reads, so Sonnet tries once more (#139).
    expect(t.fakeAi.requests.map((r) => r.tool_choice?.type)).toEqual([...rounds, ...rounds])
    expect(result).toMatchObject({
      rounds: 14,
      text: 'Giving up on more checks.',
      model: 'claude-sonnet-5-5',
      reason: 'retry',
    })
    expect(result.tools).toHaveLength(2 * TOOL_ROUNDS)
  })

  it('refuses switched-off and unknown tools, and passes a tool’s own error on', async () => {
    const t = await appWith(
      script({
        content: [use('lights_set', { room: 'hall', on: true }), use('nope'), use('lights_broken')],
      }),
    )
    await t.assistant.store.update({ tools: { 'lights.set': false } })
    await ask(t, 'hall on')
    const [first, second] = t.fakeAi.requests
    expect(first?.tools?.map((x) => (x as Anthropic.Tool).name)).not.toContain('lights_set')
    expect(first?.system).not.toContain('lights_set')
    expect(
      resultsOf(second).map((r) => [r.is_error, JSON.parse(r.content as string) as unknown]),
    ).toEqual([
      [
        true,
        {
          error: 'failed',
          code: 'not_allowed',
          message:
            "The owner doesn't let you use this tool (Never, in the portal masters or Assistant settings).",
        },
      ],
      [true, { error: 'failed', code: 'unknown_tool', message: 'Unknown tool.' }],
      [true, { error: 'failed', code: 'bridge_down', message: 'The bridge is not answering.' }],
    ])
  })

  it('tells Claude what was wrong with a tool’s input or output, and trims long results to valid JSON', async () => {
    const big = definePlugin({
      manifest: defineManifest({
        id: 'big',
        name: 'Big',
        version: '0.1.0',
        description: 'Big.',
        apiVersion: 1,
      }),
      actions: [
        implement(
          defineAction({
            name: 'big.dump',
            description: 'A lot.',
            input: z.object({}),
            output: z.object({ s: z.string(), list: z.array(z.number()) }),
          }),
          () => ({ s: 'x'.repeat(20_000), list: Array.from({ length: 500 }, (_, i) => i) }),
        ),
        implement(
          defineAction({
            name: 'big.odd',
            description: 'Answers outside its contract.',
            input: z.object({}),
            output: z.object({ n: z.number() }),
          }),
          () => ({ n: 'not a number' }) as unknown as { n: number },
        ),
      ],
    })
    const t = await testApp({
      plugins: [lights, big],
      respond: script({
        content: [use('lights_set', { room: 3 }), use('big_dump'), use('big_odd')],
      }),
    })
    await ask(t, 'go')
    const [bad, dump, odd] = resultsOf(t.fakeAi.requests[1])
    expect(JSON.parse(bad?.content as string)).toMatchObject({
      error: 'invalid_input',
      issues: [{ path: ['room'] }, { path: ['on'] }],
    })
    // The output's issues, which were once dropped (#206).
    expect(JSON.parse(odd?.content as string)).toMatchObject({
      error: 'invalid_output',
      issues: [{ path: ['n'], message: expect.stringContaining('number') as unknown }],
    })
    // Trimmed, it still parses, and says so (#206).
    const text = dump?.content as string
    expect(text.length).toBeLessThanOrEqual(8000)
    const trimmed = JSON.parse(text) as { trimmed: string; result: { s: string; list: unknown[] } }
    expect(trimmed.trimmed).toMatch(/^The result had \d+ characters/)
    expect(trimmed.result.s).toBe('x'.repeat(4000) + '…')
    expect(trimmed.result.list.at(-1)).toBe('…400 more')
    expect(dump?.is_error).toBeUndefined()
  })

  it("keeps the API's refusal explanation out of the reply, with a sentence only for a known category (#1064)", async () => {
    const noRetry = { escalation: { on: false } }
    const refusal = async (category: string | null) => {
      const app = await appWith(
        script({
          stop: 'refusal',
          stopDetails: {
            type: 'refusal',
            category,
            explanation:
              'Safeguards flagged this message. Developers: see https://example.test/refusals.',
          } as never,
        }),
      )
      await app.assistant.store.update(noRetry)
      return await ask(app, 'x')
    }
    const flagged = await refusal('cyber')
    expect(flagged.stop).toBe('refused')
    expect(flagged.tools).toEqual([])
    expect(flagged.text).not.toMatch(/https?:|example\.test|Safeguards|Developers/)
    expect(flagged.text).toBe(`${REFUSED} ${REFUSAL_REASONS.cyber ?? ''}`)
    expect((await refusal('a_new_category')).text).toBe(REFUSED)
    expect((await refusal(null)).text).toBe(REFUSED)
  })

  it('answers a refusal, a cut-off reply and a reached cap the way v0.1 does', async () => {
    const refused = await appWith(
      script({
        stop: 'refusal',
        stopDetails: { type: 'refusal', category: 'cyber', explanation: null },
      }),
    )
    // Without escalation, so no retry on the larger model (#139) follows.
    const noRetry = { escalation: { on: false } }
    await refused.assistant.store.update(noRetry)
    expect(await ask(refused, 'x')).toMatchObject({
      text: `${REFUSED} ${REFUSAL_REASONS.cyber ?? ''}`,
      stop: 'refused',
    })
    const cut = await appWith(script({ text: 'The answer is', stop: 'max_tokens' }))
    await cut.assistant.store.update(noRetry)
    expect(await ask(cut, 'x')).toMatchObject({
      text: 'The answer is …(cut short)',
      stop: 'cut-short',
    })

    const capped = await appWith(script())
    await capped.assistant.store.update({ model: { chat: 'claude-sonnet-5-5', maxTokens: 16_000 } })
    // Sonnet's 16,000 output tokens could cost $0.16; with $0.95 spent, that passes $1 a day.
    capped.db.sqlite.exec(
      `INSERT INTO ai_usage (at, day, source, model, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, usd, stop, estimated)
       VALUES ('${new Date().toISOString()}', '${new Date().toISOString().slice(0, 10)}', 'core:other', 'claude-sonnet-5-5', 0, 0, 0, 0, 0.95, 'end_turn', 0)`,
    )
    const r = await ask(capped, 'x')
    expect(r.stop).toBe('cap')
    expect(r.text).toMatch(/^⛔ This would pass the daily AI cap of \$1\.00/)
    // A message that never reached Claude isn't counted or remembered.
    await capped.assistant.store.update({ model: { maxTokens: 1024 } })
    expect(await ask(capped, 'y')).toMatchObject({ stop: 'answered' })
    expect(capped.fakeAi.requests.at(-1)?.messages).toHaveLength(1)
  })
})

/** A chat's memory, as stored. */
const remembered = (t: Awaited<ReturnType<typeof testApp>>) =>
  t.db.sqlite.prepare('SELECT role, text FROM assistant_messages ORDER BY id').all()

describe('a turn that stops midway', () => {
  it('names what already ran, in its reply and in chat memory, when a cap stops it', async () => {
    // The first round's reply costs more than a day's cap, so the second round is refused.
    const t = await appWith(
      script({
        content: [
          use('lights_status'),
          use('lights_set', { room: 'kitchen', on: false }),
          use('lights_broken'),
        ],
        usage: { outputTokens: 200_000 },
      }),
    )
    await t.assistant.store.update({ model: { chat: 'claude-sonnet-5-5' } })
    const result = await ask(t, 'kitchen off')
    expect(result.stop).toBe('cap')
    expect(result.text).toMatch(/^⛔ This would pass the /)
    expect(result.text).toContain(
      '\n\nWhat ran before that:\n' +
        '- Done: Turns a room on or off\n- Tried, but failed: lights.broken\n- Looked up: lights.status',
    )
    expect(t.fakeAi.requests).toHaveLength(1)
    expect(remembered(t)).toEqual([
      { role: 'user', text: 'kitchen off' },
      { role: 'assistant', text: result.text },
    ])
  })

  it('stops at its signal, and leaves a write that is running to finish', async () => {
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    let cutOff: boolean | null = null
    const blinds = definePlugin({
      manifest: defineManifest({
        id: 'blinds',
        name: 'Blinds',
        version: '0.1.0',
        description: 'Window blinds.',
        apiVersion: 1,
      }),
      actions: [
        implement(
          defineAction({
            name: 'blinds.close',
            label: 'Close the blinds',
            description: 'Closes them, slowly.',
            input: z.object({}),
            output: z.object({}),
            mutates: true,
          }),
          async (_input, ctx) => {
            started.resolve(undefined)
            await release.promise
            cutOff = ctx.signal.aborted
            return {}
          },
        ),
      ],
    })
    const t = await testApp({
      plugins: [lights, blinds],
      respond: script(
        { content: [use('lights_set', { room: 'hall', on: false })] },
        { content: [use('blinds_close')] },
      ),
    })
    const deadline = new AbortController()
    const asking = t.assistant.ask('telegram', '42', 'good night', deadline.signal)
    await started.promise
    // What AbortSignal.timeout() aborts with.
    deadline.abort(new DOMException('The operation timed out.', 'TimeoutError'))
    const result = await asking
    expect(result).toMatchObject({
      stop: 'deadline',
      text:
        '⚠️ This took too long, so I stopped.\n\nWhat ran before that:\n' +
        '- Done: Turns a room on or off\n- May be done (no clear answer): Close the blinds',
    })
    expect(cutOff).toBeNull()
    release.resolve(undefined)
    await vi.waitFor(() => {
      expect(cutOff).toBe(false)
    })
    // The next turn's Claude sees what went through.
    await t.assistant.ask('telegram', '42', 'try again', new AbortController().signal)
    expect(t.fakeAi.requests.at(-1)?.messages.slice(0, -1)).toEqual([
      { role: 'user', content: asked('good night') },
      { role: 'assistant', content: result.text },
    ])

    // A signal that fires during the AI call, before any tool: answered at once, not remembered.
    const waiting = await appWith(
      (_params, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(signal.reason as Error)
          })
        }),
    )
    const stopping = new AbortController()
    const pending = waiting.assistant.ask('hub', 'hub', 'hello', stopping.signal)
    await vi.waitFor(() => {
      expect(waiting.fakeAi.requests).toHaveLength(1)
    })
    stopping.abort(new Error('core is stopping'))
    expect(await pending).toMatchObject({
      stop: 'cancelled',
      text:
        '⚠️ I was stopped before I finished (core is stopping). ' +
        'Nothing ran before that, so nothing was changed.',
      ran: [],
    })
    expect(remembered(waiting)).toEqual([])
  })

  it('leaves out a call that never ran, and is unsure of a write whose result was refused', async () => {
    const fan = definePlugin({
      manifest: defineManifest({
        id: 'fan',
        name: 'Fan',
        version: '0.1.0',
        description: 'A ceiling fan.',
        apiVersion: 1,
      }),
      actions: [
        implement(
          defineAction({
            name: 'fan.spin',
            description: 'Spins the fan, and answers off contract.',
            input: z.object({}),
            output: z.object({ speed: z.number() }),
            mutates: true,
          }),
          () => ({ speed: 'fast' }) as unknown as { speed: number },
        ),
      ],
    })
    const t = await testApp({
      plugins: [lights, fan],
      respond: (params, signal) =>
        params.messages.length === 1
          ? { content: [use('lights_set', { room: 3 }), use('fan_spin')] }
          : new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => {
                reject(signal.reason as Error)
              })
            }),
    })
    const caller = new AbortController()
    const asking = t.assistant.ask('hub', 'hub', 'cool down', caller.signal)
    await vi.waitFor(() => {
      expect(t.fakeAi.requests).toHaveLength(2)
    })
    // The caller went away: a technical reason, which the reply doesn't quote.
    caller.abort()
    expect(await asking).toMatchObject({
      stop: 'cancelled',
      text:
        '⚠️ I was stopped before I finished.\n\nWhat ran before that:\n' +
        '- May be done (no clear answer): Spins the fan, and answers off contract',
      tools: ['lights_set', 'fan_spin'],
      ran: [{ tool: 'fan_spin', outcome: 'unsure' }],
    })
  })

  it('throws an AI error as before when nothing ran, and says what ran when something did', async () => {
    const fail = (): never => {
      throw new Error('internal detail')
    }
    const none = await appWith(fail)
    await expect(ask(none, 'hi')).rejects.toThrow('internal detail')
    expect(remembered(none)).toEqual([])

    const some = await appWith((params) =>
      params.messages.length === 1
        ? { content: [use('lights_set', { room: 'hall', on: true })] }
        : fail(),
    )
    const result = await ask(some, 'hall on')
    expect(result).toMatchObject({
      stop: 'error',
      text:
        "⚠️ Something went wrong. The details are in core's log.\n\n" +
        'What ran before that:\n- Done: Turns a room on or off',
    })
    expect(remembered(some)).toHaveLength(2)
  })
})

describe('chat memory and limits', () => {
  it('stamps each remembered question with when it was sent, today or an earlier day (#637)', async () => {
    const t = await appWith(() => ({ text: 'Done.' }))
    const before = new Date(Date.now() - 2 * 86_400_000)
    await new ChatMemory(t.db).remember('hub', 'hub', 'log a walk', 'Logged.', 6, before)
    await ask(t, 'anything today?')
    await ask(t, 'thanks')
    expect(sentStamp(before, new Date(), 'UTC')).toMatch(/, an earlier day\]$/)
    expect(t.fakeAi.requests.at(-1)?.messages).toEqual([
      { role: 'user', content: `${sentStamp(before, new Date(), 'UTC')}\nlog a walk` },
      { role: 'assistant', content: 'Logged.' },
      { role: 'user', content: asked('anything today\\?') },
      { role: 'assistant', content: 'Done.' },
      {
        role: 'user',
        content: expect.stringMatching(/^\[Now: [^\]]+, via the hub\]\nthanks$/) as unknown,
      },
    ])
  })

  it("carries core's record of what an answer's tools did into the next message", async () => {
    const t = await appWith(
      script(
        { content: [use('lights_set', { room: 'hall', on: true }), use('lights_status')] },
        { text: 'The hall is on.' },
      ),
    )
    await ask(t, 'hall on')
    await ask(t, 'did that save?')
    const record = `${RAN_HEAD} lights_set (a change): done; lights_status (a read): done.]`
    expect(t.fakeAi.requests.at(-1)?.messages.at(-1)?.content).toEqual(
      expect.stringMatching(/^\[Now: [^\]]+, via the hub\]\n/),
    )
    expect(t.fakeAi.requests.at(-1)?.messages.at(-1)?.content).toContain(
      `\n${record}\n[The message:]\ndid that save?`,
    )
    // Kept in memory: the next turn still has it before that question, and none after an
    // answer that ran nothing.
    await ask(t, 'thanks')
    const messages = t.fakeAi.requests.at(-1)?.messages ?? []
    expect(messages[0]).toEqual({ role: 'user', content: asked('hall on') })
    expect(messages[2]?.content).toEqual(
      asked(
        `${record.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n\\[The message:\\]\\ndid that save\\?`,
      ),
    )
    expect(messages.at(-1)?.content).not.toContain(RAN_HEAD)
  })

  it('remembers the last N questions and answers of each chat, as text', async () => {
    const t = await appWith((params) => ({ text: `Answer ${String(params.messages.length)}` }))
    await t.assistant.store.update({ limits: { memoryTurns: 2 } })
    for (const q of ['one', 'two', 'three']) await ask(t, q)
    await ask(t, 'four')
    const last = t.fakeAi.requests.at(-1)
    expect(last?.messages.slice(0, -1)).toEqual([
      { role: 'user', content: asked('two') },
      { role: 'assistant', content: 'Answer 3' },
      { role: 'user', content: asked('three') },
      { role: 'assistant', content: 'Answer 5' },
    ])
    // Telegram chats have memories of their own.
    await t.assistant.ask('telegram', '42', 'hello', new AbortController().signal)
    expect(t.fakeAi.requests.at(-1)?.messages).toHaveLength(1)

    await t.assistant.reset('hub', 'hub')
    await ask(t, 'five')
    expect(t.fakeAi.requests.at(-1)?.messages).toHaveLength(1)
  })

  it('holds the daily question limit across channels', async () => {
    const t = await appWith(script())
    await t.assistant.store.update({ limits: { asksPerDay: 2 } })
    await ask(t, 'a')
    await t.assistant.ask('telegram', '42', 'b', new AbortController().signal)
    const before = t.fakeAi.requests.length
    expect(await ask(t, 'c')).toEqual({
      text: 'Daily limit of 2 questions reached. Resets at midnight.',
      tools: [],
      rounds: 0,
      usd: 0,
      stop: 'answered',
      ran: [],
      model: null,
      reason: null,
      portals: [],
      allPortals: false,
      portalReason: null,
      // A door may add what still works (#1439).
      limited: true,
    })
    expect(t.fakeAi.requests).toHaveLength(before)
  })

  it('offers no tools of a portal that needs setup, and names its step instead (#206)', async () => {
    const step = 'Store the sensor key with `cli secrets set sensor.key`.'
    let state: PortalStatus = needsSetup(step)
    const sensor = definePlugin({
      manifest: defineManifest({
        id: 'sensor',
        name: 'Sensor',
        version: '0.1.0',
        description: 'A room sensor.',
        apiVersion: 1,
      }),
      status: () => state,
      actions: [
        implement(
          defineAction({
            name: 'sensor.read',
            description: 'The room temperature now.',
            input: z.object({}),
            output: z.object({ c: z.number() }),
          }),
          () => ({ c: 21 }),
        ),
      ],
    })
    const t = await testApp({
      plugins: [lights, sensor],
      respond: script({ content: [use('sensor_read')] }, { text: 'Not set up yet.' }),
    })
    await ask(t, 'how warm is it')
    const [first, second] = t.fakeAi.requests
    const names = first?.tools?.map((x) => (x as Anthropic.Tool).name)
    expect(names).toContain('lights_status')
    expect(names).not.toContain('sensor_read')
    const system = (first?.system as { text: string }[]).map((b) => b.text).join('\n')
    expect(system).toContain(`- Sensor: A room sensor (${NEEDS_SETUP}: ${step})`)
    expect(system).not.toContain('sensor_read')
    // Asked for anyway, it doesn't run: Claude gets the step, the one way every tool says it.
    expect(resultsOf(second).map((r) => JSON.parse(r.content as string) as unknown)).toEqual([
      { error: 'not_set_up', step },
    ])

    // Set up, the tools come back; failing keeps them, and the cause goes in the user turn.
    state = failing("The sensor didn't answer.")
    t.bus.publish('sensor.updated', {}, { retain: false })
    await ask(t, 'and now')
    const third = t.fakeAi.requests.at(-1)
    expect(third?.tools?.map((x) => (x as Anthropic.Tool).name)).toContain('sensor_read')
    expect(JSON.stringify(third?.messages.at(-1)?.content)).toContain(
      "Not working now: The sensor didn't answer.",
    )
    // The hub reads the same states, so it shows the same short cause (#257).
    const res = await t.call('GET', '/v1/portals/status', { token: t.admin })
    expect(await res.json()).toMatchObject({
      portals: expect.arrayContaining([
        { id: 'sensor', name: 'Sensor', status: failing("The sensor didn't answer.") },
      ]) as unknown,
    })
  })

  it('serves the hub’s "Try it" box as actions, for admins only', async () => {
    const t = await appWith(script({ text: 'Hi there.' }))
    const widget = await t.tokens.create('widget:lights', ['plugin:lights'])
    const post = (name: string, token: string, body: unknown = {}) =>
      t.call('POST', `/v1/actions/${name}`, { token, body })
    expect((await post('assistant.ask', widget.token, { text: 'hi' })).status).toBe(403)
    const res = await post('assistant.ask', t.admin, { text: 'hi' })
    expect(await res.json()).toEqual({
      output: {
        text: 'Hi there.',
        tools: [],
        rounds: 1,
        usd: expect.any(Number) as unknown,
        stop: 'answered',
        model: 'claude-haiku-5-5',
        reason: 'plain',
        portals: ['lights'],
        allPortals: true,
        portalReason: 'few',
      },
    })
    expect((await post('assistant.reset', t.admin)).status).toBe(200)
    // Neither is offered to Claude.
    expect(t.assistant.prompt().tools.map((x) => x.name)).not.toContain('assistant_ask')
  })

  it('keeps memory across a core restart, and logs no message or answer text', async () => {
    const { home, cleanup } = await tempHome()
    try {
      const config = testConfig(home, { logLevel: 'info' })
      const first = await startCore(config, { stdout: false, plugins: [lights] })
      const said = 'my secret question about the kitchen'
      expect(await first.plugins.call('assistant.ask', { text: said })).toMatchObject({ ok: true })
      await first.stop('test')

      const again = await startCore(config, { stdout: false, plugins: [lights] })
      expect(await again.plugins.call('assistant.ask', { text: 'and again?' })).toMatchObject({
        ok: true,
      })
      await again.stop('test')
      const log = await readFile(join(home, 'logs', 'core.log'), 'utf8')
      expect(log).toContain('"msg":"assistant answered"')
      expect(log).not.toContain('secret question')
      expect(log).not.toContain('This is a fake reply')

      const third = await startCore(config, { stdout: false, plugins: [lights] })
      const rows = third.db.sqlite
        .prepare('SELECT role, text FROM assistant_messages ORDER BY id')
        .all()
      expect(rows).toEqual([
        { role: 'user', text: said },
        { role: 'assistant', text: 'This is a fake reply.' },
        { role: 'user', text: 'and again?' },
        { role: 'assistant', text: 'This is a fake reply.' },
      ])
      await third.stop('test')
    } finally {
      await cleanup()
    }
  })
})
