// The owner's light rules from the Lights body (ADR-0068 decisions 3 and 4): five core actions
// the lights portal names in `uses`, on the owner's click. `checkOwn` answers what a rule would be
// (problems, summary, on or off and why, next time, the dry run in words) and saves nothing;
// `saveOwn`, `switchOwn` and `removeOwn` write; `ownFor` lists the calling portal's light rules;
// `eventsFor` lists the events a rule's When may name (#1262): each running portal's events with
// what happened in words and their payload's field names, the catalog's own words, never a value.
//
// A light rule is a core automation, the owner's own (`core.<slug>`, never a portal's default),
// with at least one `call`, every call inside the bound: the calling portal's own running,
// automatable actions, never the lock, unlock or unlock-all action the nudge settings name, never
// a `nudge`. Its trigger and conditions may name any portal's event. The bound is checked on the
// parsed spec, aliases resolved, beside the engine's own checks (condition 3); `replaces`,
// `switchOwn` and `removeOwn` act only on a light rule as stored then (condition 4).
//
// The host refuses them to every caller but the `http` door with the lights portal's exact scope
// or the admin token, before the input is read, and audits each write and each refusal; a read
// that succeeds leaves no row (plugins/host.ts). They are no tool and no automation's. The calling
// portal is core's record of the door (`callerOf(ctx)`), never an input.
//
// A rule is on only when it can run and every call's `may` is `auto` (condition 5); nothing here
// writes a `may`. The check answers no payload value, `latest` reading or age, asks no portal's
// check (ADR-0088), and says nothing about now for a rule that reads another portal (its event,
// a check of its own) or an alert's answer, so it is no oracle on another portal's data
// (condition 6).
// Logs hold automation ids, counts and outcomes: never a title, a spec or an alert's text.
import {
  ActionError,
  AutomationSpec,
  defineAction,
  implement,
  MAX_NAME_LENGTH,
  ownerOf,
  QUALIFIED_NAME,
  type ActionImpl,
  type May,
  type OwnerProfile,
  type PluginContext,
} from '@silas/sdk'
import { z } from 'zod'
import { ADMIN } from '../auth/scopes.ts'
import type { Logger } from '../log.ts'
import { callerOf, type ActionSource } from '../plugins/host.ts'
import { toJsonSchema } from '../plugins/tools.ts'
import { NUDGE_DEFAULTS, type NudgeSettings } from '../nudges/settings.ts'
import { mayNameCoreAction, PORTAL_CORE_ACTIONS, type PluginRegistry } from '../plugins/registry.ts'
import {
  AutomationError,
  effectiveParams,
  keptParams,
  refusedAction,
  specProblems,
} from './checks.ts'
import {
  NotAllowed,
  NotFound,
  type AutomationEngine,
  type AutomationView,
  type DryRun,
} from './engine.ts'
import { availability, problemReason, summarize } from './summary.ts'
import { nextTime } from './when.ts'

export const CHECK_OWN = 'automations.checkOwn'
export const SAVE_OWN = 'automations.saveOwn'
export const SWITCH_OWN = 'automations.switchOwn'
export const REMOVE_OWN = 'automations.removeOwn'
export const OWN_FOR = 'automations.ownFor'
export const EVENTS_FOR = 'automations.eventsFor'

/** The most events eventsFor answers. */
export const MAX_RULE_EVENTS = 500

/** The most light rules a home holds: a new one past it is refused (condition 11). */
export const MAX_LIGHT_RULES = 200
/** A rule's title, shown as text (condition 11). */
export const MAX_LIGHT_TITLE_CHARS = 100

/**
 * The check's verdict for a rule that reads another portal: its event, a `latest` of one, a check
 * it asks (ADR-0088), or an alert's answer. Whether it would run now would tell that portal's data
 * (condition 6).
 */
export const READS_ELSEWHERE =
  "It reads another portal, so whether it would run now isn't shown here."

