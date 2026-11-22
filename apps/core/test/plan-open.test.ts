// #999 (ADR-0050): a chat keeps one plan open while the owner and Silas talk. Later turns add to
// it, Silas takes items out of it with `assistant.planEdit`, and one Save runs what is left. The
// fake AI client, one synthetic portal and invented words only.
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement, SDK_API_VERSION } from '@silas/sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { DESKTOP_PLAN_CHAT } from '../src/assistant/actions.ts'
import { PLAN_EDIT_ACTION, PLAN_EMPTY, PLAN_HEAD, PLAN_LINE } from '../src/assistant/prompt.ts'
import { DONE_LINE, type Plan } from '../src/confirm/plan.ts'
import { CONFIRM_TTL_MS } from '../src/confirm/store.ts'
import { toolName } from '../src/plugins/tools.ts'
import { testApp, type TestApp } from './helpers.ts'

/** What the synthetic portal was asked to do. */
let set: unknown[] = []

const zorb = definePlugin({
  manifest: defineManifest({
    id: 'zorb',
    name: 'Example Portal',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(
      defineAction({
        name: 'zorb.set',
        label: 'Set the glow',
        description: 'Sets how bright the zorbulon is.',
        input: z.object({ level: z.int().min(0).max(9) }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      (input) => {
        set.push(input)
        return { ok: true }
      },
    ),
  ],
})

let ids = 0
const use = (action: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(action),
  input,
  caller: { type: 'direct' },
})
const glow = (level: number) => use('zorb.set', { level })
const script =
  (...replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Listed.' }

interface PlanAnswer {
  text: string
  plan: Plan | null
}

async function prompt(t: TestApp) {
  const token = (await t.tokens.create('bar', ['commands'])).token
  const post = (path: string, body: unknown) => t.call('POST', path, { token, body })
  return {
    plan: async (text: string) => {
      const res = await post('/v1/commands/plan', { text })
      expect(res.status).toBe(200)
      return (await res.json()) as PlanAnswer
    },
    run: (id: number, keep: number[]) => post(`/v1/commands/plan/${String(id)}/run`, { keep }),
    cancel: (id: number) => post(`/v1/commands/plan/${String(id)}/cancel`, {}),
  }
}

/** Everything Claude was sent in a request, as one text. */
const sent = (req: Anthropic.MessageCreateParamsNonStreaming | undefined): string =>
  JSON.stringify(req?.messages ?? [])
/** The tool results of the request after a round of calls. */
const results = (t: TestApp, request: number): Anthropic.ToolResultBlockParam[] =>
  t.fakeAi.requests[request]?.messages.at(-1)?.content as Anthropic.ToolResultBlockParam[]
const offered = (req: Anthropic.MessageCreateParamsNonStreaming | undefined): string[] =>
  (req?.tools ?? []).map((tool) => ('name' in tool ? tool.name : ''))

beforeEach(() => {
  set = []
})

describe('a chat keeps one plan open (#999)', () => {
  it('adds a later turn’s held call to the same plan, and writes nothing before Save', async () => {
    const t = await testApp({
      plugins: [zorb],
      respond: script(
        { content: [glow(1), glow(2)] },
        { text: 'Two are on the list.' },
        // Asked again for one that waits, and for a new one: the list grows by one.
        { content: [glow(2), glow(3)] },
        { text: 'Three are on the list.' },
      ),
    })
    const p = await prompt(t)
    const one = await p.plan('Glow at one, then two.')
    expect(one.plan?.items.map((i) => [i.n, i.input])).toEqual([
      [1, { level: 1 }],
      [2, { level: 2 }],
    ])
    // The first turn was told the list is empty; the second sees it as core holds it.
    expect(sent(t.fakeAi.requests[0])).toContain(PLAN_EMPTY)
    const two = await p.plan('And three too.')
    const asked = sent(t.fakeAi.requests[2])
    expect(asked).toContain(PLAN_LINE.slice(0, 40))
    expect(asked).toContain(PLAN_HEAD.slice(0, 40))
    expect(asked).toContain('1. Example Portal · Set the glow {\\"level\\":1}')
    expect(asked).toContain('2. Example Portal · Set the glow {\\"level\\":2}')
    expect(two.plan?.items.map((i) => [i.n, i.input])).toEqual([
      [1, { level: 1 }],
      [2, { level: 2 }],
      [3, { level: 3 }],
    ])
    // One plan: the list changed, so it is a new question, and the old one can't be pressed.
    expect(two.plan?.id).not.toBe(one.plan?.id)
    const stale = await p.run(one.plan?.id ?? 0, [1, 2])
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ error: 'changed' })
    expect(set).toEqual([])
    expect(await t.plans.open(DESKTOP_PLAN_CHAT)).toMatchObject({ id: two.plan?.id })
  })

  it('takes an item out when Silas drops it, and Save writes the rest only', async () => {
    const t = await testApp({
      plugins: [zorb],
      respond: script(
        { content: [glow(1), glow(2), glow(3)] },
        { text: 'Three are on the list.' },
        { content: [use(PLAN_EDIT_ACTION, { drop: [2] })] },
        { text: 'The second one is off the list.' },
      ),
    })
    const p = await prompt(t)
    await p.plan('Glow at one, two and three.')
    const { plan } = await p.plan('Leave the second one out.')
    // Silas got the list that is left, and the tool itself was not held.
    const [dropped] = results(t, 3)
    expect(JSON.parse(dropped?.content as string)).toEqual({
      dropped: [2],
      list: [
        '1. Example Portal · Set the glow {"level":1}',
        '3. Example Portal · Set the glow {"level":3}',
      ],
    })
    // Items 1 and 3 are left, under their own numbers.
    expect(plan?.items.map((i) => i.n)).toEqual([1, 3])
    const id = plan?.id ?? 0
    // The item taken out can't be saved.
    expect((await p.run(id, [1, 2, 3])).status).toBe(400)
    const saved = await p.run(id, [1, 3])
    expect(await saved.json()).toEqual({
      results: [
        { n: 1, ok: true, message: DONE_LINE },
        { n: 3, ok: true, message: DONE_LINE },
      ],
    })
    expect(set).toEqual([{ level: 1 }, { level: 3 }])
  })

  it('refuses a number the list does not have, and empties the list on clear', async () => {
    const t = await testApp({
      plugins: [zorb],
      respond: script(
        { content: [glow(1)] },
        { text: 'One is on the list.' },
        { content: [use(PLAN_EDIT_ACTION, { drop: [1, 5] })] },
        { content: [use(PLAN_EDIT_ACTION, { clear: true })] },
        { text: 'The list is empty.' },
      ),
    })
    const p = await prompt(t)
    const first = await p.plan('Glow at one.')
    const { plan } = await p.plan('Drop the fifth. No: drop them all.')
    const [refused] = results(t, 3)
    expect(refused?.is_error).toBe(true)
    expect(JSON.parse(refused?.content as string)).toEqual({
      error: 'failed',
      code: 'no_such_item',
      message: 'The list has no item 5 to take out. It has: 1.',
    })
    // The refused call changed nothing; the clear ended the plan, and nothing ran.
    expect(plan).toBeNull()
    expect((await p.run(first.plan?.id ?? 0, [1])).status).toBe(409)
    expect(set).toEqual([])
  })

  it('offers the tool only in a plan turn, and never through the plugin host', async () => {
    const t = await testApp({ plugins: [zorb], respond: () => ({ text: 'Noted.' }) })
    const p = await prompt(t)
    await p.plan('How bright is it?')
    const tool = toolName(PLAN_EDIT_ACTION)
    expect(offered(t.fakeAi.requests[0])).toContain(tool)
    expect(JSON.stringify(t.fakeAi.requests[0]?.system)).toContain(tool)
    // The hub's chat is no plan turn: the tool is neither offered nor named.
    expect((await t.host.call('assistant.ask', { text: 'How bright is it?' })).ok).toBe(true)
    const hub = t.fakeAi.requests.at(-1)
    expect(offered(hub)).not.toContain(tool)
    expect(JSON.stringify(hub?.system)).not.toContain(tool)
    expect(JSON.stringify((await t.assistant.view()).tools)).not.toContain(tool)
    // Called as an action (HTTP, an automation), it is refused: only a turn answers it.
    const direct = await t.host.call(PLAN_EDIT_ACTION, { clear: true })
    expect(direct).toMatchObject({ ok: false, error: 'not_in_a_plan_turn' })
  })

  it('tells the next turn what a Save ran, and the plan is gone', async () => {
    const t = await testApp({
      plugins: [zorb],
      respond: script(
        { content: [glow(1), glow(2)] },
        { text: 'Two are on the list.' },
        { text: 'Both are settled.' },
      ),
    })
    const p = await prompt(t)
    const { plan } = await p.plan('Glow at one, then two.')
    expect((await p.run(plan?.id ?? 0, [1])).status).toBe(200)
    const after = await p.plan('Anything left?')
    expect(after.plan).toBeNull()
    const asked = sent(t.fakeAi.requests.at(-1))
    expect(asked).toContain('the owner pressed Save on your plan: Set the glow: saved')
    expect(asked).toContain('Set the glow: left out by the owner, not saved')
    expect(asked).toContain(PLAN_EMPTY)
    expect(set).toEqual([{ level: 1 }])
  })

  it('renews the plan with each turn, and lets one left alone run out', async () => {
    const clock = { ms: Date.UTC(2030, 0, 1, 9, 40) }
    const t = await testApp({
      plugins: [zorb],
      now: () => new Date(clock.ms),
      respond: script({ content: [glow(4)] }, { text: 'Listed.' }, { text: 'Still there.' }),
    })
    const p = await prompt(t)
    const { plan } = await p.plan('Glow at four.')
    // A turn within its time renews it, though it changed nothing.
    clock.ms += CONFIRM_TTL_MS - 60_000
    const again = await p.plan('Is it still on the list?')
    expect(again.plan?.id).toBe(plan?.id)
    expect(again.plan?.expires).toBe(new Date(clock.ms + CONFIRM_TTL_MS).toISOString())
    // Past its first 30 minutes it still stands; left alone for 30 more it is gone.
    clock.ms += CONFIRM_TTL_MS - 60_000
    expect(await t.plans.open(DESKTOP_PLAN_CHAT)).not.toBeNull()
    clock.ms += 2 * 60_000
    expect(await t.plans.open(DESKTOP_PLAN_CHAT)).toBeNull()
    expect((await p.run(plan?.id ?? 0, [1])).status).toBe(409)
    expect(set).toEqual([])
  })

  it('reads the desktop chat and its plan, and none of the hub’s or Telegram’s turns (#1001)', async () => {
    const t = await testApp({
      plugins: [zorb],
      respond: script(
        { text: 'A quiet morning, then.' },
        { content: [glow(5)] },
        { text: 'Glow at five is on the list.' },
        { text: 'Hub words back.' },
        { text: 'Phone words back.' },
      ),
    })
    const p = await prompt(t)
    const token = (await t.tokens.create('bar', ['commands'])).token
    const chat = async () => {
      const res = await t.call('GET', '/v1/commands/chat', { token })
      expect(res.status).toBe(200)
      return (await res.json()) as {
        turns: { who: string; at: string; text: string }[]
        plan: Plan | null
      }
    }
    expect(await chat()).toEqual({ turns: [], plan: null })
    await p.plan('The zorbulon hummed all morning.')
    const { plan } = await p.plan('Glow at five.')
    // Other doors' chats, which this scope must never read.
    await t.host.call('assistant.ask', { text: 'Hub words in.' })
    await t.assistant.ask('telegram', '4242', 'Phone words in.', AbortSignal.timeout(10_000))
    const open = await chat()
    expect(open.turns.map((e) => [e.who, e.text])).toEqual([
      ['owner', 'The zorbulon hummed all morning.'],
      ['silas', 'A quiet morning, then.'],
      ['owner', 'Glow at five.'],
      ['silas', 'Glow at five is on the list.'],
    ])
    expect(open.plan).toMatchObject({ id: plan?.id, items: [{ n: 1, input: { level: 5 } }] })
    expect(JSON.stringify(open)).not.toMatch(/Hub words|Phone words/)
    // A Save shows in the thread as core's note, and the plan is gone from it.
    expect((await p.run(plan?.id ?? 0, [1])).status).toBe(200)
    const saved = await chat()
    expect(saved.plan).toBeNull()
    expect(saved.turns.at(-1)).toMatchObject({ who: 'core', text: 'Saved: Set the glow: saved' })

    // "New chat" forgets the thread and cancels the plan that waits; the other doors keep theirs.
    const again = await t.plans.add(DESKTOP_PLAN_CHAT, [
      { tool: 'zorb_set', action: 'zorb.set', label: 'Set the glow', input: { level: 6 } },
    ])
    const reset = await t.call('POST', '/v1/commands/chat/reset', { token, body: {} })
    expect(await reset.json()).toEqual({ cleared: true, cancelled: true })
    expect(await chat()).toEqual({ turns: [], plan: null })
    expect((await p.run(again.plan?.id ?? 0, [1])).status).toBe(409)
    expect(set).toEqual([{ level: 5 }])
    expect(await t.assistant.thread('hub', 'hub')).toHaveLength(2)
    expect(await t.assistant.thread('telegram', '4242')).toHaveLength(2)
    // The scope reads nothing else: the hub's own chat routes refuse it.
    expect((await t.call('GET', '/v1/assistant', { token })).status).toBe(403)
  })

  it('keeps each chat its own plan, and the prompt’s routes press only the desktop’s', async () => {
    const t = await testApp({ plugins: [zorb] })
    const held = (level: number) => [
      { tool: 'zorb_set', action: 'zorb.set', label: 'Set the glow', input: { level } },
    ]
    const phone = { channel: 'telegram', chat: '4242' }
    const { plan: theirs } = await t.plans.add(phone, held(7))
    const { plan: mine } = await t.plans.add(DESKTOP_PLAN_CHAT, held(8))
    expect(theirs?.id).not.toBe(mine?.id)
    expect((await t.plans.open(phone))?.items).toMatchObject([{ n: 1, input: { level: 7 } }])
    const p = await prompt(t)
    // Another chat's plan is unknown to the `commands` scope: nothing runs, and it still waits.
    for (const res of [await p.run(theirs?.id ?? 0, [1]), await p.cancel(theirs?.id ?? 0)]) {
      expect(res.status).toBe(404)
    }
    expect(set).toEqual([])
    expect(await t.plans.open(phone)).not.toBeNull()
    expect((await p.run(mine?.id ?? 0, [1])).status).toBe(200)
    expect(set).toEqual([{ level: 8 }])
  })
})
