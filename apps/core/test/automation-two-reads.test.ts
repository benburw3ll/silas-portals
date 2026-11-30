// An automation in two reads (#1352): catalog with a portal answers the kinds, that portal's
// names and its lists (each choice with its id, cut at 50), a save whose spec has problems is
// refused at the call and joins no list, a held save tells Silas the card's lines and needs, and
// a saved one says where it lives. The fake AI client, a synthetic portal and invented words only.
import type Anthropic from '@anthropic-ai/sdk'
import {
  AUTOMATION_KINDS,
  defineAction,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply } from '../src/ai/fake-client.ts'
import { WHERE_SAVED } from '../src/assistant/automation-change.ts'
import {
  CATALOG_PORTAL_CHARS,
  LIST_UNREAD,
  MAX_LIST_CHOICES,
} from '../src/assistant/catalog-read.ts'
import { automationsAction } from '../src/assistant/actions.ts'
import { AUTOMATIONS_ACTION, MAKE_AUTOMATION } from '../src/assistant/prompt.ts'
import { toolName } from '../src/plugins/tools.ts'
import { testApp } from './helpers.ts'

const Choices = z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) })
const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Glow',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({ may: { 'zorbulon.glow': 'ask' } }),
  }),
  events: [
    defineEvent({
      topic: 'zorbulon.switched',
      label: "a synthetic room's glow goes on or off",
      description: 'Sent when a synthetic room goes from dark to lit or back. Carries its id.',
      payload: z.object({ roomId: EventId, on: z.boolean() }),
      retain: false,
    }),
  ],
  actions: [
    // Sixty rooms: a list longer than a read gives.
    implement(
      defineAction({
        name: 'zorbulon.rooms',
        label: 'List the rooms',
        description: 'The synthetic rooms, as choices for an automation’s room setting.',
        input: z.object({}),
        output: Choices,
        tool: false,
      }),
      () => ({
        choices: Array.from({ length: 60 }, (_, i) => ({
          id: `r${String(i + 1)}`,
          label: `Example Room ${String(i + 1)}`,
        })),
      }),
    ),
    // A list that can't be read now: left out with its name.
    implement(
      defineAction({
        name: 'zorbulon.lamps',
        label: 'List the lamps',
        description: 'The synthetic lamps, as choices for an automation’s lamp setting.',
        input: z.object({}),
        output: Choices,
        tool: false,
      }),
      () => {
        throw new Error('the synthetic bridge is away')
      },
    ),
    implement(
      defineAction({
        name: 'zorbulon.glow',
        label: 'Set the glow',
        description: 'Sets a synthetic room’s glow on or off.',
        input: z.object({ target: z.string(), power: z.enum(['on', 'off']) }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      () => ({ ok: true }),
    ),
  ],
})

const clock = new Date('2030-03-20T12:00:00.000Z')

/** Example Room 7's glow off after two hours on; `event` names the trigger. */
const offAfter = (event = 'zorbulon.switched') =>
  JSON.stringify({
    trigger: { event },
    conditions: [
      { payload: 'roomId', op: 'eq', value: { param: 'room' } },
      { payload: 'on', op: 'eq', value: true },
    ],
    actions: [
      { wait: { minutes: 120 } },
      { call: 'zorbulon.glow', input: { target: 'Example Room 7', power: 'off' } },
    ],
    params: { room: { type: 'choice', label: 'Room', from: 'zorbulon.rooms', default: 'r7' } },
  })

let ids = 0
const save = (spec: string): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(AUTOMATIONS_ACTION),
  input: { action: 'save', title: 'Example Room 7 off after 2 hours', spec },
  caller: { type: 'direct' },
})

describe('a spec about one thing (#1352, a real-model run)', () => {
  it('refuses a setting nothing reads, and says how a spec names one thing', async () => {
    const t = await testApp({ plugins: [zorbulon], now: () => clock, automations: true })
    // The room is declared but no condition compares it: it would fire for every room.
    const loose = JSON.parse(offAfter()) as { conditions: unknown[] }
    loose.conditions = [{ payload: 'on', op: 'eq', value: true }]
    const refused = await t.host.call(AUTOMATIONS_ACTION, {
      action: 'save',
      title: 'Any room off',
      spec: JSON.stringify(loose),
    })
    expect(refused).toMatchObject({ ok: false, error: 'refused' })
    expect((refused as { message?: string }).message).toContain('params.room: nothing uses it')
    // How Silas reads to write one: the event's id compared with the choice, in the wait too.
    expect(automationsAction.description).toContain(
      'compare that field with its choice param in conditions, and again in a wait’s until.payload',
    )
    // And the answer's shape: never an explanation of may or a setting.
    expect(MAKE_AUTOMATION).toContain('never explain may or any setting')
  })
})

