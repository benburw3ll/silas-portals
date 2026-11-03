// The assistant's own actions (ADR-0011), served beside the plugins' through the plugin host, so
// they are checked, timed and logged like any action. Their scope is plugin:assistant, which only
// admin tokens hold. assistant.rules is v0.1's bot_rules tool: the owner teaches the assistant
// standing rules in a chat ("from now on ...").
import { ActionError, defineAction, implement, type ActionImpl } from '@widgetbutler/sdk'
import { z } from 'zod'
import type { ActionSource } from '../plugins/host.ts'
import { RULES_ACTION } from './prompt.ts'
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
    'when the owner explicitly asks you to remember something or to behave differently from now ' +
    'on ("from now on ...", "always ...", "stop ..."), written as one short instruction in their ' +
    "words. For on and off, pass the rule's number or id from the list.",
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

export class AssistantActions implements ActionSource {
  readonly #actions: Map<string, ActionImpl>

  constructor(deps: { store: AssistantStore }) {
    const { store } = deps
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
    this.#actions = new Map([[rules.contract.name, rules]])
  }

  get actions(): readonly ActionImpl[] {
    return [...this.#actions.values()]
  }

  action(name: string): ActionImpl | undefined {
    return this.#actions.get(name)
  }
}