/**
 * The actions a light rule never calls (condition 3): the lock, unlock and unlock-all actions the
 * nudge settings name now, and the shipped ones, so pointing the settings elsewhere never lets a
 * rule reach the game's own.
 */
export const lightRuleLocks = (
  settings: Pick<NudgeSettings, 'lockAction' | 'unlockAction' | 'unlockAllAction'>,
): string[] => [
  ...new Set(
    [settings, NUDGE_DEFAULTS].flatMap((s) => [s.lockAction, s.unlockAction, s.unlockAllAction]),
  ),
]

type Spec = AutomationSpec

/** The engine as this path uses it; undefined while this core runs no automations. */
export type OwnEngine = Pick<
  AutomationEngine,
  'list' | 'get' | 'dryRun' | 'create' | 'edit' | 'remove' | 'targets'
>

const AutomationId = z
  .string()
  .regex(QUALIFIED_NAME)
  .max(MAX_NAME_LENGTH)
  .describe('A light rule’s id, such as core.lights1.')

const SpecInput = z
  .record(z.string(), z.unknown())
  .describe(
    'The rule as an automation spec: a trigger (any portal’s event or a time), conditions, and actions that call only this portal’s own actions, or alert.',
  )

const Replaces = AutomationId.optional().describe(
  'The light rule this one replaces, by its id; absent for a new rule.',
)

const Title = z
  .string()
  .trim()
  .min(1)
  .max(MAX_LIGHT_TITLE_CHARS)
  .describe('The rule’s name as the owner reads it, 1 to 100 characters.')

const checkOwn = defineAction({
  name: CHECK_OWN,
  label: 'Check a light rule',
  description:
    'What a light rule would be if saved: its problems, its one-line summary, whether it would be on and why not, its next time and the dry run in words. Saves nothing.',
  input: z.strictObject({ spec: SpecInput, replaces: Replaces }),
  output: z.object({
    problems: z.array(z.string()),
    summary: z.string().nullable(),
    on: z.boolean(),
    reason: z.string().nullable(),
    next: z.string().nullable(),
    fires: z.boolean().nullable(),
    verdict: z.string().nullable(),
    warnings: z.array(z.string()),
  }),
  mutates: false,
  tool: false,
  automatable: false,
})

const saveOwn = defineAction({
  name: SAVE_OWN,
  label: 'Save a light rule',
  description:
    'Saves a light rule after the same check: a new one as core.lights<N>, or onto the rule it replaces. On only when it can run and each call is set to Auto.',
  input: z.strictObject({ title: Title, spec: SpecInput, replaces: Replaces }),
  output: z.object({
    id: z.string(),
    title: z.string(),
    summary: z.string(),
    on: z.boolean(),
    reason: z.string().nullable(),
  }),
  mutates: true,
  tool: false,
  automatable: false,
})

const switchOwn = defineAction({
  name: SWITCH_OWN,
  label: 'Switch a light rule',
  description:
    'Switches one light rule on or off. On only when it can run and each call is set to Auto; otherwise refused with the reason.',
  input: z.strictObject({
    id: AutomationId,
    on: z.boolean().describe('True to switch the rule on, false to switch it off.'),
  }),
  output: z.object({ id: z.string(), on: z.boolean() }),
  mutates: true,
  tool: false,
  automatable: false,
})

const removeOwn = defineAction({
  name: REMOVE_OWN,
  label: 'Delete a light rule',
  description: 'Deletes one light rule and its run history. A portal’s default is never deleted.',
  input: z.strictObject({ id: AutomationId }),
  output: z.object({ id: z.string(), removed: z.literal(true) }),
  mutates: true,
  tool: false,
  automatable: false,
})

const ownFor = defineAction({
  name: OWN_FOR,
  label: 'List the light rules',
  description:
    'The light rules whose calls are all this portal’s own actions, each with its id, title, summary, switch, reason, next time and spec.',
  input: z.strictObject({}),
  output: z.object({
    rules: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        summary: z.string(),
        on: z.boolean(),
        reason: z.string().nullable(),
        next: z.string().nullable(),
        spec: z.record(z.string(), z.unknown()),
      }),
    ),
  }),
  mutates: false,
  tool: false,
  automatable: false,
})

