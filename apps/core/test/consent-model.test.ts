// Consent by class (#112) and the model: a tool whose result carries a class the owner keeps
// from the AI (or, in a Telegram turn, from Telegram) is not offered, and a call of it is refused
// and never runs, also when the grid changed after the prompt was built; recall and the memory
// tool keep to a Telegram turn's door; a portal's ctx.ai request with a blocked class is refused
// before anything is reserved. Synthetic portals, facts and words; the fake AI client only.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type AiRequest,
} from '@silas/sdk'
import { pino } from 'pino'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { PHOTO_KEPT_LINE } from '../src/assistant/assistant.ts'
import { runTurn } from '../src/assistant/loop.ts'
import { MEMORY_ACTION } from '../src/assistant/prompt.ts'
import { toolName } from '../src/plugins/tools.ts'
import { pngOf, testApp, type TestApp } from './helpers.ts'

/** Every vault action that ran, by name. */
let ran: string[] = []
afterEach(() => {
  ran = []
})

const SECRET_WORDS = 'ninety blips at the vault'

/** A made-up portal: one tool reads health data, one general; one action asks the AI. */
const vault = definePlugin({
  manifest: defineManifest({
    id: 'vault',
    name: 'Example Vault',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      knows: {
        data: [
          {
            name: 'vault_blips',
            kind: 'table',
            about: 'Invented blip counts, one a day',
            granularity: 'day',
            class: 'health',
            readBy: ['vault.blips'],
          },
          {
            name: 'vault_lamps',
            kind: 'table',
            about: 'Invented lamp states',
            granularity: 'latest',
            class: 'general',
            readBy: ['vault.lamps'],
          },
        ],
      },
    }),
  }),
  actions: [
    implement(
      defineAction({
        name: 'vault.blips',
        description: "Today's blip count.",
        input: z.object({}),
        output: z.object({ blips: z.string() }),
      }),
      () => {
        ran.push('vault.blips')
        return { blips: SECRET_WORDS }
      },
    ),
    implement(
      defineAction({
        name: 'vault.lamps',
        description: 'Whether the lamps glow.',
        input: z.object({}),
        output: z.object({ on: z.boolean() }),
      }),
      () => {
        ran.push('vault.lamps')
        return { on: true }
      },
    ),
    implement(
      defineAction({
        name: 'vault.think',
        description: 'Asks the AI about the blips.',
        input: z.object({ classes: z.array(z.string()).optional() }),
        output: z.object({ text: z.string() }),
        tool: false,
      }),
      async ({ classes }, ctx) => {
        ran.push('vault.think')
        const request: AiRequest = {
          messages: [{ role: 'user', content: SECRET_WORDS }],
          maxTokens: 50,
          ...(classes === undefined
            ? {}
            : { classes: classes as NonNullable<AiRequest['classes']> }),
        }
        return { text: (await ctx.ai.ask(request)).text }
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
/** Silas's replies in turn; a router's request (JSON out) gets one it can't read. */
const script =
  (...replies: FakeReply[]): FakeResponder =>
  (req) => {
    if (req.output_config?.format !== undefined) return { text: 'not json' }
    return replies.shift() ?? { text: 'Done.' }
  }
const signal = () => new AbortController().signal
const namesOf = (tools: readonly object[]) =>
  tools.map((t) => ('name' in t && typeof t.name === 'string' ? t.name : ''))
/** The tool results of the request that answered the round before. */
const resultsOf = (t: TestApp, i: number) =>
  (t.fakeAi.requests[i]?.messages.at(-1)?.content ?? []) as Anthropic.ToolResultBlockParam[]
const textOf = (r: Anthropic.ToolResultBlockParam | undefined) =>
  typeof r?.content === 'string' ? r.content : JSON.stringify(r?.content ?? null)

describe('tools by class (#112)', () => {
  it('offers a tool only while its class may go to the AI, and to a Telegram turn’s door', async () => {
    const t = await testApp({ plugins: [vault] })
    const blips = toolName('vault.blips')
    const lamps = toolName('vault.lamps')
    const offered = (door: 'telegram' | null) =>
      namesOf(t.assistant.prompt(undefined, null, new Map(), false, door).tools)
    // The defaults change nothing.
    expect(offered(null)).toEqual(expect.arrayContaining([blips, lamps]))
    expect(offered('telegram')).toEqual(expect.arrayContaining([blips, lamps]))

    await t.consent.store.set('health', 'telegram', false)
    expect(offered(null)).toContain(blips)
    expect(offered('telegram')).not.toContain(blips)
    expect(offered('telegram')).toContain(lamps)

    await t.consent.store.set('health', 'ai', false)
    expect(offered(null)).not.toContain(blips)
    expect(offered(null)).toContain(lamps)
  })

  it('refuses a call of a tool kept back, which never runs, and logs no content', async () => {
    const lines: string[] = []
    const log = pino({ level: 'debug' }, { write: (s: string) => lines.push(s) })
    const t = await testApp({
      plugins: [vault],
      log,
      respond: script({ content: [use(toolName('vault.blips'))] }, { text: 'Not here.' }),
    })
    await t.consent.store.set('health', 'telegram', false)
    const answer = await t.assistant.ask('telegram', '7', 'vault blips please', signal())
    expect(ran).toEqual([])
    expect(answer.ran).toEqual([])
    const sent = t.fakeAi.requests.filter((r) => r.output_config?.format === undefined)
    expect(namesOf(sent[0]?.tools ?? [])).not.toContain(toolName('vault.blips'))
    const result = textOf(
      (sent[1]?.messages.at(-1)?.content as Anthropic.ToolResultBlockParam[])[0],
    )
    expect(result).toContain('class_blocked')
    expect(result).not.toContain(SECRET_WORDS)
    const refusal = lines.find((l) => l.includes('a tool call was kept back'))
    expect(JSON.parse(refusal ?? '{}')).toMatchObject({
      class: 'health',
      destination: 'telegram',
      action: 'vault.blips',
    })
    expect(lines.join('\n')).not.toContain(SECRET_WORDS)
  })

  it('checks again as the call runs: a prompt built before the change runs nothing', async () => {
    const t = await testApp({
      plugins: [vault],
      respond: script({ content: [use(toolName('vault.blips'))] }, { text: 'Not here.' }),
    })
    const prompt = t.assistant.prompt()
    expect(namesOf(prompt.tools)).toContain(toolName('vault.blips'))
    await t.consent.store.set('health', 'ai', false)
    const turn = await runTurn(
      { ai: t.ai, host: t.host, log: pino({ level: 'silent' }), consent: t.consent },
      {
        prompt,
        settings: t.assistant.store.get(),
        model: t.assistant.store.get().model.chat,
        history: [],
        message: 'blips?',
        signal: signal(),
      },
    )
    expect(ran).toEqual([])
    expect(turn.ran).toEqual([])
    expect(textOf(resultsOf(t, 1)[0])).toContain('class_blocked')
  })
})

describe('what the model reads in a Telegram turn (#112)', () => {
  it('recalls and lists no fact whose class the owner keeps off Telegram', async () => {
    const t = await testApp({
      plugins: [vault],
      respond: script(
        { content: [use(toolName(MEMORY_ACTION), { action: 'list' })] },
        { text: 'Here.' },
        { content: [use(toolName(MEMORY_ACTION), { action: 'list' })] },
        { text: 'Here.' },
      ),
    })
    await t.memory.add({
      text: 'Synthetic knee note.',
      portal: 'general',
      source: 'owner',
      sensitivity: 'health',
      pinned: true,
    })
    await t.memory.add({ text: 'Zorbulon soup on Sundays.', portal: 'general', source: 'owner' })
    await t.consent.store.set('health', 'telegram', false)
    const told = () =>
      t.fakeAi.requests
        .filter((r) => r.output_config?.format === undefined)
        .map((r) => JSON.stringify(r.messages))

    // On the hub PC's screens the knee note may go: only the AI's cell counts there.
    await t.assistant.ask('hub', 'h', 'what do you remember', signal())
    expect(told().join('\n')).toContain('Synthetic knee note.')

    t.fakeAi.requests.length = 0
    await t.assistant.ask('telegram', '7', 'what do you remember', signal())
    const telegram = told().join('\n')
    expect(telegram).not.toContain('Synthetic knee note.')
    expect(telegram).toContain('Zorbulon soup on Sundays.')
    // The memory tool ran in the turn, and counted the fact it kept back.
    expect(telegram).toContain('\\"hidden\\":1')
  })
})

describe('a photo the owner sends (#112)', () => {
  it('goes to the model only while media may go to the AI; else one plain line says it came', async () => {
    const lines: string[] = []
    const log = pino({ level: 'debug' }, { write: (s: string) => lines.push(s) })
    const t = await testApp({ plugins: [vault], log, respond: () => ({ text: 'A photo.' }) })
    const image = { mediaType: 'image/png' as const, data: pngOf(2, 2) }
    const sent = () =>
      JSON.stringify(
        t.fakeAi.requests
          .filter((r) => r.output_config?.format === undefined)
          .map((r) => r.messages),
      )
    await t.assistant.ask('telegram', '7', '[photo] what is this?', signal(), { image })
    expect(sent()).toContain('"type":"image"')

    t.fakeAi.requests.length = 0
    await t.consent.store.set('media', 'ai', false)
    await t.assistant.ask('telegram', '7', '[photo] and this?', signal(), { image })
    expect(sent()).not.toContain('"type":"image"')
    expect(sent()).toContain(JSON.stringify(PHOTO_KEPT_LINE).slice(1, -1))
    const kept = lines.find((l) => l.includes('a photo was kept from the AI'))
    expect(JSON.parse(kept ?? '{}')).toMatchObject({ class: 'media', destination: 'ai' })
    expect(kept).not.toContain('and this?')
  })
})

/** A made-up portal of health data with a goal, a daily line and a met hook, and no tools. */
const tally = definePlugin({
  manifest: defineManifest({
    id: 'tally',
    name: 'Example Tally',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      knows: {
        data: [
          {
            name: 'tally_counts',
            kind: 'table',
            about: 'Invented counts, one a day',
            granularity: 'day',
            class: 'health',
            readBy: [],
          },
        ],
      },
      wants: z.object({
        goal: z.number().nullable().default(null).describe('Daily zorb goal'),
      }),
    }),
  }),
  knows: { dailyLine: () => 'Seven zorbs so far.', met: () => true },
})

describe('a portal’s goals (#112)', () => {
  it('reach the model only while its class may go to the AI, and to a Telegram turn’s door', async () => {
    const t = await testApp({ plugins: [tally], respond: script() })
    await t.masters.update(tally, { wants: { goal: 77 } })
    const told = async (channel: 'hub' | 'telegram') => {
      t.fakeAi.requests.length = 0
      await t.assistant.ask(channel, channel === 'hub' ? 'h' : '7', 'tally zorbs?', signal())
      const turn = t.fakeAi.requests.find((r) => r.output_config?.format === undefined)
      return JSON.stringify({ system: turn?.system, messages: turn?.messages })
    }
    const goals = 'Daily zorb goal: 77'
    // The defaults let them go: the goal in the system prompt, whether it is met in the turn.
    const open = await told('telegram')
    expect(open).toContain(goals)
    expect(open).toContain('Goals met: goal')

    await t.consent.store.set('health', 'telegram', false)
    const telegram = await told('telegram')
    expect(telegram).not.toContain(goals)
    expect(telegram).not.toContain('Goals met')
    expect(telegram).not.toContain('Seven zorbs')
    // The hub PC's screens: only the AI's cell counts there.
    expect(await told('hub')).toContain(goals)

    await t.consent.store.set('health', 'ai', false)
    const hub = await told('hub')
    expect(hub).not.toContain(goals)
    expect(hub).not.toContain('Goals met')
  })
})

describe('a portal’s own AI call (#112)', () => {
  it('is refused before anything is reserved when its class is kept from the AI', async () => {
    const t = await testApp({ plugins: [vault], respond: () => ({ text: 'An answer.' }) })
    const think = (classes?: string[]) =>
      t.host.call('vault.think', classes === undefined ? {} : { classes })
    // The defaults let it go.
    expect(await think()).toMatchObject({ ok: true })
    expect(t.fakeAi.requests).toHaveLength(1)
    const spent = (await t.ai.budget.status()).spend.calls

    await t.consent.store.set('health', 'ai', false)
    // Undeclared, it carries the portal's classes: the vault's health refuses it.
    expect(await think()).toMatchObject({ ok: false, error: 'class_blocked' })
    // Declared, its own: a general one goes, a secret or made-up one never does.
    expect(await think(['general'])).toMatchObject({ ok: true })
    expect(await think(['secret'])).toMatchObject({ ok: false, error: 'class_blocked' })
    expect(await think(['zorbulon'])).toMatchObject({ ok: false, error: 'class_blocked' })
    expect(t.fakeAi.requests).toHaveLength(2)
    expect((await t.ai.budget.status()).spend.calls).toBe(spent + 1)
  })
})
