// The assistant's own actions (ADR-0011), served beside the plugins' through the plugin host, so
// they are checked, timed and logged like any action. Their scope is plugin:assistant, which only
// admin tokens hold. assistant.rules is v0.1's bot_rules tool: the owner teaches the assistant
// standing rules in a chat ("from now on ..."), and assistant.memory keeps the facts "remember ..."
// asks for (#152). assistant.ask and assistant.reset are the hub's
// "Try it" box, and assistant.plan is the desktop prompt's turn (ADR-0049); they are not tools, so
// the assistant can't call itself.
import {
  ActionError,
  AI_MODELS,
  defineAction,
  implement,
  MAX_NAME_LENGTH,
  QUALIFIED_NAME,
  type ActionImpl,
  type May,
  type PluginDef,
} from '@silas/sdk'
import { z } from 'zod'
import type { NudgeView } from '../http/routes/nudges.ts'
import { LightId } from '../masters/masters.ts'
import { checkLightRule, LightRuleError, type LockState } from '../nudges/light-rule.ts'
import { HHMM } from '../nudges/lock-rules.ts'
import type { LockPauseDoor } from '../nudges/pause.ts'
import type { ActionSource } from '../plugins/host.ts'
import type { ProposalRow } from '../proposals/store.ts'
import { toolName } from '../plugins/tools.ts'
import type { Assistant } from './assistant.ts'
import { daysTool, type DaysReads } from './days.ts'
import { noticedTool, type NoticedReads } from './noticed.ts'
import { queryTools, type QueryTools } from './query.ts'
import { desktopActions, type DesktopTools } from './desktop.ts'
import { TURN_STOPS } from './loop.ts'
import { MAX_PLAN_ITEMS, PlanShape, type PlanChat } from '../confirm/plan.ts'
import { ProposalError, type ProposalService } from '../proposals/service.ts'
import {
  AUTOMATIONS_ACTION,
  LIGHT_RULE_ACTION,
  LIGHT_RULES_ACTION,
  PAUSE_LIGHTS_ACTION,
  MEMORY_ACTION,
  PLAN_EDIT_ACTION,
  PROPOSE_ACTION,
  RULES_ACTION,
} from './prompt.ts'
import { GENERAL, MEMORY_CLASSES, MemoryError, type MemoryFact } from '../memory/fact.ts'
import type { MemoryStore } from '../memory/store.ts'
import { askMemoryForget } from './memory-forget.ts'
import { AutomationError } from '../automations/checks.ts'
import {
  NotAllowed,
  NotFound,
  type AutomationEngine,
  type AutomationView,
} from '../automations/engine.ts'
import { ROUTE_REASONS } from './route.ts'
import { SELECT_REASONS } from './select.ts'
import { RULE_SOURCES } from './settings.ts'
import type { AssistantStore } from './store.ts'
import {
  askAutomationChange,
  ChangeInput,
  MAX_SPEC_CHARS,
  needStep,
  previewOf,
  readSpec,
  type AutomationChanges,
  type ChangeEngine,
} from './automation-change.ts'
import { catalogRead, type PortalLists } from './catalog-read.ts'
import type { Catalog } from '../catalog/service.ts'
import { askRuleChange, TurnConfirm } from './rule-change.ts'
import { askHeldInHub } from '../confirm/held.ts'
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
    `Never for "remember ...": a fact to keep goes to ${toolName(MEMORY_ACTION)}, unless it ` +
    'says how you should behave ("remember to keep it short"). For on, off, edit and ' +
    "remove, pass the rule's number or id from the list. Edit and remove change nothing yet: " +
    'the change applies only on the owner’s press, the list’s Save when it is held for a ' +
    'list, and otherwise Confirm on the preview they are shown. Tell the owner which to press.',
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
  // The list changes nothing (#989): a plan turn and an old message run it and hold the rest.
  reads: ({ action }) => action === 'list',
})

/**
 * Silas's proposals tool (#148): a change it thinks of itself waits in the owner's inbox. There
 * is no tool to approve, reject or apply one: only the owner's press or an admin call does.
 */