const eventsFor = defineAction({
  name: EVENTS_FOR,
  label: 'List the events a light rule may start on',
  description:
    'The events of the portals that are on, each with its portal, what happened in words and its payload’s field names: what a light rule’s When may name. No payload value.',
  input: z.strictObject({}),
  output: z.object({
    events: z
      .array(
        z.object({
          topic: z.string(),
          portal: z.string(),
          portalName: z.string(),
          label: z.string().nullable(),
          description: z.string(),
          fields: z.array(z.string()),
        }),
      )
      .max(MAX_RULE_EVENTS),
  }),
  mutates: false,
  tool: false,
  automatable: false,
})

/** These actions' contracts: their labels and `mutates` name their rows in the master (#1492). */
export const OWN_ACTION_CONTRACTS = [checkOwn, saveOwn, switchOwn, removeOwn, ownFor, eventsFor]

/** The names of an event payload's top-level fields, from its schema; none when it has none. */
function payloadFields(payload: z.ZodType): string[] {
  try {
    const s = toJsonSchema(payload, 'output') as { properties?: Record<string, unknown> }
    return Object.keys(s.properties ?? {})
  } catch {
    return []
  }
}

/** What `checkOwn` answers, with the parsed spec `saveOwn` saves. */
interface Checked {
  spec: Spec | null
  problems: string[]
  summary: string | null
  on: boolean
  reason: string | null
  next: string | null
  /** Null when the rule reads another portal's event: nothing is said about now. */
  fires: boolean | null
  verdict: string | null
  warnings: string[]
}

type Passed = Checked & { spec: Spec; summary: string }

/** The dry run in words, from fixed words and the engine's reason: never a payload or an age. */
function verdictLine(dry: DryRun): string {
  const timed = dry.trigger.next !== undefined && dry.trigger.next !== null
  const { fires, reason } = dry.verdict
  // No portal is asked here (ADR-0088), so a rule with a check runs only if its check holds then.
  const asks = dry.verdict.checks === 'unasked' ? ', if what it asks holds then' : ''
  if (fires) return `${timed ? 'it would run at its next time' : 'it would run now'}${asks}`
  const why = reason ?? 'unknown'
  return timed ? `at its next time it would not run: ${why}` : `it would not run now: ${why}`
}

/** The engine's refusal as the action's answer, or null for anything else. */
function engineRefusal(err: unknown): ActionError | null {
  if (err instanceof AutomationError) {
    return new ActionError('invalid_automation', `Can't be saved: ${err.message}`, 422)
  }
  if (err instanceof NotAllowed) return new ActionError('not_allowed', err.message, 409)
  if (err instanceof NotFound) return new ActionError('unknown_automation', err.message, 404)
  return null
}

export interface OwnActionDeps {
  /** The automations engine, made after the host: read at call time. */
  engine: () => OwnEngine | undefined
  registry: Pick<PluginRegistry, 'resolveAction' | 'resolveTopic' | 'plugins'>
  /** An action's `may` as an automation's call meets it. */
  mayFor: (action: string) => Promise<May>
  /** The nudge settings' lock, unlock and unlock-all actions now: never in a light rule. */
  locks: () => Promise<readonly string[]>
  profile: () => Pick<OwnerProfile, 'timeZone' | 'location'>
  log: Logger
  now?: () => Date
  /** The most light rules a home holds; MAX_LIGHT_RULES unless a test says. */
  maxRules?: number
}

export class AutomationOwnActions implements ActionSource {
  readonly actions: readonly ActionImpl[]
  readonly #deps: OwnActionDeps
  readonly #log: Logger
  readonly #now: () => Date
  readonly #maxRules: number

