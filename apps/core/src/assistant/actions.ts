// The assistant's own actions (ADR-0011), served beside the plugins' through the plugin host, so
// they are checked, timed and logged like any action. Their scope is plugin:assistant, which only
// admin tokens hold. assistant.rules is v0.1's bot_rules tool: the owner teaches the assistant
// standing rules in a chat ("from now on ..."). assistant.ask and assistant.reset are the hub's
// "Try it" box; they are not tools, so the assistant can't call itself.
import { ActionError, AI_MODELS, defineAction, implement, type ActionImpl } from '@silas/sdk'
import { z } from 'zod'
import type { ActionSource } from '../plugins/host.ts'
import type { Assistant } from './assistant.ts'
import { TURN_STOPS } from './loop.ts'
import { RULES_ACTION } from './prompt.ts'
import { ROUTE_REASONS } from './route.ts'
import { SELECT_REASONS } from './select.ts'
import { RULE_SOURCES } from './settings.ts'
import type { AssistantStore } from './store.ts'

const RuleOut = z.object({
  id: z.string(),
  text: z.string(),
  on: z.boolean(),
  from: z.enum(RULE_SOURCES),
  added: z.string(),
})

export const rulesAction = defineAction({
  name: RULES_ACTION,
  label: 'Learn rules in a chat',
  description:
    "The owner's standing rules for you: list them, add one, or switch one on or off. Add only " +
    'when the owner explicitly asks you to behave differently from now on ("from now on ...", ' +
    '"always ...", "never ...", "stop ..."), written as one short instruction in their words. ' +
    'Never for "remember ...": that is a fact to keep, not a rule. For on and off, pass the ' +
    "rule's number or id from the list.",
  input: z.object({
    action: z.enum(['list', 'add', 'on', 'off']).describe('What to do with the rules'),
    text: z.string().optional().describe('The rule, for add'),
    id: z.string().optional().describe('The rule’s number or id, for on and off'),
  }),
  output: z.object({
    rules: z
      .array(z.object({ n: z.int(), id: z.string(), text: z.string(), on: z.boolean() }))
      .optional(),
    rule: RuleOut.optional(),
    note: z.string().optional(),
  }),
  mutates: true,
})

export const askAction = defineAction({
  name: 'assistant.ask',
  description:
    'Asks the assistant a question, as a Telegram message would, from the hub. It may call any ' +
    'of its tools, and it remembers the hub chat like a Telegram chat.',
  input: z.object({
    text: z.string().trim().min(1).max(4000),
    /** A model picked for this message; without one, routing picks (#139). */
    model: z.enum(AI_MODELS).optional(),
  }),
  output: z.object({
    text: z.string(),
    tools: z.array(z.string()),
    rounds: z.int(),
    usd: z.number(),
    stop: z.enum(TURN_STOPS),
    /** The model that answered and why; null when no AI ran (the daily limit). */
    model: z.enum(AI_MODELS).nullable(),
    reason: z.enum(ROUTE_REASONS).nullable(),
    /** The portals whose tools the message carried and why (#140); none when no AI ran. */
    portals: z.array(z.string()),
    allPortals: z.boolean(),
    portalReason: z.enum(SELECT_REASONS).nullable(),
  }),
  mutates: true,
  tool: false,
  // Up to 7 rounds with Claude, each with tools that may take a while (v0.1's take up to 2 min).
  timeoutMs: 10 * 60_000,
})

export const resetAction = defineAction({
  name: 'assistant.reset',
  description: 'Forgets the hub chat’s conversation, as /reset does in Telegram.',
  input: z.object({}),
  output: z.object({ cleared: z.literal(true) }),
  mutates: true,
  tool: false,
})

/** The hub's "Try it" box is one chat on the hub channel. */
const HUB_CHAT = 'hub'

export class AssistantActions implements ActionSource {
  readonly #actions: Map<string, ActionImpl>

  /** `assistant` is a getter: the assistant needs the plugin host, which needs these actions. */
  constructor(deps: { store: AssistantStore; assistant: () => Assistant }) {
    const { store, assistant } = deps
    const rules = implement(rulesAction, async ({ action, text, id }) => {
      if (action === 'list') {
        return {
          rules: store.get().rules.map((r, i) => ({ n: i + 1, id: r.id, text: r.text, on: r.on })),
        }
      }
      if (action === 'add') return await store.addRule(text ?? '', 'chat')
      if (id === undefined || id.trim() === '') {
        throw new ActionError('missing_id', 'Say which rule: its number or id from the list.')
      }
      return { rule: await store.setRule(id.trim(), action === 'on') }
    })
    const ask = implement(askAction, ({ text, model }, ctx) =>
      assistant().ask('hub', HUB_CHAT, text, ctx.signal, model === undefined ? {} : { model }),
    )
    const reset = implement(resetAction, async () => {
      await assistant().reset('hub', HUB_CHAT)
      return { cleared: true as const }
    })
    this.#actions = new Map<string, ActionImpl>(
      [rules, ask, reset].map((a) => [a.contract.name, a as ActionImpl]),
    )
  }

  get actions(): readonly ActionImpl[] {
    return [...this.#actions.values()]
  }

  action(name: string): ActionImpl | undefined {
    return this.#actions.get(name)
  }
}
