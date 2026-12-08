// A light rule asked for in a chat (#1261, ADR-0068): Silas drafts a signal with a wait through
// assistant.automations, the engine's checks pass it, the plan's Save makes it, and a rule that
// calls only the lights portal's actions then shows on the bulb's row through automations.ownFor.
// Synthetic portals, lights, events and keys only; the fake AI client.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineAction,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply } from '../src/ai/fake-client.ts'
import { AUTOMATIONS_ACTION } from '../src/assistant/prompt.ts'
import { AutomationOwnActions, lightRuleLocks } from '../src/automations/own-actions.ts'
import { NUDGE_DEFAULTS } from '../src/nudges/settings.ts'
import { ownersDoorCaller, servedBy } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { toolName } from '../src/plugins/tools.ts'
import { silentLogger, testApp, testProfile } from './helpers.ts'

const write = (name: string, input: z.ZodObject) =>
  implement(
    defineAction({
      name,
      description: 'A synthetic light write.',
      input,
      output: z.object({ ok: z.boolean() }),
      mutates: true,
    }),
    () => ({ ok: true }),
  )

const Target = z.object({ kind: z.enum(['room', 'light']), id: z.string() })

/** The lights portal, by its id: a signal, its clear and a plain change. */
const lights: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'hue',
    name: 'Lights',
    version: '0.0.0',
    description: 'A synthetic lights portal.',
    apiVersion: SDK_API_VERSION,
    uses: [
      'automations.checkOwn',
      'automations.saveOwn',
      'automations.switchOwn',
      'automations.removeOwn',
      'automations.ownFor',
      'automations.eventsFor',
    ],
    master: defineMaster({}),
  }),
  actions: [
    write(
      'hue.signal',
      z.object({
        target: Target,
        colour: z.object({ hue: z.number(), sat: z.number() }),
        show: z.enum(['steady', 'pulse', 'flash']),
        key: EventId,
      }),
    ),
    write('hue.clearSignal', z.object({ key: EventId })),
    write('hue.apply', Target.extend({ on: z.boolean(), bri: z.number().optional() })),
  ],
})

/** Another portal, whose event a light rule may wait for. */
const timer: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbtimer',
    name: 'Zorbtimer',
    version: '0.0.0',
    description: 'A synthetic timer.',
    apiVersion: SDK_API_VERSION,
  }),
  events: [
    defineEvent({
      topic: 'zorbtimer.ended',
      label: 'the synthetic timer ends',
      description: 'Sent when the synthetic timer ends.',
      payload: z.object({ minutes: z.number() }),
    }),
  ],
})

/** "Blue on the lamp when the timer ends, until the next one ends." */
const signalSpec = {
  trigger: { event: 'zorbtimer.ended' },
  conditions: [],
  actions: [
    {
      call: 'hue.signal',
      input: {
        target: { kind: 'light', id: '7' },
        colour: { hue: 43690, sat: 254 },
        show: 'steady',
        key: 'example-signal',
      },
    },
    { wait: { minutes: 120, until: { event: 'zorbtimer.ended' }, onEvent: 'continue' } },
    { call: 'hue.clearSignal', input: { key: 'example-signal' } },
  ],
}

const clock = new Date('2026-03-20T12:00:00.000Z')
let ids = 0
const use = (input: unknown): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(AUTOMATIONS_ACTION),
  input,
  caller: { type: 'direct' },
})

/** The text of every tool result the fake was sent, in order. */
const resultsIn = (params: Anthropic.MessageCreateParams): string[] =>
  params.messages.flatMap((m) =>
    Array.isArray(m.content)
      ? m.content.flatMap((b) =>
          b.type === 'tool_result' ? [JSON.stringify(b.content ?? '')] : [],
        )
      : [],
  )

describe('a light rule asked for in a chat (#1261)', () => {
  it('drafts a signal with a wait that passes the checks, saves it on Save, and lists it on the bulb', async () => {
    const replies: FakeReply[] = [
      { content: [use({ action: 'draft', spec: JSON.stringify(signalSpec) })] },
      {
        content: [
          use({
            action: 'save',
            title: 'Timer ends → blue until the next',
            spec: JSON.stringify(signalSpec),
          }),
        ],
      },
      { text: 'It is on the list.' },
    ]
    const seen: string[] = []
    const t = await testApp({
      plugins: [lights, timer],
      now: () => clock,
      automations: true,
      respond: (params) => {
        seen.push(...resultsIn(params))
        return replies.shift() ?? { text: 'Done.' }
      },
    })
    const token = (await t.tokens.create('bar', ['commands'])).token
    const post = async (path: string, body: unknown) =>
      (await (await t.call('POST', `/v1/commands/${path}`, { token, body })).json()) as {
        plan: { id: number; items: { n: number; action: string }[] }
        results: { n: number; ok: boolean; message: string }[]
      }
    const { plan } = await post('plan', {
      text: 'Turn the lamp blue when the timer ends, until the next one ends.',
    })
    // The draft ran in the turn: the engine's checks found nothing wrong, and nothing was saved.
    const draft = seen.find((s) => s.includes('problems'))
    expect(draft).toBeDefined()
    expect(draft).toContain('\\"problems\\":[]')
    expect(await t.automations?.get('core.chat1')).toBeUndefined()
    expect(plan.items).toMatchObject([{ n: 1, action: 'assistant.automations' }])

    // The plan's Save makes it: off, as the lights' writes still ask.
    const { results } = await post(`plan/${String(plan.id)}/run`, { keep: [1] })
    expect(results).toMatchObject([{ n: 1, ok: true }])
    expect(await t.automations?.get('core.chat1')).toMatchObject({
      source: 'owner',
      spec: { actions: signalSpec.actions },
    })

    // It calls only the lights portal's actions, so the bulb's row lists it: core's ownFor on the
    // same engine, as the lights portal's window reaches it.
    const own = new AutomationOwnActions({
      engine: () => t.automations,
      registry: new PluginRegistry([lights, timer]),
      mayFor: (name) => t.host.mayFor(name),
      locks: () => Promise.resolve(lightRuleLocks(NUDGE_DEFAULTS)),
      profile: () => testProfile(),
      log: silentLogger(),
    })
    const door = servedBy(
      t.host.context('automations', new AbortController().signal),
      ownersDoorCaller('hue'),
    )
    expect(await own.action('automations.ownFor')?.run({}, door)).toMatchObject({
      rules: [{ id: 'core.chat1', title: 'Timer ends → blue until the next', on: false }],
    })
  })
})