  constructor(deps: OwnActionDeps) {
    this.#deps = deps
    this.#log = deps.log.child({ component: 'automations' })
    this.#now = deps.now ?? (() => new Date())
    this.#maxRules = deps.maxRules ?? MAX_LIGHT_RULES
    this.actions = [
      implement(checkOwn, async ({ spec, replaces }, ctx) => {
        const portals = this.#portals(ctx, CHECK_OWN)
        const engine = this.#engine()
        const locks = await this.#locks()
        const target =
          replaces === undefined
            ? undefined
            : await this.#lightRule(engine, replaces, portals, locks)
        const c = await this.#check(engine, spec, portals, locks, target)
        return {
          problems: c.problems,
          summary: c.summary,
          on: c.on,
          reason: c.reason,
          next: c.next,
          fires: c.fires,
          verdict: c.verdict,
          warnings: c.warnings,
        }
      }),
      implement(saveOwn, async ({ title, spec, replaces }, ctx) => {
        const portals = this.#portals(ctx, SAVE_OWN)
        const engine = this.#engine()
        const locks = await this.#locks()
        try {
          if (replaces !== undefined) {
            const target = await this.#lightRule(engine, replaces, portals, locks)
            const checked = await this.#mustPass(engine, spec, portals, locks, target)
            return await this.#replace(engine, target, title, checked)
          }
          const views = await engine.list()
          const held = views.filter((v) => this.#isLightRule(v, portals, locks)).length
          if (held >= this.#maxRules) {
            this.#log.info({ rules: held }, 'a new light rule refused: the home holds the most')
            throw new ActionError(
              'too_many_rules',
              `This home holds ${String(this.#maxRules)} light rules, the most it keeps: delete one first.`,
              409,
            )
          }
          const checked = await this.#mustPass(engine, spec, portals, locks, undefined)
          return await this.#create(engine, views, title, checked)
        } catch (err) {
          throw engineRefusal(err) ?? err
        }
      }),
      implement(switchOwn, async ({ id, on }, ctx) => {
        const portals = this.#portals(ctx, SWITCH_OWN)
        const engine = this.#engine()
        const locks = await this.#locks()
        const rule = await this.#lightRule(engine, id, portals, locks)
        if (on && rule.spec !== null) {
          const why = rule.reason ?? (await this.#mayReason(rule.spec, new Map()))
          if (why !== null) {
            this.#log.info({ automation: id }, 'a light rule stays off: it can’t be on yet')
            throw new ActionError('cant_switch_on', why, 409)
          }
        }
        let view: AutomationView
        try {
          view = await engine.edit(id, { on })
        } catch (err) {
          if (err instanceof AutomationError) {
            throw new ActionError('cant_switch_on', err.message, 409)
          }
          throw engineRefusal(err) ?? err
        }
        this.#log.info({ automation: id, on: view.on }, 'a light rule switched')
        return { id, on: view.on }
      }),
      implement(removeOwn, async ({ id }, ctx) => {
        const portals = this.#portals(ctx, REMOVE_OWN)
        const engine = this.#engine()
        const locks = await this.#locks()
        await this.#lightRule(engine, id, portals, locks)
        try {
          await engine.remove(id)
        } catch (err) {
          throw engineRefusal(err) ?? err
        }
        this.#log.info({ automation: id }, 'a light rule deleted')
        return { id, removed: true as const }
      }),
      implement(ownFor, async (_input, ctx) => {
        const portals = this.#portals(ctx, OWN_FOR)
        const engine = this.#engine()
        const locks = await this.#locks()
        const mays = new Map<string, May>()
        const { timeZone, location } = this.#deps.profile()
        const now = this.#now()
        const rules = []
        for (const view of await engine.list()) {
          const spec = view.spec
          if (spec === null || !this.#isLightRule(view, portals, locks)) continue
          const reason = view.reason ?? (await this.#mayReason(spec, mays))
          const next =
            view.on && view.available
              ? (nextTime(spec.trigger, view.values, now, timeZone, location)?.toISOString() ??
                null)
              : null
          rules.push({
            id: view.id,
            title: view.title,
            summary: view.summary,
            on: view.on,
            reason,
            next,
            spec: spec as unknown as Record<string, unknown>,
          })
        }
        return { rules }
      }),
      implement(eventsFor, (_input, ctx) => {
        this.#portals(ctx, EVENTS_FOR)
        const events = this.#deps.registry.plugins
          .flatMap(({ manifest, events: own }) =>
            own.map((e) => ({
              topic: e.topic,
              portal: manifest.id,
              portalName: manifest.name,
              label: e.label ?? null,
              description: e.description,
              fields: payloadFields(e.payload),
            })),
          )
          .sort(
            (a, b) => a.portalName.localeCompare(b.portalName) || a.topic.localeCompare(b.topic),
          )
        return { events: events.slice(0, MAX_RULE_EVENTS) }
      }),
    ]
  }

  action(name: string): ActionImpl | undefined {
    return this.actions.find((a) => a.contract.name === name)
  }

  /**
   * The portals whose actions a rule may call: the one whose exact scope opened the door, or for
   * the admin token every portal PORTAL_CORE_ACTIONS pairs with `name`. The host already refused
   * every other caller; this refuses again, in case one reaches the action another way.
   */
  #portals(ctx: PluginContext, name: string): ReadonlySet<string> {
    const caller = callerOf(ctx)
    const refuse = () =>
      new ActionError('not_allowed', `"${name}" is the owner's, from a portal's own window.`, 409)
    if (caller?.kind !== 'http') throw refuse()
    if (caller.id === ADMIN) return PORTAL_CORE_ACTIONS.get(name) ?? new Set()
    if (!mayNameCoreAction(name, caller.id)) throw refuse()
    return new Set([caller.id])
  }

  #engine(): OwnEngine {
    const engine = this.#deps.engine()
    if (engine === undefined) {
      throw new ActionError('unavailable', 'Automations are not running in this core.', 503)
    }
    return engine
  }

  /** The lock's own actions now, aliases resolved. */
  async #locks(): Promise<ReadonlySet<string>> {
    const { registry } = this.#deps
    return new Set((await this.#deps.locks()).map((name) => registry.resolveAction(name)))
  }

  /**
   * Why a spec isn't a light rule of `portals` (condition 3), each naming its field: a call
   * outside the portals' own running, automatable actions, a lock action, a nudge, a choice
   * param read from elsewhere, or no call at all. Aliases are resolved before the owner is read.
   */
  #bound(spec: Spec, portals: ReadonlySet<string>, locks: ReadonlySet<string>): string[] {
    const { registry } = this.#deps
    const { targets } = this.#engine()
    const problems: string[] = []
    let calls = 0
    spec.actions.forEach((a, i) => {
      const at = `actions.${String(i)}`
      if ('nudge' in a) {
        problems.push(`${at}.nudge: a light rule never starts a nudge`)
        return
      }
      // An alert passes, and so does any other kind (a wait): only calls and nudges reach out.
      if (!('call' in a)) return
      calls++
      const name = registry.resolveAction(a.call)
      if (!portals.has(ownerOf(name))) {
        problems.push(`${at}.call: "${a.call}" isn't this portal's own action`)
        return
      }
      if (locks.has(name)) {
        problems.push(`${at}.call: "${a.call}" is the lock's own, which a light rule never calls`)
        return
      }
      const refused = refusedAction(targets.action(name), name)
      if (refused !== null) problems.push(`${at}.call: ${refused}`)
    })
    if (calls === 0) {
      problems.push("actions: a light rule calls at least one of its portal's own actions")
    }
    for (const [param, p] of Object.entries(spec.params)) {
      if (p.type !== 'choice') continue
      if (!portals.has(ownerOf(registry.resolveAction(p.from)))) {
        problems.push(`params.${param}.from: "${p.from}" isn't this portal's own read`)
      }
    }
    return problems
  }

  /** Whether a stored automation is a light rule of `portals` as it is now (condition 4). */
  #isLightRule(
    view: AutomationView,
    portals: ReadonlySet<string>,
    locks: ReadonlySet<string>,
  ): boolean {
    return (
      view.source !== 'default' &&
      view.id.startsWith('core.') &&
      view.spec !== null &&
      this.#bound(view.spec, portals, locks).length === 0
    )
  }

  /** The light rule `id` as stored now; refused when it is none or isn't there. */
  async #lightRule(
    engine: OwnEngine,
    id: string,
    portals: ReadonlySet<string>,
    locks: ReadonlySet<string>,
  ): Promise<AutomationView> {
    const view = await engine.get(id)
    if (view === undefined) {
      throw new ActionError('unknown_automation', 'No automation has that id.', 404)
    }
    if (!this.#isLightRule(view, portals, locks)) {
      this.#log.info({ automation: id }, 'refused: not a light rule of this portal')
      throw new ActionError(
        'not_allowed',
        "Only this portal's own light rules change here: a portal's default, or a rule that calls anything else, is changed in the hub.",
        409,
      )
    }
    return view
  }

