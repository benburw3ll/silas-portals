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
import { ProposalError, type ProposalService } from '../proposals/service.ts'
import { PROPOSE_ACTION, RULES_ACTION } from './prompt.ts'
import { ROUTE_REASONS } from './route.ts'
import { SELECT_REASONS } from './select.ts'
import { RULE_SOURCES } from './settings.ts'
import type { AssistantStore } from './store.ts'
import { askRuleChange, TurnConfirm } from './rule-change.ts'
import type { ConfirmService } from '../confirm/service.ts'
import type { Logger } from '../log.ts'
import { NudgeStats, type NudgeStatsReader } from '../nudges/stats.ts'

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
    "The owner's standing rules for you: list them, add one, switch one on or off, or change " +
    'or remove one. Add only ' +
    'when the owner explicitly asks you to behave differently from now on ("from now on ...", ' +
    '"always ...", "never ...", "stop ..."), written as one short instruction in their words. ' +
    'Never for "remember ...": that is a fact to keep, not a rule. For on, off, edit and ' +
    "remove, pass the rule's number or id from the list. Edit and remove change nothing yet: " +
    'they show the owner a preview with Confirm and Cancel, and the change applies only on ' +
    'Confirm. Tell the owner to press Confirm.',
  input: z.object({
    action: z
      .enum(['list', 'add', 'on', 'off', 'edit', 'remove'])
      .describe('What to do with the rules'),
    text: z.string().optional().describe('The rule, for add; its new wording, for edit'),
    id: z.string().optional().describe('The rule’s number or id, for on, off, edit and remove'),
  }),
  output: z.object({
    rules: z
      .array(z.object({ n: z.int(), id: z.string(), text: z.string(), on: z.boolean() }))
      .optional(),
    rule: RuleOut.optional(),
    note: z.string().optional(),
    /** Edit and remove (#290): nothing changed yet; the owner confirms. */
    pending: z.literal(true).optional(),
    preview: z.string().optional(),
    confirm: TurnConfirm.optional(),
  }),
  mutates: true,
})

/**
 * Silas's proposals tool (#148): a change it thinks of itself waits in the owner's inbox. There
 * is no tool to approve, reject or apply one: only the owner's press or an admin call does.
 */
export const proposeAction = defineAction({
  name: PROPOSE_ACTION,
  label: 'Suggest a change',
  description:
    "Suggests a rule or an automation you thought of yourself, for the owner's inbox. It " +
    'changes nothing until the owner approves it in the inbox. Never use it for what the ' +
    'owner asks for: a "from now on …" goes to assistant_rules. A rule’s payload is ' +
    '{ "text": "…" }; an automation’s is { "title": "…", "spec": { trigger, conditions?, ' +
    'actions, params? }, "params"?: { … } }, as an automation is made. Pass "replaces" with a ' +
    "pending proposal's id only when the owner asked you to change that one. At most 3 new ones " +
    'a day.',
  input: z.object({
    kind: z.enum(['automation', 'rule']).describe('What it changes'),
    portal: z.string().optional().describe('The portal it is about, if one'),
    title: z.string().describe('One short line the owner sees first'),
    why: z.string().describe('One line: why you suggest it'),
    // A JSON string: strict tools can't take an open object, and a spec is one.
    payload: z.string().max(8000).describe('The change itself, by kind, as JSON'),
    replaces: z.int().optional().describe('The pending proposal this one revises'),
  }),
  output: z.object({ id: z.int(), state: z.string(), expires: z.string() }),
  mutates: true,
})

/**
 * Silas's read of the nudges (#146): how each tracked nudge went over the last days, counts and
 * medians only, never a row or a nudge's text. Bounded to 1 to 400 days, what tracking keeps.
 */
export const nudgeStatsAction = defineAction({
  name: 'assistant.nudgeStats',
  label: 'See how the nudges went',
  description:
    "How the owner's nudges went over the last `days` days (30 by default), per nudge: counts " +
    'by outcome (acted, snoozed, dismissed, ignored, dodged) and of days held back, the median ' +
    'seconds to act, how long rooms were locked, and the outcomes by weekday and by hour. Pass ' +
    '`nudge` for one nudge by name, such as "weight.weighIn". Counts only.',
  input: z.object({
    nudge: z.string().max(100).optional().describe('One nudge by name'),
    days: z.int().min(1).max(400).optional().describe('How many days back, today included'),
  }),
  output: NudgeStats,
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
    /** Questions the turn left for the owner (#290), shown with Confirm and Cancel. */
    confirms: z.array(TurnConfirm).optional(),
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

/** The tool's payload: JSON text, so a bad one reads as an invalid proposal. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ProposalError('invalid_proposal', ['payload: not valid JSON'])
  }
}

/** The hub's "Try it" box is one chat on the hub channel. */
const HUB_CHAT = 'hub'

export class AssistantActions implements ActionSource {
  readonly #actions: Map<string, ActionImpl>

  /** `assistant` is a getter: the assistant needs the plugin host, which needs these actions. */
  constructor(deps: {
    store: AssistantStore
    assistant: () => Assistant
    /** The inbox (#148): Silas proposes into it, and nothing here approves. */
    proposals: Pick<ProposalService, 'propose'>
    /** Core's questions (#290): edit and remove wait in one for the owner's Confirm. */
    ruleChanges?: { confirms: ConfirmService; log: Logger }
    /** The tracked nudges' stats (#146): with it, Silas has its read tool. */
    nudgeStats?: Pick<NudgeStatsReader, 'lastDays'>
  }) {
    const { store, assistant, proposals } = deps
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
      if (action === 'edit' || action === 'remove') {
        // Two steps: a preview and a question; nothing changes until the owner's Confirm.
        const rc = deps.ruleChanges
        if (rc === undefined) {
          throw new ActionError('unavailable', 'Rules can be changed in the hub for now.')
        }
        const asked = await askRuleChange(rc.confirms, store, rc.log, action, id.trim(), text)
        return { pending: true as const, ...asked }
      }
      return { rule: await store.setRule(id.trim(), action === 'on') }
    })
    const propose = implement(proposeAction, async (input) => {
      try {
        const row = await proposals.propose(
          {
            kind: input.kind,
            title: input.title,
            why: input.why,
            payload: parseJson(input.payload),
            ...(input.portal === undefined ? {} : { portal: input.portal }),
            ...(input.replaces === undefined ? {} : { replaces: input.replaces }),
            from: 'silas',
          },
          'silas',
        )
        return { id: row.id, state: row.state, expires: row.expires }
      } catch (err) {
        // The code and the problems go back to Silas, so it can tell the owner.
        if (err instanceof ProposalError) throw new ActionError(err.code, err.message, 409)
        throw err
      }
    })
    const ask = implement(askAction, ({ text, model }, ctx) =>
      assistant().ask('hub', HUB_CHAT, text, ctx.signal, model === undefined ? {} : { model }),
    )
    const reset = implement(resetAction, async () => {
      await assistant().reset('hub', HUB_CHAT)
      return { cleared: true as const }
    })
    const reader = deps.nudgeStats
    const stats =
      reader === undefined
        ? []
        : [implement(nudgeStatsAction, ({ nudge, days }) => reader.lastDays(days ?? 30, nudge))]
    this.#actions = new Map<string, ActionImpl>(
      [rules, propose, ask, reset, ...stats].map((a) => [a.contract.name, a as ActionImpl]),
    )
  }

  get actions(): readonly ActionImpl[] {
    return [...this.#actions.values()]
  }

  action(name: string): ActionImpl | undefined {
    return this.#actions.get(name)
  }
}