export const proposeAction = defineAction({
  name: PROPOSE_ACTION,
  label: 'Suggest a change',
  description:
    "Suggests a rule, an automation or a memory fact you thought of yourself, for the owner's " +
    'inbox. It changes nothing until the owner approves it in the inbox. Never use it for what ' +
    'the owner asks for: a "from now on …" goes to assistant_rules, a "remember …" to ' +
    `${toolName(MEMORY_ACTION)}. A rule’s payload is { "text": "…" }; a memory fact’s is ` +
    '{ "text": "…", "portal": "<portal id or general>", "sensitivity"?: "health" | "finance" | ' +
    '"media" }; an automation’s is { "title": "…", "spec": { trigger, conditions?, ' +
    'actions, params? }, "params"?: { … } }, as an automation is made. Pass "replaces" with a ' +
    "pending proposal's id only when the owner asked you to change that one. At most 3 new ones " +
    'a day.',
  input: z.object({
    kind: z.enum(['automation', 'rule', 'memory']).describe('What it changes'),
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

/** A fact as Silas reads it (#152): its words, where it is filed, its class and its age. */
const FactOut = z.object({
  id: z.string(),
  text: z.string(),
  portal: z.string(),
  class: z.enum(MEMORY_CLASSES),
  pinned: z.boolean(),
  stale: z.boolean(),
})

/** The most facts one list hands Silas: up to 1,000 lines would crowd the turn. */
export const MAX_MEMORY_LISTED = 40

/**
 * Silas's memory tool (#152, ADR-0076): reads the facts it may see, adds one the owner asks it to
 * remember (source `chat`, saved at once, as a rule is), and asks to forget one, which deletes
 * nothing until the owner's press. What Silas notices by itself is a proposal, never an add.
 */
export const memoryAction = defineAction({
  name: MEMORY_ACTION,
  label: 'Keep facts in memory',
  description:
    'Facts you keep about the owner across chats, each filed under a portal or general. list ' +
    'reads them (query: words they hold; portal: one portal only); hidden counts facts you may ' +
    'not see. add saves one only when the owner asks you to remember it in this message: one ' +
    'short line in their words, under the portal it is about (its id, the first word of its ' +
    'tools) or "general", with class health, finance or media when it is one. forget, with an ' +
    'id from list, only asks: the fact goes when the owner presses Confirm. Never for "from now ' +
    'on …", which is a rule, or for what you notice yourself, which you propose.',
  input: z.object({
    action: z.enum(['list', 'add', 'forget']).describe('What to do with memory'),
    text: z.string().max(1000).optional().describe('For add: the fact, one short line'),
    portal: z
      .string()
      .max(MAX_NAME_LENGTH)
      .optional()
      .describe('For add: the portal id it is filed under, or "general"; for list: one portal'),
    class: z
      .enum(MEMORY_CLASSES)
      .optional()
      .describe('For add: the fact’s class; the portal’s default when left out'),
    id: z.string().max(64).optional().describe('For forget: the fact’s id from list'),
    query: z.string().max(200).optional().describe('For list: words the facts hold'),
  }),
  output: z.object({
    facts: z.array(FactOut).optional(),
    /** How many more the list matched than it shows. */
    more: z.int().optional(),
    /** Facts whose class may not go to the AI (#112): counted, never shown. */
    hidden: z.int().optional(),
    fact: FactOut.optional(),
    /** Forget: nothing changed yet; the owner confirms. */
    pending: z.literal(true).optional(),
    preview: z.string().optional(),
    confirm: TurnConfirm.optional(),
  }),
  mutates: true,
  // A fact comes from the owner's words or the owner's Approve, never from an automation.
  automatable: false,
  // The list changes nothing, and forget only asks one of core's questions (#290's way).
  reads: ({ action }) => action !== 'add',
})

/** What the memory tool reads, adds and asks to forget (#152). */
export interface MemoryTools {
  store: Pick<MemoryStore, 'add' | 'get' | 'list' | 'search' | 'forget'>
  /** Core's questions: a forget waits in one for the owner's Confirm. */
  confirms: ConfirmService
  log: Logger
}

const factOut = (f: MemoryFact): z.output<typeof FactOut> => ({
  id: f.id,
  text: f.text,
  portal: f.portal,
  class: f.sensitivity,
  pinned: f.pinned,
  stale: f.stale,
})

function memoryTool(deps: MemoryTools): ActionImpl {
  const { store } = deps
  return implement(memoryAction, async (input) => {
    try {
      if (input.action === 'list') {
        const portal = input.portal === undefined ? {} : { portal: input.portal }
        const query = input.query?.trim() ?? ''
        // Only what may go to the AI (#112); the rest is counted.
        const read = (filter: { to?: 'ai' }) =>
          query === ''
            ? store.list({ ...portal, ...filter })
            : store.search(query, { ...portal, ...filter })
        const every = await read({})
        const seen = await read({ to: 'ai' })
        const facts = seen.slice(0, MAX_MEMORY_LISTED).map(factOut)
        const more = seen.length - facts.length
        const hidden = every.length - seen.length
        return { facts, ...(more > 0 ? { more } : {}), ...(hidden > 0 ? { hidden } : {}) }
      }
      if (input.action === 'add') {
        const fact = await store.add({
          text: input.text ?? '',
          portal: input.portal ?? GENERAL,
          source: 'chat',
          ...(input.class === undefined ? {} : { sensitivity: input.class }),
        })
        return { fact: factOut(fact) }
      }
      const id = input.id?.trim() ?? ''
      if (id === '') throw new ActionError('missing_id', 'Say which fact: its id from list.')
      return { pending: true as const, ...(await askMemoryForget(deps, id)) }
    } catch (err) {
      // The store's reason, never a fact's text, goes back for Silas to tell the owner.
      if (err instanceof MemoryError) {
        throw new ActionError(err.code, err.message, err.code === 'unknown_fact' ? 404 : 409)
      }
      throw err
    }
  })
}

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

/** One automation as Silas reads it (#292), in the hub's words. */
const AutomationLine = z.object({
  n: z.int(),
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  on: z.boolean(),
  available: z.boolean(),
  reason: z.string().nullable(),
  lastRun: z.object({ at: z.string(), outcome: z.string() }).nullable(),
  /** Its runs and skips, left out with why: they say when a check it asks held (ADR-0088). */
  leftOut: z.string().optional(),
})

/** What `draft` answers of an unsaved spec (#293): the engine's words, nothing saved. */
const DraftOut = z.object({
  summary: z.string().nullable(),
  dryRun: z.string().nullable(),
  needs: z.array(z.object({ action: z.string(), may: z.enum(['ask', 'never']), step: z.string() })),
  problems: z.array(z.string()),
})

/**
 * Silas's automations tool (#292, #293): reads them and switches one on or off through the
 * engine, with the hub's checks and reasons; reads what an automation may name (`catalog`) and
 * what the engine says of a spec (`draft`); and asks to make, change or remove one of the owner's
 * own (`save`, `remove`), which changes nothing before the owner's press. It never changes `may`,
 * never touches a portal's default and calls no AI.
 */
export const automationsAction = defineAction({
  name: AUTOMATIONS_ACTION,
  label: 'See, switch and make automations',
  description:
    'The automations core runs on its own, with no chat and no AI: list them, show one, or ' +
    'switch one on or off. "Turn off <an automation>" is this tool, never a rule. For show, on ' +
    'and off pass its number n from the list. Switching on one that cannot run is refused with ' +
    'the reason. When one calls an action set to ask or never, the answer names the step, which ' +
    'only the owner takes. To make one the owner asks for, two calls: catalog with portal for ' +
    'the portal the ask names (in one read: the kinds a spec is made of, its event topics, ' +
    'alerts and actions, and its lists, the choices a choice param may name, each with its id), ' +
    'then save with a short title and the spec as JSON ({ trigger, conditions, actions, params ' +
    '}). Catalog with no portal only when the ask names none. A room, light or other thing the ' +
    'owner names goes in as a choice param whose from is its list and whose default is its id ' +
    'from lists, never as a setting left empty. An event that carries which thing it is about ' +
    '(a room’s id) comes for every such thing: for one thing, compare that field with its ' +
    'choice param in conditions, and again in a wait’s until.payload. Every param a spec ' +
    'declares must be used. Save answers the lines the owner sees and what ' +
    'it needs, or refuses with the problems by field: fix them and save again. draft is only ' +
    'for "would this work?" with no ask to save. Pass replaces with the number of one of the ' +
    'owner’s own to change it, and remove with n to delete one. Save and remove change nothing ' +
    'by themselves: the owner presses Save or Confirm first. A portal’s default is never ' +
    'replaced or removed: switch it off.',
  input: z.object({
    action: z
      .enum(['list', 'show', 'on', 'off', 'catalog', 'draft', 'save', 'remove'])
      .describe('What to do'),
    n: z
      .int()
      .min(1)
      .optional()
      .describe("The automation's number n, for show, on, off and remove"),
    portal: z.string().max(40).optional().describe('For catalog: one portal’s id, or "core"'),
    title: z.string().max(80).optional().describe('For save: a short name the owner will see'),
    spec: z.string().max(MAX_SPEC_CHARS).optional().describe('For draft and save: the spec, JSON'),
    replaces: z.int().min(1).optional().describe('For save: the number of the one it replaces'),
  }),
  output: z.object({
    /** `catalog`: the kinds and the portals, or the kinds and one portal's names and lists. */
    catalog: z.unknown().optional(),
    draft: DraftOut.optional(),
    /** `save` and `remove` with no plan to hold them: nothing changed yet; the owner confirms. */
    pending: z.literal(true).optional(),
    preview: z.string().optional(),
    confirm: TurnConfirm.optional(),
    automations: z.array(AutomationLine).optional(),
    automation: AutomationLine.extend({
      values: z.record(z.string(), z.unknown()).optional(),
      skips: z.record(z.string(), z.int()).optional(),
      runs: z
        .array(z.object({ at: z.string(), trigger: z.string(), outcome: z.string() }))
        .optional(),
    }).optional(),
    /** Actions it calls that won't write until the owner sets them to auto. */
    needsOk: z
      .array(z.object({ action: z.string(), may: z.enum(['ask', 'never']), step: z.string() }))
      .optional(),
  }),
  mutates: true,
  // List, show, the catalog and a draft change nothing (#989, #293); the rest do.
  reads: ({ action }) => AUTOMATION_READS.has(action),
})

const AUTOMATION_READS: ReadonlySet<string> = new Set(['list', 'show', 'catalog', 'draft'])

/** What the automations tool reads, switches and asks to change (#292, #293). */
export interface AutomationTools {
  /** The engine; undefined while this core runs none. */
  engine: () => (Pick<AutomationEngine, 'runs'> & ChangeEngine) | undefined
  /** An action's `may` as an automation's call meets it. */
  mayFor: (action: string) => Promise<May>
  /** What an automation may name (#291); with it, Silas has `catalog`. */
  catalog?: () => Promise<Catalog>
  /** A running portal's lists for `catalog` with that portal (#1352); none without it. */
  lists?: (catalog: Catalog, portal: string) => Promise<PortalLists>
  /**
   * Why a check's answers may not reach the AI and this turn's door, or null when they may
   * (ADR-0088). When a rule ran says when its checks held, so a rule asking a kept one is read
   * with no runs.
   */
  keptCheck?: (check: string) => string | null
  /** Core's questions and what a change needs (#293); with them, Silas has `save` and `remove`. */
  changes?: { confirms: ConfirmService; deps: AutomationChanges }
}

function automationsTool(deps: AutomationTools): ActionImpl {
  const cannot = (what: string) =>
    new ActionError('unavailable', `Automations can't be ${what} from a chat in this core.`, 503)
  /** Why this rule's runs and skips stay with the owner: the first check it asks that is kept. */
  const keptOf = (v: AutomationView): string | null => {
    for (const c of v.spec?.conditions ?? []) {
      const why = 'check' in c ? (deps.keptCheck?.(c.check) ?? null) : null
      if (why !== null) return why
    }
    return null
  }
  const line = (v: AutomationView, kept = keptOf(v)): z.output<typeof AutomationLine> => {
    return {
      n: v.n,
      id: v.id,
      title: v.title,
      summary: v.summary,
      on: v.on,
      available: v.available,
      reason: v.reason,
      lastRun: kept === null ? v.lastRun : null,
      ...(kept === null ? {} : { leftOut: `its runs and skips: ${kept}` }),
    }
  }
  return implement(automationsAction, async (input) => {
    const { action, n } = input
    const engine = deps.engine()
    if (engine === undefined) {
      throw new ActionError('unavailable', 'Automations are not running in this core.', 503)
    }
    if (action === 'catalog') {
      if (deps.catalog === undefined) throw cannot('read')
      const catalog = await deps.catalog()
      const { portal } = input
      // One portal's read carries its lists too (#1352), so a spec names a room by its id.
      const lists =
        portal === undefined || deps.lists === undefined
          ? undefined
          : await deps.lists(catalog, portal)
      return { catalog: catalogRead(catalog, portal, lists) }
    }
    if (action === 'draft' || action === 'save' || action === 'remove') {
      const changes = deps.changes
      if (changes === undefined) throw cannot('made or removed')
      if (action === 'draft') {
        if (input.spec === undefined) throw new ActionError('missing_spec', 'Pass the spec.')
        return { draft: await previewOf(changes.deps, readSpec(input.spec)) }
      }
      const asked = ChangeInput.safeParse(input)
      if (!asked.success) {
        throw new ActionError(
          'bad_request',
          action === 'save'
            ? 'save needs a title and the spec as JSON.'
            : 'remove needs the number n from the list.',
        )
      }
      // Reached only with no plan to hold it: a question of its own, and nothing saved.
      const question = await askAutomationChange(changes.confirms, changes.deps, asked.data)
      return { pending: true as const, ...question }
    }
    const all = await engine.list()
    if (action === 'list') {
      return { automations: all.filter((v) => !v.gone).map((v) => line(v)) }
    }
    const view = all.find((v) => v.n === n)
    if (view === undefined) {
      throw new ActionError('not_found', 'No automation has that number: list them first.', 404)
    }
    if (action === 'show') {
      const kept = keptOf(view)
      if (kept !== null) return { automation: { ...line(view, kept), values: view.values } }
      const runs = await engine.runs(view.id, 5)
      return {
        automation: {
          ...line(view, kept),
          values: view.values,
          skips: { ...view.skips },
          runs: runs.map((r) => ({ at: r.at, trigger: r.trigger, outcome: r.outcome })),
        },
      }
    }
    let after: AutomationView
    try {
      after = await engine.edit(view.id, { on: action === 'on' })
    } catch (err) {
      // The engine's reason, in the hub's words, goes back to Silas to tell the owner.
      if (err instanceof AutomationError || err instanceof NotAllowed || err instanceof NotFound) {
        throw new ActionError('refused', err.message, 409)
      }
      throw err
    }
    const needsOk: { action: string; may: 'ask' | 'never'; step: string }[] = []
    if (action === 'on') {
      for (const step of after.spec?.actions ?? []) {
        if (!('call' in step)) continue
        const may = await deps.mayFor(step.call)
        // An `ask` call runs under the owner's OK while it holds (ADR-0082): nothing to take.
        if (may === 'auto' || (may === 'ask' && after.ok === 'held')) continue
        needsOk.push({ action: step.call, may, step: needStep(step.call, may) })
      }
    }
    return { automation: line(after), ...(needsOk.length === 0 ? {} : { needsOk }) }
  })
}

/** At most this many goals and bulbs in `assistant.lightRules`. */
const MAX_GOALS = 20
const MAX_BULBS = 200

/**
 * What a light's lock rule can use (#671, ADR-0037 condition 17): the lock nudges of the running
 * portals and the lights portal's bulbs, each with the rule that holds it. Names, kinds, times and
 * which bulb has which rule, nothing else. No AI.
 */
export const lightRulesAction = defineAction({
  name: LIGHT_RULES_ACTION,
  label: 'See the light rules',
  description:
    "What a light's lock rule can use: the goals with a lock nudge (`nudge` is the name to pass, " +
    '`time` the goal time or null, `lights` the bulb ids it holds) and the bulbs (`id` to pass, ' +
    '`kind` "color" for one that can turn red, `rule` the nudge that holds it or null). `note` ' +
    "says when the lights can't be listed. A goal with a `key` is the owner's own, set on its " +
    'item in its portal and never by ' +
    `${toolName(LIGHT_RULE_ACTION)}. Read it before ${toolName(LIGHT_RULE_ACTION)}.`,
  input: z.object({}),
  output: z.object({
    goals: z
      .array(
        z.object({
          nudge: z.string(),
          portal: z.string(),
          goal: z.string(),
          time: z.string().nullable(),
          on: z.boolean(),
          lights: z.array(z.string()),
          // ADR-0094: an owner goal's key, null for a nudge's own rule.
          key: z.string().nullable(),
        }),
      )
      .max(MAX_GOALS),
    bulbs: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          room: z.string().nullable(),
          kind: z.string(),
          rule: z.string().nullable(),
        }),
      )
      .max(MAX_BULBS),
    note: z.string().nullable(),
  }),
  automatable: false,
})

/**
 * A light's lock rule the owner asked Silas for (#671, ADR-0037 condition 17): checked as the
 * apply step checks it, then filed as ONE `nudge` proposal with a title built here. It never
 * writes a master: only the owner's Approve does.
 */
export const lightRuleAction = defineAction({
  name: LIGHT_RULE_ACTION,
  label: "Propose a light's lock rule",
  description:
    'For a lock rule on one bulb that the owner asked for: the bulb turns red when the goal ' +
    `isn't done by \`time\` (HH:MM). Call ${toolName(LIGHT_RULES_ACTION)} first for the nudge ` +
    'names and the bulb ids. It files a proposal the owner approves with the button, and applies ' +
    'nothing itself; a refusal says why in one plain line.',
  input: z.object({
    nudge: z.string().regex(QUALIFIED_NAME).max(MAX_NAME_LENGTH).describe('The goal’s nudge'),
    time: z.string().regex(HHMM).describe('The goal time, HH:MM'),
    light: LightId.describe('The bulb’s id'),
  }),
  output: z.object({ id: z.int(), state: z.string(), expires: z.string(), line: z.string() }),
  mutates: true,
  automatable: false,
})

/**
 * The pause of every lock rule, on the owner's ask (ADR-0097). Unlike a rule, it needs no button:
 * a pause can only stop lights from turning red and let go of the ones held, and a resume only
 * puts back the rules the owner set. It makes no rule and changes no time or bulb. Never in a
 * turn Silas started (loop.ts `ownerAskedOnly`), and never an automation's.
 */
export const pauseLightsAction = defineAction({
  name: PAUSE_LIGHTS_ACTION,
  label: 'Pause or resume the red lights',
  description:
    'Pauses or resumes the Red Light game: every rule that turns a light red when a goal is not ' +
    'done by its time. With paused true no light turns red until it is resumed, and each light ' +
    'that is red now goes back to how it was. With paused false the rules apply again, each from ' +
    'its next deadline. Call it when the owner asks to pause, stop, unpause or resume the red ' +
    'lights or the red light game, for a holiday or a trip. It answers whether they are paused ' +
    'now, since when, and how many red lights went back; asked for what they already are, it ' +
    'changes nothing and says so.',
  input: z.object({
    paused: z.boolean().describe('true to pause the red lights, false to resume them'),
  }),
  output: z.object({
    paused: z.boolean(),
    /** When the pause began, or null while the rules apply. */
    since: z.iso.datetime().nullable(),
    /** How many red lights' runs ended and went back with this pause. */
    released: z.int().min(0),
    /** False when they already were as asked: nothing changed. */
    changed: z.boolean(),
  }),
  mutates: true,
  automatable: false,
})

/** One line of 1 to `max` characters, cut with an ellipsis, as Red Light's draft cuts them. */
const short = (s: string, max: number): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`
}

/** A light as the lights portal lists it, with its name and room. */
export interface ListedLight {
  id: string
  kind: string
  label: string
  room: string | null
}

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
    /**
     * Questions the turn left for the owner, shown with Confirm and Cancel: a rule's change
     * (#290), or what the turn held because of text the owner didn't type (#306).
     */
    confirms: z.array(TurnConfirm).optional(),
  }),
  mutates: true,
  tool: false,
  // Up to 7 rounds with Claude, each with tools that may take a while (v0.1's take up to 2 min).
  timeoutMs: 10 * 60_000,
})

/** The most a line typed into the desktop prompt may hold: a whole day in one message. */
export const MAX_PLAN_TEXT = 8000

/**
 * The desktop prompt's turn (ADR-0049, #975): Silas answers, and every change it asked for is
 * held, not run, and comes back in `held` for the owner's Save. Its own chat, apart from the hub's.
 */
export const planAction = defineAction({
  name: 'assistant.plan',
  description:
    'Asks the assistant from the desktop prompt. It reads with its tools, and every change it ' +
    'asks for is held and returned as a list: nothing is saved until the owner saves the plan.',
  input: z.object({ text: z.string().trim().min(1).max(MAX_PLAN_TEXT) }),
  output: askAction.output.extend({
    /** The calls kept back, in the order Silas asked; each input is exactly what would run. */
    held: z
      .array(
        z.object({
          tool: z.string(),
          action: z.string(),
          label: z.string(),
          input: z.unknown(),
          /** It may come from text the owner didn't type (#306, `HeldCall.outside`). */
          outside: z.literal(true).optional(),
        }),
      )
      .optional(),
    /** The portals with a write tool the turn could not carry (#975). */
    leftOut: z.array(z.string()).optional(),
    /** The chat's whole waiting plan after the turn (ADR-0050, #999); null when none waits. */
    plan: PlanShape.nullable().optional(),
  }),
  mutates: true,
  tool: false,
  timeoutMs: 10 * 60_000,
})

/**
 * Silas's change to the list that waits for the owner's Save (ADR-0050, #999): it takes items out
 * and nothing else. Offered only in a plan turn, and answered by that turn for its own chat
 * (loop.ts `inTurn`): through the plugin host it is always refused, so no HTTP call and no
 * automation reaches a list. It changes no portal, so it is not held itself.
 */
export const planEditAction = defineAction({
  name: PLAN_EDIT_ACTION,
  label: 'Change the waiting list',
  description:
    "Takes items off the list that waits for the owner's Save, by their numbers on that list, " +
    'when the owner says to leave them out ("drop the second one", "not the walk"); or empties ' +
    'it with clear. It cannot add an item or change one: to change an item, take it off and ' +
    'call its tool again. It never saves anything. The answer is the list that is left.',
  input: z.object({
    drop: z
      .array(z.int().min(1))
      .max(MAX_PLAN_ITEMS)
      .optional()
      .describe('The numbers of the items to take off the list'),
    clear: z.boolean().optional().describe('True to take every waiting item off the list'),
  }),
  output: z.object({ dropped: z.array(z.int()), list: z.array(z.string()) }),
  automatable: false,
})

export const resetAction = defineAction({
  name: 'assistant.reset',
  description: 'Forgets the hub chat’s conversation, as /reset does in Telegram.',
  input: z.object({}),
  output: z.object({ cleared: z.literal(true) }),
  mutates: true,
  tool: false,
})

/** What a memory fact Silas suggests may hold (#152): the store and the kind check the rest. */
const MEMORY_PROPOSAL_KEYS: ReadonlySet<string> = new Set(['text', 'portal', 'sensitivity'])

/** Whether a payload is an object with no key but these. */
const onlyKeys = (payload: unknown, keys: ReadonlySet<string>): boolean =>
  typeof payload === 'object' &&
  payload !== null &&
  !Array.isArray(payload) &&
  Object.keys(payload).every((k) => keys.has(k))

/** The tool's payload: JSON text, so a bad one reads as an invalid proposal. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ProposalError('invalid_proposal', ['payload: not valid JSON'])
  }
}

/**
 * What the light-rule tools read, never write (#671): no master store here, so no path from them
 * reaches a master but the owner's Approve of the proposal they file.
 */
export interface LightRuleReads {
  /** The portals running now. */
  plugins: () => readonly PluginDef[]
  /** The lights portal's lights now, or null when it can't list them. */
  lights: () => Promise<readonly ListedLight[] | null>
  /** The lock action and why it can't run now (#673): a read, never the write. */
  lock: LockState
  /** Every running portal's nudges with the owner's values (`nudgeViews`, as GET /v1/nudges). */
  nudges: () => Promise<readonly NudgeView[]>
  /** The inbox's pending proposals, for the cap on Silas's waiting light rules. */
  pending: () => Promise<readonly ProposalRow[]>
  /**
   * The pause of every lock rule (ADR-0097), the one thing here that writes: the home's switch,
   * never a master. Left out, the pause tool isn't offered.
   */
  pause?: LockPauseDoor
}

/** Light rules from Silas waiting at once (#671): one injected turn can't fill the inbox. */
export const MAX_PENDING_LIGHT_RULES = 3

function lightRuleActions(
  lr: LightRuleReads,
  proposals: Pick<ProposalService, 'propose'>,
): ActionImpl[] {
  const read = implement(lightRulesAction, async () => {
    const views = await lr.nudges()
    const names = new Map(lr.plugins().map((p) => [p.manifest.id, p.manifest.name]))
    const ruleOf = new Map<string, string>()
    for (const v of views) for (const l of v.lock.lights) ruleOf.set(l, v.name)
    // A nudge's own rules first, then the owner's goals (ADR-0094), which Silas only reads.
    const goals = [...views.filter((v) => v.key === null), ...views.filter((v) => v.key !== null)]
      .filter((v) => v.lockStep)
      .slice(0, MAX_GOALS)
      .map((v) => ({
        nudge: v.name,
        portal: names.get(v.portal) ?? v.portal,
        goal: v.title,
        time: v.next?.time ?? null,
        on: v.on,
        lights: v.lock.lights,
        key: v.key,
      }))
    const lights = await lr.lights()
    const bulbs = (lights ?? []).slice(0, MAX_BULBS).map((l) => ({
      id: l.id,
      name: l.label,
      room: l.room,
      kind: l.kind,
      rule: ruleOf.get(l.id) ?? null,
    }))
    const note = lights === null ? "The lights portal can't list its lights right now." : null
    return { goals, bulbs, note }
  })
  const write = implement(lightRuleAction, async ({ nudge, time, light }) => {
    let checked: Awaited<ReturnType<typeof checkLightRule<ListedLight>>>
    try {
      checked = await checkLightRule(lr, { nudge, time, light })
    } catch (err) {
      // The plain reasons and codes `nudges.setLight` answers.
      if (err instanceof LightRuleError) {
        if (err.what === 'lock') throw new ActionError('lock_not_allowed', err.message, 409)
        if (err.what === 'time') throw new ActionError('bad_time', err.message, 422)
        if (err.what === 'nudge') throw new ActionError('not_a_lock_nudge', err.message, 409)
        // An owner goal's nudge (ADR-0094): set on its item in its own portal, never by Silas.
        if (err.what === 'goal') throw new ActionError('bad_goal', err.message, 409)
        throw new ActionError('bad_light', err.message, 409)
      }
      throw err
    }
    // The store refuses this at write time; Silas hears it now, before anything is filed.
    if ((await lr.nudges()).some((v) => v.lock.lights.includes(light))) {
      throw new ActionError('refused', 'that light already has a rule', 409)
    }
    const waiting = (await lr.pending()).filter((p) => p.kind === 'nudge' && p.from === 'silas')
    if (waiting.length >= MAX_PENDING_LIGHT_RULES) {
      throw new ActionError(
        'too_many_pending',
        `${String(MAX_PENDING_LIGHT_RULES)} light rules already wait for the owner's button`,
        409,
      )
    }
    // Built here from the manifest's goal title and the bridge's light name, never Silas's words.
    const bulb = short(checked.light.label, 40) || 'the light'
    const line = `${short(checked.found.nudge.title, 40)} by ${time}, or ${bulb} turns red`
    try {
      const row = await proposals.propose(
        {
          kind: 'nudge',
          title: line,
          // Built by code (#673): approving a bulb's rule also moves the lock from Ask to Auto.
          why:
            'The owner asked Silas for this rule.' +
            (checked.lock.why === 'ask'
              ? ' Approving also lets the lights portal lock a light without asking.'
              : ''),
          payload: { nudge, time, light },
          portal: checked.found.plugin.manifest.id,
          from: 'silas',
        },
        'silas',
      )
      return { id: row.id, state: row.state, expires: row.expires, line }
    } catch (err) {
      if (err instanceof ProposalError) throw new ActionError(err.code, err.message, 409)
      throw err
    }
  })
  const { pause } = lr
  if (pause === undefined) return [read, write]
  const pauseLights = implement(pauseLightsAction, async ({ paused }) => {
    const before = await pause.get()
    if (before.paused === paused) return { ...before, released: 0, changed: false }
    return { ...(await pause.set(paused)), changed: true }
  })
  return [read, write, pauseLights]
}