  /**
   * Why a rule would be off for its calls: the first whose `may` isn't `auto`, in words; null
   * when every call is. `mays` keeps the answers of one request.
   */
  async #mayReason(spec: Spec, mays: Map<string, May>): Promise<string | null> {
    const { registry } = this.#deps
    for (const a of spec.actions) {
      if (!('call' in a)) continue
      const name = registry.resolveAction(a.call)
      let may = mays.get(name)
      if (may === undefined) {
        may = await this.#deps.mayFor(name)
        mays.set(name, may)
      }
      if (may === 'auto') continue
      const label = this.#engine().targets.action(name)?.contract.label ?? name
      const owner = ownerOf(name)
      const portal = registry.plugins.find((p) => p.manifest.id === owner)?.manifest.name ?? owner
      return may === 'never'
        ? `"${label}" is set to Never in the ${portal} portal's master.`
        : `"${label}" asks first: set it to Auto in the ${portal} portal's master to switch this rule on.`
    }
    return null
  }

  /**
   * The one check `checkOwn` answers and `saveOwn` saves by: the bound's problems and the
   * engine's, the summary, the dry run's next time and verdict, and whether it would be on.
   * With `target`, the rule it replaces: its params are kept and its switch decides.
   */
  async #check(
    engine: OwnEngine,
    raw: unknown,
    portals: ReadonlySet<string>,
    locks: ReadonlySet<string>,
    target: AutomationView | undefined,
  ): Promise<Checked> {
    const none = { summary: null, on: false, next: null, fires: false, verdict: null, warnings: [] }
    const parsed = AutomationSpec.safeParse(raw)
    if (!parsed.success) {
      const problems = parsed.error.issues.map(
        (i) => `${['spec', ...i.path.map(String)].join('.')}: ${i.message}`,
      )
      return { ...none, spec: null, problems, reason: null }
    }
    const spec = parsed.data
    const params = target === undefined ? {} : keptParams(spec, target.params)
    let dry: DryRun
    try {
      dry = await engine.dryRun({ spec, params })
    } catch (err) {
      if (!(err instanceof AutomationError)) throw err
      return { ...none, spec, problems: [...err.problems], reason: null }
    }
    // The bound's and the engine's, once each: a refused call reads the same in both.
    const problems = [...new Set([...this.#bound(spec, portals, locks), ...dry.problems])]
    const first = problems[0]
    // The problems and the reason come from the spec, the contracts and the switches: no payload.
    const reason =
      first !== undefined
        ? problemReason(first)
        : target !== undefined && !target.on
          ? null
          : await this.#offReason(spec, params)
    return {
      spec,
      problems,
      summary: summarize(spec, engine.targets),
      on: first === undefined && reason === null && (target?.on ?? true),
      reason,
      // The trigger's next time, the verdict and the warnings: no payload, reading or age, and
      // no verdict at all on another portal's event.
      next: dry.trigger.next ?? null,
      ...(this.#readsElsewhere(spec, portals)
        ? { fires: null, verdict: READS_ELSEWHERE }
        : { fires: dry.verdict.fires, verdict: verdictLine(dry) }),
      warnings: [...dry.verdict.warnings],
    }
  }

  /**
   * Whether a spec reads outside `portals` (core's too), aliases resolved: its trigger's event or
   * a `latest` condition's, a check it asks (ADR-0088), or an alert's answer. Its dry run's
   * verdict would tell that data.
   */
  #readsElsewhere(spec: Spec, portals: ReadonlySet<string>): boolean {
    const { registry } = this.#deps
    const outside = (topic: string) => !portals.has(ownerOf(registry.resolveTopic(topic)))
    const asksOutside = (check: string) => !portals.has(ownerOf(registry.resolveAction(check)))
    const t = spec.trigger
    if ('answer' in t || ('event' in t && outside(t.event))) return true
    return spec.conditions.some(
      (c) => ('latest' in c && outside(c.latest)) || ('check' in c && asksOutside(c.check)),
    )
  }

  /** The check, refused with every problem named when there is one. */
  async #mustPass(
    engine: OwnEngine,
    raw: unknown,
    portals: ReadonlySet<string>,
    locks: ReadonlySet<string>,
    target: AutomationView | undefined,
  ): Promise<Passed> {
    const checked = await this.#check(engine, raw, portals, locks, target)
    const { spec, summary } = checked
    if (checked.problems.length > 0 || spec === null || summary === null) {
      this.#log.info({ problems: checked.problems.length }, 'a light rule refused')
      throw new ActionError(
        'invalid_automation',
        `Can't be saved: ${checked.problems.join('; ')}`,
        422,
      )
    }
    return { ...checked, spec, summary }
  }

  /** Why a spec with no problems can't be on: it can't run here, or a call isn't at `auto`. */
  async #offReason(spec: Spec, params: Record<string, unknown>): Promise<string | null> {
    const { targets } = this.#engine()
    const { values, missing } = effectiveParams(spec, params)
    const { reason } = availability({
      spec,
      owner: 'core',
      gone: false,
      missing,
      problems: specProblems(spec, values, targets),
      loaded: new Set(this.#deps.registry.plugins.map((p) => p.manifest.id)),
      hasLocation: this.#deps.profile().location !== null,
    })
    return reason ?? (await this.#mayReason(spec, new Map()))
  }

  /** A new rule, `core.lights<N>`: on when the check says so, else off with its reason. */
  async #create(
    engine: OwnEngine,
    views: readonly AutomationView[],
    title: string,
    checked: Passed,
  ) {
    const taken = new Set(views.map((v) => v.id))
    let k = 1
    while (taken.has(`core.lights${String(k)}`)) k++
    const slug = `lights${String(k)}`
    const { spec } = checked
    let reason = checked.reason
    let view: AutomationView
    try {
      view = await engine.create({ slug, title, spec, on: checked.on, source: 'owner' })
    } catch (err) {
      // It can't run here after all: saved off, with the engine's reason, as Silas's are.
      if (!checked.on || !(err instanceof AutomationError)) throw err
      reason = err.message
      view = await engine.create({ slug, title, spec, on: false, source: 'owner' })
    }
    this.#log.info({ automation: view.id, on: view.on }, 'a light rule saved')
    return {
      id: view.id,
      title: view.title,
      summary: checked.summary,
      on: view.on,
      reason: view.on ? null : reason,
    }
  }

  /** The title and spec onto a light rule; its switch kept unless the new spec can't be on. */
  async #replace(engine: OwnEngine, target: AutomationView, title: string, checked: Passed) {
    const { id } = target
    const { spec } = checked
    let reason = checked.reason
    let view: AutomationView
    try {
      view = await engine.edit(id, { title, spec, on: checked.on })
    } catch (err) {
      if (!checked.on || !(err instanceof AutomationError)) throw err
      reason = err.message
      view = await engine.edit(id, { title, spec, on: false })
    }
    this.#log.info({ automation: id, on: view.on }, 'a light rule replaced')
    return {
      id,
      title: view.title,
      summary: checked.summary,
      on: view.on,
      reason: view.on ? null : reason,
    }
  }
}
