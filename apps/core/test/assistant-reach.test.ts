// #1184: nothing is out of reach. A message whose only portal match is a product's name (a portal
// that reads an outside service) is a hint, not a name; the chat's portals of the last ten minutes
// join what a message names; and every portal a turn doesn't load is sent deferred behind the
// search tool, so Silas finds it and never asks for a resend. Invented portals and words only.
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement, SDK_API_VERSION } from '@silas/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { toolSearchBlocks, type FakeReply, type FakeResponder } from '../src/ai/fake-client.ts'
import { NO_RESEND } from '../src/assistant/prompt.ts'
import { testApp } from './helpers.ts'

let ticked: string[] = []

const manifest = (id: string, name: string) =>
  defineManifest({
    id,
    name,
    version: '0.1.0',
    description: `${name}, made up.`,
    apiVersion: SDK_API_VERSION,
  })

/** A store's portal: its orders are an outside service's text, and its terms are product names. */
const shop = definePlugin({
  manifest: manifest('shop', 'Example Shop'),
  actions: [
    implement(
      defineAction({
        name: 'shop.orders',
        description: 'The latest orders, read from the store.',
        input: z.object({}),
        output: z.object({ orders: z.array(z.string()) }),
        outside: true,
      }),
      () => ({ orders: ['Example Oats'] }),
    ),
  ],
  terms: () => ['Example Oats', 'oats'],
})

/** A food list to tick, with no keyword the message says. */
const meals = definePlugin({
  manifest: manifest('meals', 'Example Plate'),
  actions: [
    implement(
      defineAction({
        name: 'meals.status',
        description: 'What is left to eat today.',
        input: z.object({}),
        output: z.object({ left: z.array(z.string()) }),
      }),
      () => ({ left: ['Oats', 'Rice'] }),
    ),
    implement(
      defineAction({
        name: 'meals.check',
        label: 'Tick a food',
        description: 'Ticks one food off for today.',
        input: z.object({ item: z.string().min(1) }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      ({ item }) => {
        ticked.push(item)
        return { ok: true }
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
const script =
  (...replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Done.' }

const deferred = (tools: readonly Anthropic.ToolUnion[] | undefined, name: string) =>
  tools?.find((t) => 'name' in t && t.name === name)
const MESSAGE = 'I had the oats and the rice today'

beforeEach(() => {
  ticked = []
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-03-02T08:00:00Z') })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('nothing is out of reach (#1184)', () => {
  it("logs a message whose only portal match is a product's name, through the search", async () => {
    const t = await testApp({
      plugins: [shop, meals],
      respond: script(
        {
          content: [
            ...toolSearchBlocks('1', 'meals tick oats', ['meals_check']),
            use('meals_check', { item: 'Oats' }),
          ],
        },
        { text: 'Ticked:\n- Oats' },
      ),
    })
    const r = await t.assistant.ask('telegram', 'chat', MESSAGE, AbortSignal.timeout(10_000))
    expect(r).toMatchObject({ portalReason: 'hint', portals: ['shop'], allPortals: false })
    // The food list's tools went deferred, beside the search; it was found and it logged.
    const [first] = t.fakeAi.requests
    expect(deferred(first?.tools, 'meals_check')).toMatchObject({ defer_loading: true })
    expect(ticked).toEqual(['Oats'])
    expect(r.text).toBe('Ticked:\n- Oats')
  })

  it("keeps a portal loaded for ten minutes after its command's reply, whatever else is named", async () => {
    const t = await testApp({ plugins: [shop, meals] })
    await t.assistant.noteSent('telegram', 'chat', {
      kind: 'reply',
      portal: 'meals',
      about: '/meals',
      text: 'Left today: Oats, Rice.',
    })
    vi.setSystemTime(Date.now() + 2 * 60_000)
    const r = await t.assistant.ask('telegram', 'chat', MESSAGE, AbortSignal.timeout(10_000))
    expect(r.portals).toEqual(['shop', 'meals'])
    const [first] = t.fakeAi.requests
    expect(deferred(first?.tools, 'meals_check')).not.toHaveProperty('defer_loading')

    // Past ten minutes the reply is no guide: the product's name alone, the rest by search.
    vi.setSystemTime(Date.now() + 11 * 60_000)
    const later = await t.assistant.ask('telegram', 'other', MESSAGE, AbortSignal.timeout(10_000))
    expect(later.portals).toEqual(['shop'])
  })

  it('tells Silas never to ask for a resend with a portal’s name', async () => {
    const t = await testApp({ plugins: [shop, meals] })
    await t.assistant.ask('telegram', 'chat', MESSAGE, AbortSignal.timeout(10_000))
    const system = JSON.stringify(t.fakeAi.requests[0]?.system)
    // The rule as sent, past the owner's name.
    const rule = NO_RESEND.split('{owner}')[1] ?? ''
    expect(rule).toContain("to send a message again with a portal's name in it")
    expect(system).toContain(rule.slice(0, 60))
    expect(system).not.toMatch(/say it again naming that portal/)
  })
})