describe('catalog with a portal (#1352)', () => {
  it('answers the kinds, the portal’s names and its lists in one read, inside its limit', async () => {
    const t = await testApp({ plugins: [zorbulon], now: () => clock, automations: true })
    const read = await t.host.call(AUTOMATIONS_ACTION, { action: 'catalog', portal: 'zorbulon' })
    expect(read.ok).toBe(true)
    const catalog = (read as { output: { catalog: Record<string, unknown> } }).output.catalog
    expect(JSON.stringify(catalog).length).toBeLessThanOrEqual(CATALOG_PORTAL_CHARS)
    expect(catalog).toMatchObject({
      kinds: AUTOMATION_KINDS,
      portal: 'zorbulon',
      events: [{ topic: 'zorbulon.switched', label: "a synthetic room's glow goes on or off" }],
      actions: expect.arrayContaining([
        expect.objectContaining({ name: 'zorbulon.glow', may: 'ask' }),
      ]) as unknown,
    })
    // Each list's ids and labels, cut at 50 with how many were left out; one that fails is
    // left out by its name.
    const lists = catalog.lists as Record<string, { choices: unknown[]; more?: number }>
    expect(Object.keys(lists)).toEqual(['zorbulon.rooms'])
    expect(lists['zorbulon.rooms']?.choices).toHaveLength(MAX_LIST_CHOICES)
    expect(lists['zorbulon.rooms']?.choices[6]).toEqual({ id: 'r7', label: 'Example Room 7' })
    expect(lists['zorbulon.rooms']?.more).toBe(10)
    expect(catalog.listsLeftOut).toEqual({ 'zorbulon.lamps': LIST_UNREAD })
  })
})

describe('a save asked for in a chat (#1352)', () => {
  it('is refused at the call when its spec has problems, and a clean one is held and told', async () => {
    const replies: FakeReply[] = [
      { content: [save(offAfter('zorbulon.leftHome'))] },
      { content: [save(offAfter())] },
      {
        text: 'Example Room 7 off after 2 hours: its glow goes off two hours after it comes on. Save makes it.',
      },
    ]
    const t = await testApp({
      plugins: [zorbulon],
      now: () => clock,
      automations: true,
      respond: () => replies.shift() ?? { text: 'Done.' },
    })
    const token = (await t.tokens.create('bar', ['commands'])).token
    const post = async (path: string, body: unknown) =>
      (await (await t.call('POST', `/v1/commands/${path}`, { token, body })).json()) as {
        plan: { id: number; items: { n: number; input: { spec: string } }[] } | null
        results: { n: number; ok: boolean; message: string }[]
      }
    const { plan } = await post('plan', { text: 'Turn Example Room 7 off when on for 2 hours.' })
    /** What Claude got back for the round's one call, as it parses. */
    const told = (request: number): Record<string, unknown> => {
      const last = t.fakeAi.requests[request]?.messages.at(-1)
      const content = (last?.content as { content?: unknown }[] | undefined)?.[0]?.content
      return JSON.parse(String(content)) as Record<string, unknown>
    }

    // The one with problems was refused at the call, with them, and joined no list.
    const first = told(1)
    expect(first).toMatchObject({ error: 'failed', code: 'refused' })
    expect(String(first.message)).toMatch(/^Can't be saved: .*trigger/)
    expect(first.held).toBeUndefined()
    expect(plan?.items).toHaveLength(1)
    expect(plan?.items[0]?.input.spec).toBe(offAfter())

    // The clean one is held, and Silas is told the card's lines and what it needs.
    const second = told(2)
    expect(second).toMatchObject({
      held: true,
      title: 'New automation: Example Room 7 off after 2 hours',
      needs: [{ action: 'zorbulon.glow', may: 'ask' }],
    })
    expect(second.lines).toContain('Only if: room id is Example Room 7 · on is yes')
    expect(JSON.stringify(second.needs)).toContain('Runs without asking')
    expect(await t.automations?.list()).toHaveLength(0)

    // The Save makes it, and its line ends with where it lives.
    const { results } = await post(`plan/${String(plan?.id)}/run`, { keep: [1] })
    expect(results[0]?.ok).toBe(true)
    // Where it lives: the page itself, or the one step there that switches it on.
    expect(WHERE_SAVED).toMatch(/hub's Automations page\.$/)
    expect(results[0]?.message).toMatch(/hub's Automations page\.$/)
    expect(await t.automations?.list()).toMatchObject([
      { title: 'Example Room 7 off after 2 hours', source: 'owner' },
    ])
  })
})