/** The hub's "Try it" box is one chat on the hub channel. */
const HUB_CHAT = 'hub'
/** The desktop prompt is one chat on its own channel, so it shares no memory with the hub's. */
export const DESKTOP_CHAT = 'prompt'
/** The desktop prompt's chat as its plan is keyed (ADR-0050). */
export const DESKTOP_PLAN_CHAT: PlanChat = { channel: 'desktop', chat: DESKTOP_CHAT }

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
    /** What a light's lock rule reads (#671): with it, Silas has its two light-rule tools. */
    lightRules?: LightRuleReads
    /** The automations (#292): with them, Silas lists and switches them. */
    automations?: AutomationTools
    /** The console's tiles (#977): with them, Silas reads the desktop and sets its tiles. */
    desktop?: DesktopTools
    /** The daily summary (#1000): with it, Silas reads back every portal's days. */
    days?: DaysReads
    /** What Silas noticed (ADR-0095): with it, Silas reads it back. */
    noticed?: NoticedReads
    /** Silas's memory (#152): with it, Silas lists, adds and asks to forget facts. */
    memory?: MemoryTools
    /** The shared timeline (#107): with it, Silas reads it and works out trends and links. */
    timeline?: QueryTools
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
        const payload = parseJson(input.payload)
        // A fact Silas noticed is a chat's (#152): never a stats source, strength or finding.
        if (input.kind === 'memory' && !onlyKeys(payload, MEMORY_PROPOSAL_KEYS)) {
          throw new ProposalError('invalid_proposal', [
            'payload: a fact you suggest has only text, portal and sensitivity',
          ])
        }
        const row = await proposals.propose(
          {
            kind: input.kind,
            title: input.title,
            why: input.why,
            payload,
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
    const ask = implement(askAction, async ({ text, model }, ctx) => {
      const opts = model === undefined ? {} : { model }
      const result = await assistant().ask('hub', HUB_CHAT, text, ctx.signal, opts)
      const held = result.held ?? []
      if (held.length === 0) return result
      // The hub's chat holds a change only for outside text (#306: this turn read some, or the
      // chat's memory still holds some). It is asked here, with Confirm and Cancel under the
      // answer, through core's questions (the rule changes' service); one that can't be asked
      // says in the answer that it did not run.
      const rc = deps.ruleChanges
      const asked = await askHeldInHub(
        rc?.confirms,
        held,
        result.outside === true,
        rc?.log,
        result.turn,
      )
      return 'line' in asked
        ? { ...result, text: `${result.text}\n\n${asked.line}` }
        : { ...result, confirms: [...(result.confirms ?? []), asked.confirm] }
    })
    // The prompt's row reads which portals the turn is in while it waits (#1070).
    const plan = implement(planAction, ({ text }, ctx) => {
      const silas = assistant()
      return silas.planTurn.watch((onProgress) =>
        silas.ask('desktop', DESKTOP_CHAT, text, ctx.signal, { plan: true, onProgress }),
      )
    })
    // Only a plan turn answers it, for its own chat: any other call has no list to change.
    const planEdit = implement(planEditAction, () => {
      throw new ActionError('not_in_a_plan_turn', 'Only Silas, inside a turn that plans.', 409)
    })
    const reset = implement(resetAction, async () => {
      await assistant().reset('hub', HUB_CHAT)
      return { cleared: true as const }
    })
    const reader = deps.nudgeStats
    const stats =
      reader === undefined
        ? []
        : [implement(nudgeStatsAction, ({ nudge, days }) => reader.lastDays(days ?? 30, nudge))]
    const lr = deps.lightRules
    const light = lr === undefined ? [] : lightRuleActions(lr, proposals)
    const autos = deps.automations === undefined ? [] : [automationsTool(deps.automations)]
    const desktop = deps.desktop === undefined ? [] : desktopActions(deps.desktop)
    const days = deps.days === undefined ? [] : [daysTool(deps.days)]
    const noticed = deps.noticed === undefined ? [] : [noticedTool(deps.noticed)]
    const memory = deps.memory === undefined ? [] : [memoryTool(deps.memory)]
    const queries = deps.timeline === undefined ? [] : queryTools(deps.timeline)
    this.#actions = new Map<string, ActionImpl>(
      [
        rules,
        ...memory,
        propose,
        ask,
        plan,
        planEdit,
        reset,
        ...stats,
        ...light,
        ...autos,
        ...desktop,
        ...days,
        ...noticed,
        ...queries,
      ].map((a) => [a.contract.name, a]),
    )
  }

  get actions(): readonly ActionImpl[] {
    return [...this.#actions.values()]
  }

  action(name: string): ActionImpl | undefined {
    return this.#actions.get(name)
  }
}
