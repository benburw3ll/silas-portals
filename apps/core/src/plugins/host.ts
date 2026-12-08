// Runs plugin code. Builds each plugin's context (logger, clock, owner, emit, AI, database,
// exports, secrets, blobs, loopback callbacks, alerts), calls actions with checked input and
// output under a time limit, and turns plugin jobs into scheduler jobs. The HTTP route, the
// assistant, Telegram and other portals' ctx.call (#157) all call actions through here.
import {
  ACTION_DESCRIBE_TIMEOUT_MS,
  ActionError,
  checkPayload,
  cleanStatus,
  failing,
  DEFAULT_ACTION_TIMEOUT_MS,
  MAX_AFTER_MS,
  MAX_NUDGE_KEY_CHARS,
  needsSetup,
  ownerOf,
  mayRunService,
  SERVICE_STOP_TIMEOUT_MS,
  type ActionImpl,
  type EventContract,
  type May,
  type OwnerProfile,
  type PluginAi,
  type PluginContext,
  type PluginMemory,
  type PluginNudges,
  type PluginProposals,
  type PluginDb,
  type PortalStatus,
  type ServiceHandle,
  type StartedBy,
} from '@silas/sdk'
import type { z } from 'zod'
import { abortable, timedOut } from '../abort.ts'
import type { AiService } from '../ai/service.ts'
import { NO_ALERTS, type AlertService } from '../alerts/service.ts'
import type { EventBus } from '../events/bus.ts'
import {
  called,
  deeper,
  freshCause,
  MAX_DEPTH,
  type Cause,
  type CauseKind,
} from '../events/cause.ts'
import type { Subscriber } from '../events/delivery.ts'
import type { ScheduledJob } from '../jobs/scheduler.ts'
import { errFields, type Logger } from '../log.ts'
import { cleanValues, coreActionMay, mayOf, memoryOn, wantsOf } from '../masters/masters.ts'
import { NO_MEMORY } from '../memory/portal.ts'
import type { NudgeEngine } from '../nudges/engine.ts'
import { ProposalError, type ProposalService } from '../proposals/service.ts'
import type { SecretStore } from '../secrets/store.ts'
import { dayKey } from '../time.ts'
import type { Timeline } from '../timeline/timeline.ts'
import type { AuditRow, CallAudit } from './audit.ts'
import type { BlobService } from './blobs.ts'
import type { ActGrant, BrowserSource } from './browser.ts'
import { ExportService } from './exports.ts'
import type { LoopbackService } from './loopback.ts'
import { ADMIN } from '../auth/scopes.ts'
import {
  mayNameCoreAction,
  portalOffMessage,
  PORTAL_CODE_READS,
  PORTAL_CORE_ACTIONS,
  RESERVED_IDS,
  type PluginRegistry,
} from './registry.ts'
import { pluginSecrets } from './secrets.ts'

/**
 * Whom an action call is for (#138). A widget or HTTP call, a Telegram command and an alert
 * button may use AI. An assistant tool, an MCP tool and an automation may not: there Silas does
 * the thinking (or no AI at all), and the action only returns data or makes the change.
 */
export type CallVia = 'http' | 'command' | 'assistant' | 'mcp' | 'automation'

/** One action call as its plugin's context knows it. */
export interface CallSite {
  action: string
  via: CallVia
}

/**
 * Who makes an action call (#157): a portal's ctx.call, an automation (#109), a nudge's light
 * step (#145), a door, or core's own code handing a portal what only core may (`core`, ADR-0036
 * decision 6). Calls from a portal, an automation or a nudge are checked against the chain and
 * `may`, and audited. Only `core` reaches an internal action; `pnpm check` allows `kind: 'core'`
 * in core's allow-listed files alone (scripts/lib/core-caller.ts).
 */
export type CallerKind =
  'plugin' | 'automation' | 'nudge' | 'http' | 'assistant' | 'telegram' | 'core'

export interface Caller {
  readonly kind: CallerKind
  /** The plugin's, automation's or nudge's id, or the door's name for the call. */
  readonly id: string
  /**
   * For an automation's own call: the key of the run making it (ADR-0082), which the engine's
   * `okHolds()` reads its run's stamp by. Never audited; no other caller has one.
   */
  readonly run?: string
}

export interface CallOptions {
  /** Ends the call along with the caller: a ctx.call passes its own context's. */
  signal?: AbortSignal
  /** Whom the call is for (#138); a widget or HTTP call when not given. */
  via?: CallVia
  caller?: Caller
  /** The chain the call runs in (ADR-0026); a fresh one of the call's kind when not given. */
  cause?: Cause
}

/** The callers pressCaller() made: no other `http` caller, whatever its id, is the owner's press. */
const PRESS_CALLERS = new WeakSet<Caller>()

/**
 * The caller the /v1/actions door passes for a call under the token's own scope: the admin
 * token's, or a portal's own widget calling its own action (a press in its body). A widget that
 * reaches another portal's action through `uses` is not one. Only a caller made here reads as
 * `owner` (ADR-0067 decision 7), so no other path that names an `http` caller can.
 */
export function pressCaller(id: string): Caller {
  const caller: Caller = Object.freeze({ kind: 'http', id })
  PRESS_CALLERS.add(caller)
  return caller
}

/**
 * Who started an action call, as its portal's context says it (ADR-0067 decision 7): the owner,
 * for a call the HTTP door made under the token's own scope (pressCaller) that began its own
 * chain (a press in a body); Silas, for a tool call the assistant made that began its own chain
 * (the turn's loop, or a held call the owner ran); anything else is `other`: no caller, another
 * portal's ctx.call or its widget through `uses`, an automation, a nudge, a Telegram command,
 * core's own call, and any call handed a chain that began elsewhere.
 */
export function startedByOf(opts: Pick<CallOptions, 'caller' | 'cause' | 'via'>): StartedBy {
  if (opts.caller === undefined || opts.cause !== undefined) return 'other'
  if (PRESS_CALLERS.has(opts.caller) && (opts.via ?? 'http') === 'http') return 'owner'
  if (opts.caller.kind === 'assistant' && opts.via === 'assistant') return 'silas'
  return 'other'
}

/** Callers checked against the chain and `may`, and audited (ADR-0026). */
const PORTAL_CALLERS: ReadonlySet<CallerKind> = new Set(['plugin', 'automation', 'nudge'])

/** The callers ownersDoorCaller() made: no other `http` caller, whatever its id, counts. */
const DOOR_CALLERS = new WeakSet<Caller>()

/**
 * The caller the /v1/actions door passes for core's action a portal names (ADR-0037): `http`,
 * with the portal id it took from the token's exact scope, or `admin`. Only a caller made here
 * opens ownersDoor, so another path that names an `http` caller after a token can never pass.
 */
export function ownersDoorCaller(portal: string): Caller {
  const caller: Caller = Object.freeze({ kind: 'http', id: portal })
  DOOR_CALLERS.add(caller)
  return caller
}

/**
 * Whether a call of core's action `name` that a portal names (ADR-0037) comes through the owner's
 * door: a caller ownersDoorCaller() made, with the admin's id or an allow-listed portal's for
 * exactly this name.
 */
const ownersDoor = (name: string, caller: Caller | undefined): boolean =>
  caller !== undefined &&
  DOOR_CALLERS.has(caller) &&
  caller.kind === 'http' &&
  (caller.id === ADMIN || mayNameCoreAction(name, caller.id))

/**
 * Whether a call of core's action `name` is the paired portal's own code reading it (#740): a
 * read on PORTAL_CODE_READS, by `ctx.call` (caller `plugin`, whose id is the context's own) of a
 * portal PORTAL_CORE_ACTIONS pairs with it. No write ever passes here.
 */
const portalsOwnRead = (name: string, mutates: boolean, caller: Caller | undefined): boolean =>
  !mutates &&
  caller?.kind === 'plugin' &&
  PORTAL_CODE_READS.has(name) &&
  mayNameCoreAction(name, caller.id)

/** The caller of the call each served context belongs to: core's own record, never an input. */
const SERVED = new WeakMap<PluginContext, Caller>()

/**
 * The context an action runs with, for a call `caller` made (ADR-0068 decisions 2 and 4): an
 * automation's own call says which automation (`ctx.automation`), every other call null; and
 * core keeps the caller beside the context, for its own actions to read with callerOf().
 */
export function servedBy(ctx: PluginContext, caller: Caller | undefined): PluginContext {
  const served = caller?.kind === 'automation' ? { ...ctx, automation: caller.id } : ctx
  if (caller !== undefined) SERVED.set(served, caller)
  return served
}

/**
 * Who made the call this context serves, for core's own actions: the door's caller holds the
 * portal id the route took from the token's exact scope (ownersDoorCaller()). Undefined for a
 * context no call was made for (a job's, a listener's) and for a call with no caller.
 */
export const callerOf = (ctx: PluginContext): Caller | undefined => SERVED.get(ctx)

/**
 * Callers core runs on its own, with no owner behind the call (ADR-0033): a write runs only at
 * `may: auto`, and their chains get no AI. Core's own call to an internal action is one too: a
 * sense's context gets no AI (ADR-0036 decision 1).
 */
const UNATTENDED_CALLERS: ReadonlySet<CallerKind> = new Set(['automation', 'nudge', 'core'])

/** The guard's answer for an automation's own `ask` call that its OK lets through (ADR-0082). */
const UNDER_OK = Symbol('under the owner’s OK')

/** The audit row's outcome for a call that ran under its automation's OK (ADR-0082 decision 8). */
export const RAN_UNDER_OK = 'ok:under-ok'

/** Chains whose contexts get no AI (ADR-0026): Silas or an automation does the thinking. */
const NO_AI_CHAINS: ReadonlySet<CauseKind> = new Set(['assistant', 'mcp', 'automation'])

/** Chains the owner started: a widget click or a Telegram command may run an `ask` write. */
const OWNER_CHAINS: ReadonlySet<CauseKind> = new Set(['http', 'command'])

/**
 * Chains an act may run in (ADR-0054): the owner's press in a body, a Telegram command or button,
 * or a message to Silas. Never a job, an automation, a nudge or MCP.
 */
const ACT_CHAINS: ReadonlySet<CauseKind> = new Set(['http', 'command', 'assistant'])

/**
 * What a context may do in the owner's browser beyond reading (ADR-0054): act in a chain the owner
 * started that no listener or automation passed through; place only for the owner's own press, at
 * the top of its chain: an action call over the owner's HTTP door (a press in a body), or a
 * button under the portal's own alert (its site is the alert's `<name>.button`, and it serves no
 * call and was given no chain). A typed Telegram command, a message to Silas, a plan's Save, a
 * job, a listener and another portal's ctx.call never place.
 */
export function actGrantOf(
  hosts: readonly string[],
  chain: Cause,
  call: CallSite | undefined,
  given: Cause | undefined,
  site: string | undefined,
): ActGrant {
  const owners = ACT_CHAINS.has(chain.kind) && chain.chain.length === 0
  const top = owners && chain.depth === 0
  const press =
    (call?.via === 'http' && chain.kind === 'http') ||
    (call === undefined &&
      given === undefined &&
      chain.kind === 'command' &&
      site?.endsWith('.button') === true)
  return { hosts: [...hosts], owners, pressed: top && press }
}

/** An action call that reached its action, as a watcher sees it: never its input. */
export interface WatchedCall {
  action: string
  /** The name the owner knows it by: the action's label, or its name. */
  label: string
  /** The action changes something (its contract's `mutates`). */
  writes: boolean
}

/** How a watched call ended: `unsure` when it was cut off or its result refused. */
export type CallEnd = (outcome: 'done' | 'failed' | 'unsure') => Promise<void>

/**
 * Sees each call before its action runs, and is awaited, so what it notes is kept before a write
 * can land; answers what to call when the call ends, or null (#202).
 */
export type CallWatcher = (call: WatchedCall) => Promise<CallEnd | null>

/** The endings of an action that ran, or may still be running: a write may have landed. */
const CUT_OFF: ReadonlySet<string> = new Set(['timeout', 'aborted', 'invalid_output'])

/** Actions that aren't a compiled-in plugin's: v0.1's through the bridge, and the assistant's. */
export interface ActionSource {
  readonly actions: readonly ActionImpl[]
  action(name: string): ActionImpl | undefined
}

export type ActionOutcome =
  | { ok: true; output: unknown }
  | {
      ok: false
      status: 400 | 404 | 409 | 422 | 429 | 500 | 503 | 504
      error: string
      /** Only for ActionErrors (`not_set_up`'s is the step to take): written for the caller. */
      message?: string
      /** An ActionError's one next step for the owner (#1333), when it carries one. */
      next?: string
      /** Only for bad input and an output that doesn't fit the contract. */
      issues?: z.core.$ZodIssue[]
    }

/**
 * Stands in for a service a core or test gives plugins none of, so using it fails clearly.
 * Typed never, so it fits the slot of any service.
 */
export const unavailable = (what: string): never =>
  new Proxy(
    {},
    {
      get: () => {
        throw new Error(`This core gives plugins no ${what}.`)
      },
    },
  ) as never

const NO_DB: PluginDb = unavailable('database')

/**
 * ctx.proposals for one portal (#148): it can only propose, and always as itself. The source and
 * the portal are set here, never taken from the input, so a portal can't propose as Silas or as
 * another portal. A refusal is an ActionError with the inbox's code.
 *
 * A `memory` fact is suggested only under the portal itself and only while its memory is on
 * (ADR-0076 decision 5): once approved, another portal's ctx.memory would read it, a channel
 * outside `listens` and `uses`. The owner's Edit doesn't come through here, so it may still move
 * a fact to another portal or to `general`.
 */
function portalProposals(
  service: Pick<ProposalService, 'propose'>,
  pluginId: string,
  learns: () => Promise<boolean>,
): PluginProposals {
  return {
    propose: async (input) => {
      if (input.kind === 'memory') {
        const portal = (input.payload as { portal?: unknown } | null | undefined)?.portal
        if (portal !== pluginId) {
          throw new ActionError(
            'invalid_proposal',
            'A portal suggests facts only under itself.',
            409,
          )
        }
        if (!(await learns())) {
          throw new ActionError(
            'invalid_proposal',
            "This portal's memory is off: it suggests no facts.",
            409,
          )
        }
      }
      try {
        const row = await service.propose(
          {
            kind: input.kind,
            title: input.title,
            why: input.why,
            payload: input.payload,
            ...(input.replaces === undefined ? {} : { replaces: input.replaces }),
            portal: pluginId,
            from: `portal:${pluginId}`,
          },
          'portal',
        )
        return { id: row.id, state: row.state, expires: row.expires }
      } catch (err) {
        if (err instanceof ProposalError) throw new ActionError(err.code, err.message, 409)
        throw err
      }
    },
  }
}

/**
 * ctx.nudges for one portal (#525, ADR-0033): it starts only its own nudges, always as itself.
 * The engine is read when a start comes, as core makes it after the host. A key out of range, or
 * another portal's nudge, throws: a bug in the portal, as with emit. The start runs in the
 * context's chain, which a dodge's event carries on, as ctx.emit's does.
 */
function portalNudges(
  engine: () => Pick<NudgeEngine, 'startRun' | 'switchedOn'> | undefined,
  pluginId: string,
  chain: Cause,
): PluginNudges {
  return {
    on: (nudge) => {
      if (!nudge.startsWith(`${pluginId}.`)) {
        return Promise.reject(new Error(`${pluginId} may only read its own nudges.`))
      }
      return Promise.resolve(engine()?.switchedOn(nudge) ?? false)
    },
    start: async (nudge, key) => {
      if (key.length < 1 || key.length > MAX_NUDGE_KEY_CHARS) {
        throw new Error(`A nudge's key is 1 to ${String(MAX_NUDGE_KEY_CHARS)} characters.`)
      }
      const running = engine()
      if (running === undefined) throw new Error('Nudges are not running in this core.')
      return await running.startRun(nudge, key, { portal: pluginId }, chain)
    },
  }
}

/**
 * ctx.ai for a listener and anything down its chain, and for a chain the assistant, MCP or an
 * automation began (ADR-0026): no AI, answered as an ActionError so the caller can catch it.
 * Nothing is reserved or sent. Reading the usage and estimating a cost stay allowed.
 */
const noAi = (ai: PluginAi, why: string): PluginAi => {
  const refuse = () => Promise.reject(new ActionError('no_ai', why, 409))
  return {
    ask: refuse,
    askJson: refuse,
    usage: () => ai.usage(),
    estimateUsd: (estimate) => ai.estimateUsd(estimate),
  }
}

/**
 * The chain a portal's, an automation's or a nudge's call runs in. An automation or a nudge is a
 * step of its chain (ADR-0026, ADR-0033), so every context below it, however many calls deep,
 * gets no AI.
 */
function chainOf(caller: Caller, cause: Cause | undefined): Cause {
  if (!UNATTENDED_CALLERS.has(caller.kind)) return cause ?? freshCause('job')
  const base = cause ?? freshCause('automation')
  const step = `${caller.kind}:${caller.id}`
  return base.chain.at(-1) === step ? base : { ...base, chain: [...base.chain, step] }
}

/**
 * Work a context handed core with ctx.after (ADR-0079), and what its own context is made from:
 * the portal, the call it served, the chain it ran in and its site, never the caller's signal.
 */
export interface Handed {
  readonly run: (ctx: PluginContext) => Promise<void>
  /** Its own limit, when the portal gave one. */
  readonly timeoutMs: number | undefined
  readonly pluginId: string
  readonly call: CallSite | undefined
  readonly chain: Cause
  readonly site: string | undefined
}

/**
 * Where a context's ctx.after puts its work until the code that got the context has answered
 * (ADR-0079): an action call's (#execute), or a Telegram command's or an alert button's
 * (watched()). `open` until then; what it holds starts only once that code answered without
 * throwing, under `limitMs` unless the work gives its own.
 */
export interface AfterScope {
  readonly handed: Handed[]
  /** The action, or the command or alert, for the log and the audit. */
  readonly what: string
  readonly limitMs: number
  open: boolean
}

/** How long core's stop waits for handed-over work to end once it was told to (ADR-0079). */
export const AFTER_STOP_MS = 2_000

/** A portal service's cause when its `start` threw anything but an ActionError. */
export const SERVICE_BROKEN_CAUSE = "Its service didn't start; core's log has the error's name."

/** A service core held back: a dev default turned the portal on, not the home's own switch. */
export const serviceWaitsStep = (name: string): string =>
  `Switch ${name} on for this home on the hub's Portals page: a dev default doesn't start its service.`

/** One portal service core started (ADR-0034): its handle, or null once its start failed. */
interface StartedService {
  readonly id: string
  readonly started: Promise<ServiceHandle | null>
}

/** Why a chain gets no AI, or null when it may use it under the caps. */
function noAiReason(chain: Cause, call: CallSite | undefined): string | null {
  if (chain.chain.length > 0) {
    return 'A listener or an automation, and what it starts, run without AI (ADR-0026): leave the thinking to Silas or a job.'
  }
  if (!NO_AI_CHAINS.has(chain.kind)) return null
  const what = call?.action ?? 'This call'
  const began = { assistant: 'Silas', mcp: 'an MCP tool', automation: 'an automation' }
  return `${what} asked for AI in a chain ${began[chain.kind as keyof typeof began]} began. Tools return data and never call AI themselves: Silas does the thinking.`
}

export class PluginHost {
  readonly registry: PluginRegistry
  readonly #bus: EventBus
  readonly #log: Logger
  readonly #ai: AiService
  readonly #profile: () => OwnerProfile
  readonly #home: string | null
  readonly #db: PluginDb
  readonly #exports: ExportService
  readonly #secrets: SecretStore | null
  readonly #blobs: BlobService | null
  readonly #loopback: LoopbackService | null
  readonly #browser: BrowserSource | null
  readonly #alerts: AlertService | null
  readonly #proposals: Pick<ProposalService, 'propose'> | null
  readonly #memory: ((portal: string) => PluginMemory) | null
  readonly #nudges: (() => Pick<NudgeEngine, 'startRun' | 'switchedOn'> | undefined) | null
  readonly #timeline: Pick<Timeline, 'forPlugin'> | null
  readonly #extra: readonly ActionSource[]
  readonly #audit: CallAudit | null
  readonly #automationOk: (id: string, run: string | undefined) => Promise<boolean>
  readonly #ownerMay: (action: string, portal?: string) => Promise<May | undefined>
  readonly #ownerWants: (portal: string) => Promise<Record<string, unknown>>
  readonly #memoryOn: (portal: string) => Promise<boolean>
  readonly #now: () => Date
  readonly #stopping = new AbortController()
  readonly #watchers = new Set<CallWatcher>()
  /** Ends the portals' services (ADR-0034); its own, so stopping actions leaves them be. */
  readonly #servicesStopping = new AbortController()
  #services: StartedService[] = []
  /** What a service's start left a portal reporting: failing, or waiting for its switch. */
  readonly #serviceStates = new Map<string, PortalStatus>()
  /** The hand-over scope of each command or alert button under way, by the signal it runs on. */
  readonly #scopes = new WeakMap<AbortSignal, AfterScope>()
  /** Handed-over work under way (ADR-0079): core's stop ends it and waits for it. */
  readonly #handedRunning = new Set<Promise<void>>()

  constructor(
    registry: PluginRegistry,
    deps: {
      bus: EventBus
      log: Logger
      ai: AiService
      profile: () => OwnerProfile
      /** The data home, handed to plugins as ctx.dataHome; null when not given. */
      home?: string
      /** The database plugins' tables live in; none in tests that don't need one. */
      db?: PluginDb
      /** Where plugins export to; nowhere when not given. */
      exports?: ExportService
      /** Core's secret store, which plugins see through ctx.secrets; none when not given. */
      secrets?: SecretStore
      /** Plugins' image files; none when not given. */
      blobs?: BlobService
      /** OAuth callbacks; none when not given, so no test opens a browser by accident. */
      loopback?: LoopbackService
      /** Signed-in pages from the owner's linked browser (ADR-0051); none when not given. */
      browser?: BrowserSource
      /** Alerts (ADR-0015); none are sent when not given. */
      alerts?: AlertService
      /** The proposals inbox (#148); ctx.proposals is unavailable when not given. */
      proposals?: Pick<ProposalService, 'propose'>
      /** A portal's own memory facts (#151), read-only; ctx.memory reads none when not given. */
      memory?: (portal: string) => PluginMemory
      /** The nudge engine (#525), made after the host; ctx.nudges is unavailable when not given. */
      nudges?: () => Pick<NudgeEngine, 'startRun' | 'switchedOn'> | undefined
      /** The shared timeline (#105): ctx.timeline is unavailable when not given. */
      timeline?: Pick<Timeline, 'forPlugin'>
      /** Actions from outside the compiled-in plugins: the v0.1 bridge and the assistant. */
      extraActions?: readonly ActionSource[]
      /** Where portals' and automations' calls are audited (#157); nowhere when not given. */
      audit?: CallAudit
      /**
       * Whether an automation's OK holds now (ADR-0082), from the engine made after the host and
       * read at each call; no automation holds one when not given.
       */
      automationOk?: (id: string, run: string | undefined) => Promise<boolean>
      /**
       * The owner's `may` for an action (ADR-0025), read afresh; the shipped one when unset. With
       * `portal`, the value that portal's master holds for core's action it names (ADR-0037).
       */
      ownerMay?: (action: string, portal?: string) => Promise<May | undefined>
      /**
       * A portal's own wants (#683), the owner's values over its master's "no goal", read afresh.
       * The shipped "no goal" when unset.
       */
      ownerWants?: (portal: string) => Promise<Record<string, unknown>>
      /**
       * Whether a portal's memory is on now (#150), read afresh: a portal suggests facts only
       * while it is. Its master's `learns.memory` when unset.
       */
      memoryOn?: (portal: string) => Promise<boolean>
      now?: () => Date
    },
  ) {
    this.registry = registry
    this.#bus = deps.bus
    this.#log = deps.log
    this.#ai = deps.ai
    this.#profile = deps.profile
    this.#home = deps.home ?? null
    this.#db = deps.db ?? NO_DB
    this.#exports = deps.exports ?? ExportService.none(deps.log)
    this.#secrets = deps.secrets ?? null
    this.#blobs = deps.blobs ?? null
    this.#loopback = deps.loopback ?? null
    this.#browser = deps.browser ?? null
    this.#alerts = deps.alerts ?? null
    this.#proposals = deps.proposals ?? null
    this.#memory = deps.memory ?? null
    this.#nudges = deps.nudges ?? null
    this.#timeline = deps.timeline ?? null
    this.#extra = deps.extraActions ?? []
    this.#audit = deps.audit ?? null
    this.#automationOk = deps.automationOk ?? (() => Promise.resolve(false))
    this.#ownerMay = deps.ownerMay ?? (() => Promise.resolve(undefined))
    this.#ownerWants =
      deps.ownerWants ??
      ((portal) => {
        const master = registry.plugins.find((p) => p.manifest.id === portal)?.manifest.master
        return Promise.resolve(wantsOf(master, cleanValues({})))
      })
    this.#memoryOn =
      deps.memoryOn ??
      ((portal) => {
        const master = registry.plugins.find((p) => p.manifest.id === portal)?.manifest.master
        return Promise.resolve(memoryOn(master, cleanValues({})))
      })
    this.#now = deps.now ?? (() => new Date())
  }

  /**
   * Every action a door, the assistant or a setting may see: the plugins', then each source's in
   * turn. An internal one is left out, as if it weren't there (ADR-0036 decision 6).
   */
  actions(): readonly ActionImpl[] {
    return [...this.registry.actions, ...this.#extra.flatMap((s) => s.actions)].filter(
      (a) => a.contract.internal !== true,
    )
  }

  /** An action by name, as everyone but core's own code sees it: never an internal one. */
  action(name: string): ActionImpl | undefined {
    const found = this.#find(name)
    return found?.contract.internal === true ? undefined : found
  }

  /** An action by name, internal ones too: for call() alone. */
  #find(name: string): ActionImpl | undefined {
    return (
      this.registry.action(name) ??
      this.#extra.map((s) => s.action(name)).find((a) => a !== undefined)
    )
  }

  /**
   * The context one plugin's code runs with. `call` is the action call it serves, when it serves
   * one; its `via` travels with this context alone, so it decides what ctx.ai allows for this
   * call and nothing else. `cause` is the chain it runs in (ADR-0026), which ctx.emit stamps on
   * its events. Without one it starts a chain of the call's kind, or, serving no call, of a
   * Telegram command or alert button (the owner's own). A context down a listener's chain, or in
   * a chain the assistant, MCP or an automation began, gets a ctx.ai that refuses with `no_ai`.
   * Its ctx.call reaches only the manifest's `uses`, one level deeper in the chain (#157).
   * `site` names what runs when it serves no action (a job, a command, an alert's button), for
   * the AI ledger's feature. `after` is where its ctx.after puts work (ADR-0079): an action
   * call's scope, or `none` for a job, a listener, a service and handed-over work, whose
   * ctx.after throws. Without it, the scope of the command or alert button running on `signal`
   * (watched()), and ctx.after throws where none is.
   */
  context(
    pluginId: string,
    signal: AbortSignal,
    call?: CallSite,
    cause?: Cause,
    site?: string,
    after?: AfterScope | 'none',
  ): PluginContext {
    const manifest = this.registry.plugins.find((p) => p.manifest.id === pluginId)?.manifest
    const log = this.#log.child({ plugin: pluginId })
    const chain = cause ?? freshCause(call?.via ?? 'command')
    const ai = this.#ai.forPlugin(pluginId, signal, call, site)
    const noAiWhy = noAiReason(chain, call)
    const callOther = async (name: string, input: object, opts?: { output?: z.ZodType }) => {
      const target = this.registry.resolveAction(name)
      if (!this.registry.usesOf(pluginId).has(target)) {
        throw new Error(
          `"${pluginId}" can't call "${name}": add it to the manifest's "uses" first.`,
        )
      }
      signal.throwIfAborted()
      const outcome = await this.call(target, input, {
        signal,
        caller: { kind: 'plugin', id: pluginId },
        cause: called(chain),
      })
      if (!outcome.ok) {
        const { error, status, message } = outcome
        throw new ActionError(error, message ?? `"${target}" answered ${error}.`, status)
      }
      if (opts?.output === undefined) return outcome.output
      const parsed = opts.output.safeParse(outcome.output)
      if (!parsed.success) {
        // Paths only: the values could be personal.
        const at = parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ')
        throw new Error(`"${target}" answered what the caller's schema refuses (at ${at}).`)
      }
      return parsed.data
    }
    return {
      log,
      // A context serves the owner's press or Silas's tool only where #execute says so.
      startedBy: 'other',
      signal,
      now: this.#now,
      owner: () => {
        const { name, timeZone, units } = this.#profile()
        return { name, timeZone, units }
      },
      dayOf: (at = this.#now()) => dayKey(at, this.#profile().timeZone),
      // Its own wants only: the id is the context's, never the caller's to choose.
      wants: async () => await this.#ownerWants(pluginId),
      emit: <P extends z.ZodType>(event: EventContract<P>, payload: z.input<P>) => {
        if (ownerOf(event.topic) !== pluginId || this.registry.event(event.topic) !== event) {
          throw new Error(`"${pluginId}" can't emit "${event.topic}": it isn't one of its events.`)
        }
        // A payload outside its schema (an unknown, missing or ill-typed field) is a bug: it is
        // logged at error level with the fields' names, never their values, and dropped, so
        // nothing reaches widgets or listeners (#205). It doesn't throw: the data the event
        // reports is already saved, and a failed call would be retried and saved twice.
        // fakeContext() throws instead, so the plugin's tests catch it.
        const checked = checkPayload(event, payload)
        if (!checked.ok) {
          log.error({ topic: event.topic, problems: checked.problems }, 'event refused')
          return
        }
        this.#bus.publish(event.topic, checked.payload, { retain: event.retain, cause: chain })
      },
      // Only the plugin's own events, as emit: never another portal's or core's (ADR-0036).
      dropRetained: (event: EventContract) => {
        if (ownerOf(event.topic) !== pluginId || this.registry.event(event.topic) !== event) {
          throw new Error(`"${pluginId}" can't drop "${event.topic}": it isn't one of its events.`)
        }
        this.#bus.dropRetained(event.topic)
      },
      call: callOther,
      // Kept until the code that got this context answers (ADR-0079): never run before, never
      // after it threw, and never taken once it answered.
      after: (run, opts) => {
        const scope = after ?? this.#scopes.get(signal)
        if (scope === undefined || scope === 'none' || !scope.open) {
          throw new Error(
            `"${pluginId}" can't hand work over here: ctx.after serves an action, a Telegram command or an alert's button, while it runs.`,
          )
        }
        if (typeof run !== 'function') throw new TypeError('ctx.after takes a function.')
        const limit = opts?.timeoutMs
        if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
          throw new RangeError("ctx.after's timeoutMs is a whole number of milliseconds.")
        }
        scope.handed.push({ run, timeoutMs: limit, pluginId, call, chain, site })
      },
      ai: noAiWhy === null ? ai : noAi(ai, noAiWhy),
      db: this.#db,
      exports: this.#exports.forPlugin(pluginId, manifest?.name ?? pluginId),
      secrets:
        this.#secrets === null ? unavailable('secrets') : pluginSecrets(this.#secrets, pluginId),
      blobs: this.#blobs === null ? unavailable('blobs') : this.#blobs.forPlugin(pluginId),
      loopback:
        this.#loopback === null
          ? unavailable('loopback callbacks')
          : this.#loopback.forPlugin(pluginId, manifest?.callbackPorts ?? [], signal),
      browser:
        this.#browser === null
          ? unavailable('browser link')
          : this.#browser.forPlugin(
              pluginId,
              manifest?.browserHosts ?? [],
              signal,
              chain.origin,
              manifest?.browserDrawnHosts ?? [],
              actGrantOf(manifest?.browserActHosts ?? [], chain, call, cause, site),
            ),
      alerts: this.#alerts?.forOwner(pluginId) ?? NO_ALERTS,
      proposals:
        this.#proposals === null
          ? unavailable('proposals')
          : portalProposals(this.#proposals, pluginId, () => this.#memoryOn(pluginId)),
      // Its own facts only: the id is the context's, never the caller's to choose.
      memory: this.#memory?.(pluginId) ?? NO_MEMORY,
      nudges:
        this.#nudges === null ? unavailable('nudges') : portalNudges(this.#nudges, pluginId, chain),
      // Its own rows only, checked against its own catalog entries: the id is the context's.
      timeline:
        this.#timeline === null
          ? unavailable('timeline')
          : this.#timeline.forPlugin(pluginId, {
              entries: manifest?.master?.knows?.data ?? [],
              dayOf: (at) => dayKey(at, this.#profile().timeZone),
              now: this.#now,
              signal,
            }),
      dataHome: this.#home,
      // Only an automation's own call says which automation (servedBy(), ADR-0068 decision 2).
      automation: null,
    }
  }

  /**
   * Validates the input, runs the action under its time limit and validates its result. `via`
   * says whom the call is for; a widget or HTTP call when not given. A call from a portal or an
   * automation (`caller`, #157) is first checked against its chain and the target's `may`, and
   * a write or a refusal leaves an audit row. The doors' calls aren't audited, but for core's
   * actions a portal names (ADR-0037, ADR-0068): each write and each refusal of those.
   */
  async call(name: string, input: unknown, opts: CallOptions = {}): Promise<ActionOutcome> {
    const t0 = performance.now()
    const { caller } = opts
    const portal = caller !== undefined && PORTAL_CALLERS.has(caller.kind)
    // Core's actions a portal names (ADR-0037, ADR-0068) are audited for every caller: each
    // write and each refusal, never a read that succeeds.
    const ownersOnly = PORTAL_CORE_ACTIONS.has(this.registry.resolveAction(name))
    // The chain the call runs in, as the guard, the target and the audit row all see it. Core's
    // own call has no owner behind it, whatever chain brought it: a job's, so nothing the action
    // calls counts as the owner's click.
    const cause = portal
      ? chainOf(caller, opts.cause)
      : caller?.kind === 'core'
        ? { ...(opts.cause ?? freshCause('job')), kind: 'job' as const }
        : opts.cause
    const seen = { underOk: false }
    const outcome = await this.#call(
      name,
      input,
      cause === undefined ? opts : { ...opts, cause },
      seen,
    )
    if (portal || ownersOnly) {
      const writes = this.action(name)?.contract.mutates ?? false
      if (writes || !outcome.ok) {
        // Metadata only, never the input (ADR-0026, ADR-0037 condition 9, ADR-0068 condition 9).
        // A call that ran under its automation's OK says so (ADR-0082 decision 8).
        await this.#record({
          at: this.#now().toISOString(),
          callerKind: caller?.kind ?? 'none',
          callerId: caller?.id ?? 'none',
          action: this.registry.resolveAction(name),
          outcome: outcome.ok ? (seen.underOk ? RAN_UNDER_OK : 'ok') : outcome.error,
          ms: Math.round(performance.now() - t0),
          causeId: cause?.origin ?? 'none',
          depth: cause?.depth ?? 0,
        })
      }
    }
    return outcome
  }

  async #call(
    name: string,
    input: unknown,
    opts: CallOptions,
    /** Set when the guard let the call through under its automation's OK (ADR-0082). */
    seen: { underOk: boolean },
  ): Promise<ActionOutcome> {
    const { caller, cause } = opts
    const found = this.#find(name)
    // An internal action answers anyone but core's own code (no caller is no one's) exactly as
    // an unknown one, before its input is read, so a probe can't tell it is there (ADR-0036).
    const action = found?.contract.internal === true && caller?.kind !== 'core' ? undefined : found
    // Core's actions a portal names (ADR-0037 conditions 1 and 2): only the `http` door, as the
    // route passes it for an allow-listed portal's exact scope or the admin token; every other
    // caller (a portal's code, an automation, a nudge, Silas, Telegram, core, the command bar,
    // none) is refused before the input is read. The one more way in is a read on
    // PORTAL_CODE_READS by its paired portal's own code (#740).
    if (action !== undefined && PORTAL_CORE_ACTIONS.has(action.contract.name)) {
      const { name: core, mutates } = action.contract
      if (!ownersDoor(core, caller) && !portalsOwnRead(core, mutates, caller)) {
        return {
          ok: false,
          status: 409,
          error: 'not_allowed',
          message: `"${action.contract.name}" is the owner's, from a portal's own window.`,
        }
      }
    }
    // The core kind is the key to internal actions and nothing more: it skips the guard, so it
    // never reaches an action any other caller may call.
    if (caller?.kind === 'core' && action !== undefined && action.contract.internal !== true) {
      return {
        ok: false,
        status: 409,
        error: 'not_allowed',
        message: `"${name}" isn't internal: core calls it as a door does.`,
      }
    }
    if (action === undefined) {
      // A portal switched off in this home (#201) refuses plainly, whoever calls.
      const off = this.registry.offPlugin(ownerOf(name))
      return off === undefined
        ? { ok: false, status: 404, error: 'unknown_action' }
        : { ok: false, status: 409, error: 'portal_off', message: portalOffMessage(off) }
    }
    const { contract } = action
    if (caller !== undefined && cause !== undefined && PORTAL_CALLERS.has(caller.kind)) {
      const refused = await this.#guard(action, caller, cause)
      if (refused === UNDER_OK) seen.underOk = true
      else if (refused !== null) return refused
    }
    const parsed = contract.input.safeParse(input)
    if (!parsed.success) {
      return { ok: false, status: 400, error: 'invalid_input', issues: parsed.error.issues }
    }
    // Noted before it runs, so a write is on record before it can land (#202).
    const end = await this.#watchStart({
      action: contract.name,
      label: contract.label ?? contract.name,
      writes: contract.mutates,
    })
    const outcome = await this.#execute(action, contract.name, parsed.data, opts)
    await end(outcome.ok ? 'done' : CUT_OFF.has(outcome.error) ? 'unsure' : 'failed')
    return outcome
  }

  /**
   * What refuses a portal's, an automation's or a nudge's call before it runs (ADR-0026), or
   * null: past the depth limit, `loop`; a portal's write in a chain a job or a listener began,
   * `needs_ok`; otherwise the target's `may`: `never` refuses, `ask` runs only in a chain the
   * owner started, and never for a nudge, nor for an automation but its own call while the
   * owner's OK for it holds (UNDER_OK, ADR-0082).
   */
  async #guard(
    action: ActionImpl,
    caller: Caller,
    cause: Cause,
  ): Promise<ActionOutcome | null | typeof UNDER_OK> {
    const { name, mutates } = action.contract
    if (cause.depth > MAX_DEPTH) {
      this.#log.warn({ action: name, caller: caller.id, depth: cause.depth }, 'call refused: loop')
      return {
        ok: false,
        status: 409,
        error: 'loop',
        message: `The chain of calls and events is deeper than ${String(MAX_DEPTH)}: "${name}" didn't run.`,
      }
    }
    const notAllowed = (why: string): ActionOutcome => ({
      ok: false,
      status: 409,
      error: 'not_allowed',
      message: why,
    })
    // Core's and Silas's own actions are never a portal's or an automation's to call (ADR-0026),
    // but for a read its paired portal's code may make (#740), whose `may` is in that portal's
    // master (ADR-0037 decision 2).
    const coreRead = portalsOwnRead(name, mutates, caller)
    if (RESERVED_IDS.has(ownerOf(name)) && !coreRead) return notAllowed(`"${name}" is core's own.`)
    const needsOk: ActionOutcome = {
      ok: false,
      status: 409,
      error: 'needs_ok',
      message: `"${name}" changes something, and the owner didn't ask for it here: make it an automation the owner switches on.`,
    }
    const unattended = caller.kind === 'plugin' && (cause.kind === 'job' || cause.chain.length > 0)
    if (unattended && mutates) return needsOk
    const may = coreRead ? await this.mayForPortal(name, caller.id) : await this.#may(action)
    if (may === 'never') return notAllowed(`The owner set "${name}" to Never in its portal master.`)
    if (unattended) return null
    // An automation's or a nudge's call is never the owner's own click, even when the event it
    // runs on came from one (#109, #145): an `ask` write waits for the OK flow (#143).
    const owners = !UNATTENDED_CALLERS.has(caller.kind) && OWNER_CHAINS.has(cause.kind)
    if (may !== 'ask' || owners) return null
    // The one exemption (ADR-0082 decision 6), after every check above as before: the call is
    // an automation's own, on an `ask` action, and the engine says its OK holds now, against a
    // stamp computed at this call and the stamp of the run making it (`caller.run`). Anything it
    // starts further down is another caller's call.
    if (caller.kind === 'automation' && (await this.#okHolds(caller))) return UNDER_OK
    return needsOk
  }

  /** Whether an automation's OK holds now for this run's call; a read that fails is no OK. */
  async #okHolds(caller: Caller): Promise<boolean> {
    try {
      return await this.#automationOk(caller.id, caller.run)
    } catch (err) {
      const error = (err as Error).name
      this.#log.warn({ automation: caller.id, error }, "couldn't read an OK; asking")
      return false
    }
  }

  /**
   * An action's `may` now, as an automation's call meets it: the owner's, else the shipped one
   * (#148: an approved automation is created switched on only when every call is `auto`).
   * `never` for an action that isn't here.
   */
  async mayFor(name: string): Promise<May> {
    const action = this.action(this.registry.resolveAction(name))
    return action === undefined ? 'never' : await this.#may(action)
  }

  /**
   * An action's own line for what a call with this input would change (#992), within
   * ACTION_DESCRIBE_TIMEOUT_MS: null when it has none, the input doesn't fit its contract, or the
   * hook is late or fails. Asked as a call for the assistant, so a hook that asks for AI is
   * refused (#138). It runs nothing: the action itself is never called.
   */
  async describe(name: string, input: unknown): Promise<string | null> {
    const action = this.action(this.registry.resolveAction(name))
    if (action?.describe === undefined) return null
    const parsed = action.contract.input.safeParse(input)
    if (!parsed.success) return null
    const full = action.contract.name
    const signal = AbortSignal.any([
      AbortSignal.timeout(ACTION_DESCRIBE_TIMEOUT_MS),
      this.#stopping.signal,
    ])
    try {
      const ctx = this.context(ownerOf(full), signal, { action: full, via: 'assistant' })
      const line = await abortable(action.describe(parsed.data, ctx), signal)
      return typeof line === 'string' ? line : null
    } catch (err) {
      // The action's name and the error's name only: what a hook reads is the owner's data.
      this.#log.warn(
        { action: full, err: err instanceof Error ? err.name : 'unknown' },
        'an action’s describe was left out',
      )
      return null
    }
  }

  /**
   * What a call's answer tells the owner when no Silas reads it (the action's `told`): null when
   * it has none, the output doesn't fit its contract, or the hook fails. It calls nothing.
   */
  told(name: string, output: unknown): string | null {
    const action = this.action(this.registry.resolveAction(name))
    if (action?.told === undefined) return null
    const parsed = action.contract.output.safeParse(output)
    if (!parsed.success) return null
    try {
      const text = action.told(parsed.data)
      return typeof text === 'string' && text.trim() !== '' ? text : null
    } catch (err) {
      // The action's name and the error's name only: what the answer holds is the owner's data.
      this.#log.warn(
        { action: action.contract.name, err: err instanceof Error ? err.name : 'unknown' },
        'an action’s told was left out',
      )
      return null
    }
  }

  /**
   * The `may` of core's action `name` for the portal that names it (ADR-0037): `nudges` has no
   * master, so the owner sets it in that portal's. `never` when it can't be read.
   */
  async mayForPortal(name: string, portal: string): Promise<May> {
    try {
      return coreActionMay(await this.#ownerMay(name, portal))
    } catch (err) {
      this.#log.warn({ action: name, err }, "couldn't read the owner's may; refusing the call")
      return 'never'
    }
  }

  /**
   * An audit row for a call of core's action a portal names that the door refused before it
   * reached call() (ADR-0037 condition 9): never the input.
   */
  async recordDoorRefusal(action: string, callerId: string, outcome: string): Promise<void> {
    await this.#record({
      at: this.#now().toISOString(),
      callerKind: 'http',
      callerId,
      action,
      outcome,
      ms: 0,
      causeId: 'none',
      depth: 0,
    })
  }

  /** The target's `may` now: the owner's, else the shipped one; `never` when it can't be read. */
  async #may(action: ActionImpl): Promise<May> {
    const { name, mutates } = action.contract
    const plugin = this.registry.plugins.find((p) => p.manifest.id === ownerOf(name))
    let owner: May | undefined
    try {
      owner = await this.#ownerMay(name)
    } catch (err) {
      this.#log.warn({ action: name, err }, "couldn't read the owner's may; refusing the call")
      return 'never'
    }
    const shipped = plugin?.manifest.master?.may?.[name]
    return mayOf({ mutates, shipped, owner, toolOff: false })
  }

  /** Writes an audit row. A failure is logged, never thrown: the call's result stands. */
  async #record(row: AuditRow): Promise<void> {
    if (this.#audit === null) return
    try {
      await this.#audit.record(row)
    } catch (err) {
      const kind = err instanceof Error ? err.name : typeof err
      this.#log.error({ action: row.action, error: kind }, 'call audit write failed')
    }
  }

  /**
   * Runs plugin code that is no action (a command, an alert's button) so watchers note it like
   * one (#202). `signal` is the one it runs under: aborted, it may have changed something. A
   * context made on `signal` while it runs may hand work over (ctx.after, ADR-0079): it starts
   * once `run` answered without throwing, under the command's or the button's own limit.
   */
  async watched<T>(call: WatchedCall, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    const end = await this.#watchStart(call)
    // A watched run inside another on the same signal joins its scope.
    const scope =
      this.#scopes.get(signal) === undefined
        ? { handed: [], what: call.action, limitMs: this.#siteLimit(call.action), open: true }
        : null
    if (scope !== null) this.#scopes.set(signal, scope)
    try {
      const out = await run()
      if (scope !== null) this.#startHanded(scope)
      await end('done')
      return out
    } catch (err) {
      if (scope !== null) this.#dropHanded(scope)
      await end(signal.aborted && !(err instanceof ActionError) ? 'unsure' : 'failed')
      throw err
    } finally {
      if (scope !== null) this.#scopes.delete(signal)
    }
  }

  /** A command's or an alert button's own time limit, by what watched() names it. */
  #siteLimit(what: string): number {
    if (what.startsWith('/')) {
      return this.registry.command(what.slice(1))?.def.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS
    }
    const alert = this.registry.alerts.find((a) => a.name === what)
    return alert?.buttonTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS
  }

  /**
   * Starts what a scope holds, now its code has answered (ADR-0079): each piece in the same
   * portal and chain one call deeper, so it may act exactly when the call could and never
   * place, on a signal of its own (its limit, at most MAX_AFTER_MS, and core's stop), never the
   * caller's. Each is logged and audited as it ends: the portal, what handed it over, how it
   * ended and how long it took, never a value.
   */
  #startHanded(scope: AfterScope): void {
    scope.open = false
    for (const work of scope.handed.splice(0)) {
      const limit = Math.min(work.timeoutMs ?? scope.limitMs, MAX_AFTER_MS)
      const signal = AbortSignal.any([AbortSignal.timeout(limit), this.#stopping.signal])
      const chain = called(work.chain)
      const ctx: PluginContext = {
        ...this.context(work.pluginId, signal, work.call, chain, work.site, 'none'),
        startedBy: 'other',
      }
      const running = Promise.resolve().then(async () => {
        const t0 = performance.now()
        let outcome = 'ok'
        try {
          signal.throwIfAborted()
          const own = work.run(ctx)
          // Its own end is waited for too (afterIdle, core's stop), so a write it makes as it
          // winds down after the abort lands before the database closes.
          this.#trackHanded(
            own.then(
              () => undefined,
              () => undefined,
            ),
          )
          await abortable(own, signal)
        } catch (err) {
          if (signal.aborted) outcome = timedOut(signal) ? 'timeout' : 'aborted'
          else if (err instanceof ActionError) outcome = err.code
          else {
            outcome = 'failed'
            this.#log.error(
              { err: errFields(err), plugin: work.pluginId },
              'handed-over work failed',
            )
          }
        }
        const ms = Math.round(performance.now() - t0)
        this.#log.info(
          { plugin: work.pluginId, what: scope.what, outcome, ms },
          'handed-over work ended',
        )
        // As a portal's call is audited (#157): metadata only, never what the work did.
        await this.#record({
          at: this.#now().toISOString(),
          callerKind: 'plugin',
          callerId: work.pluginId,
          action: `after:${scope.what}`,
          outcome,
          ms,
          causeId: chain.origin,
          depth: chain.depth,
        })
      })
      this.#trackHanded(running)
    }
  }

  /** Keeps a piece of handed-over work in hand until it settles: afterIdle waits for it. */
  #trackHanded(p: Promise<void>): void {
    this.#handedRunning.add(p)
    void p.finally(() => this.#handedRunning.delete(p))
  }

  /** The code that got the scope failed: what it handed over never starts. */
  #dropHanded(scope: AfterScope): void {
    scope.open = false
    const dropped = scope.handed.splice(0).length
    if (dropped > 0) this.#log.info({ what: scope.what, dropped }, 'handed-over work not started')
  }

  /**
   * Waits until no handed-over work runs (ADR-0079), at most `limitMs`: true when none is left.
   * Core's stop waits on it once it told the work to end; tests wait on it for a fill.
   */
  async afterIdle(limitMs = Number.POSITIVE_INFINITY): Promise<boolean> {
    const deadline = performance.now() + limitMs
    while (this.#handedRunning.size > 0) {
      const left = deadline - performance.now()
      if (left <= 0) return false
      let timer: NodeJS.Timeout | undefined
      const all = Promise.allSettled([...this.#handedRunning])
      await (Number.isFinite(left)
        ? Promise.race([
            all,
            new Promise((resolve) => {
              timer = setTimeout(resolve, left)
            }),
          ])
        : all)
      clearTimeout(timer)
    }
    return true
  }

  /** Adds a watcher of the calls that reach their action; answers what removes it. */
  watch(watcher: CallWatcher): () => void {
    this.#watchers.add(watcher)
    return () => {
      this.#watchers.delete(watcher)
    }
  }

  /** Tells each watcher a call starts; answers what tells them how it ended. Never throws. */
  async #watchStart(call: WatchedCall): Promise<CallEnd> {
    const ends: CallEnd[] = []
    for (const watcher of this.#watchers) {
      try {
        const end = await watcher(call)
        if (end !== null) ends.push(end)
      } catch (err) {
        this.#log.warn({ action: call.action, err }, 'a call watcher failed')
      }
    }
    return async (outcome) => {
      for (const end of ends) {
        try {
          await end(outcome)
        } catch (err) {
          this.#log.warn({ action: call.action, err }, 'a call watcher failed')
        }
      }
    }
  }

  async #execute(
    action: ActionImpl,
    name: string,
    input: unknown,
    opts: CallOptions,
  ): Promise<ActionOutcome> {
    const { contract } = action
    const owner = ownerOf(name)
    const signal = AbortSignal.any([
      AbortSignal.timeout(contract.timeoutMs),
      this.#stopping.signal,
      ...(opts.signal === undefined ? [] : [opts.signal]),
    ])
    const t0 = performance.now()
    const ms = () => Math.round(performance.now() - t0)
    // What the action hands over (ctx.after) starts only once it answered well (ADR-0079).
    const after: AfterScope = { handed: [], what: name, limitMs: contract.timeoutMs, open: true }
    try {
      // A ctx.call has no `via`: its cause decides what ctx.ai allows (noAiReason()). An
      // automation's or a nudge's call is refused AI by its `via` too.
      const unattended = opts.caller !== undefined && UNATTENDED_CALLERS.has(opts.caller.kind)
      const via = unattended ? 'automation' : (opts.via ?? 'http')
      const ctx: PluginContext = {
        ...this.context(owner, signal, { action: name, via }, opts.cause, undefined, after),
        startedBy: startedByOf(opts),
      }
      // A caller that is already gone starts nothing (#157): its target never runs late.
      signal.throwIfAborted()
      const result = await abortable(action.run(input, servedBy(ctx, opts.caller)), signal)
      const output = contract.output.safeParse(result)
      if (!output.success) {
        // Paths and codes only in the log: the values could be personal. The caller also gets
        // zod's messages (#206), which name the expected shape, never the value.
        const issues = output.error.issues.map(({ path, code }) => ({ path, code }))
        this.#log.error({ action: name, issues }, 'action result does not match its contract')
        const told = output.error.issues.map(({ path, code, message }) => ({ path, code, message }))
        return {
          ok: false,
          status: 500,
          error: 'invalid_output',
          issues: told as z.core.$ZodIssue[],
        }
      }
      this.#log.debug({ action: name, ms: ms() }, 'action done')
      this.#startHanded(after)
      return { ok: true, output: output.data }
    } catch (err) {
      if (err instanceof ActionError) {
        this.#log.info({ action: name, code: err.code, ms: ms() }, 'action refused')
        return {
          ok: false,
          status: err.status,
          error: err.code,
          message: err.message,
          ...(err.next === null ? {} : { next: err.next }),
        }
      }
      if (signal.aborted) {
        const timeout = timedOut(signal)
        this.#log.warn({ action: name, ms: ms(), timeout }, 'action aborted')
        return timeout
          ? { ok: false, status: 504, error: 'timeout' }
          : { ok: false, status: 503, error: 'aborted' }
      }
      // A portal's or an outside service's error: its name, code and status, never its text.
      this.#log.error({ err: errFields(err), action: name, ms: ms() }, 'action failed')
      return { ok: false, status: 500, error: 'action_failed' }
    } finally {
      // Answered any other way than well: what it handed over never starts.
      if (after.open) this.#dropHanded(after)
    }
  }

  /** The plugins' jobs, ready for the scheduler. */
  jobs(): ScheduledJob[] {
    return this.registry.jobs.map((job) => ({
      name: job.name,
      description: job.description,
      schedule: job.schedule,
      catchUp: job.catchUp,
      quiet: job.quiet,
      timeoutMs: job.timeoutMs,
      run: (signal, scheduledFor) =>
        job.run({
          // A job hands nothing over (ADR-0079): it runs for no one's ask.
          ...this.context(
            ownerOf(job.name),
            signal,
            undefined,
            freshCause('job'),
            job.name,
            'none',
          ),
          scheduledFor,
        }),
    }))
  }

  /**
   * The plugins' listeners, ready for delivery (#156): each runs with its plugin's context one
   * level deeper in the event's chain, and gets the event without its cause.
   */
  listeners(): Subscriber[] {
    return this.registry.listeners.map(({ pluginId, def, topic }) => {
      const name = `${pluginId}:${def.topic}`
      return {
        owner: pluginId,
        name,
        topics: [topic],
        timeoutMs: def.timeoutMs,
        run: (event, signal) => {
          const limited = AbortSignal.any([signal, this.#stopping.signal])
          const cause = deeper(event.cause ?? freshCause('job'), name)
          const ctx = this.context(pluginId, limited, undefined, cause, undefined, 'none')
          const { payload, at, seq } = event
          return def.run({ topic: event.topic, payload, at, seq }, ctx)
        },
      }
    })
  }

  /**
   * Starts each running portal's service (ADR-0034), once, with a job's cause one step deep
   * ("service:<id>") and no AI, so nothing it does or calls stands in for the owner's click or
   * gets AI, however far down. Only a portal on SERVICE_PORTALS whose id is
   * in `switchedOn` (the home's own switch, never SILAS_DEV_PLUGINS alone) starts; an off portal
   * isn't in the registry at all. A start that throws is logged with the plugin's id and the
   * error's name and leaves the portal failing. Settles when every start has; never rejects, so
   * core need not wait for it.
   */
  startServices(switchedOn: ReadonlySet<string>): Promise<void> {
    const started: Promise<unknown>[] = []
    for (const plugin of this.registry.plugins) {
      const { service, manifest } = plugin
      if (service === null) continue
      const id = manifest.id
      if (!mayRunService(id)) {
        this.#log.error({ plugin: id }, 'portal service refused: its portal may not listen')
        this.#serviceStates.set(id, failing(SERVICE_BROKEN_CAUSE))
        continue
      }
      if (!switchedOn.has(id)) {
        this.#log.info({ plugin: id }, "portal service waits for the home's own switch")
        this.#serviceStates.set(id, needsSetup(serviceWaitsStep(manifest.name)))
        continue
      }
      const signal = this.#servicesStopping.signal
      const cause: Cause = { ...freshCause('job'), chain: [`service:${id}`] }
      const base = this.context(id, signal, undefined, cause, undefined, 'none')
      const ctx: PluginContext = {
        ...base,
        ai: noAi(base.ai, 'A portal service runs without AI (ADR-0034).'),
      }
      const run = Promise.resolve()
        .then(() => service.start(ctx, signal))
        .then((handle): ServiceHandle => {
          if (typeof (handle as Partial<ServiceHandle> | null)?.stop !== 'function') {
            throw new TypeError('start() returned no stop()')
          }
          this.#log.info({ plugin: id }, 'portal service started')
          return handle
        })
        .catch((err: unknown) => {
          const error = err instanceof Error ? err.name : typeof err
          this.#log.error({ plugin: id, error }, 'portal service did not start')
          const told = err instanceof ActionError ? cleanStatus(failing(err.message)) : null
          this.#serviceStates.set(id, told ?? failing(SERVICE_BROKEN_CAUSE))
          return null
        })
      this.#services.push({ id, started: run })
      started.push(run)
    }
    return Promise.all(started).then(() => undefined)
  }

  /**
   * What a portal's service left it reporting (#206): failing when its start threw, needs setup
   * while it waits for the home's own switch; null when it runs, or the portal has none.
   */
  serviceStatus(id: string): PortalStatus | null {
    return this.#serviceStates.get(id) ?? null
  }

  /**
   * Stops every service core started, together, and waits `limitMs` at most (ADR-0034: core's
   * stop awaits this before closing the database). A start still running gets the abort, and
   * its handle's `stop()` still runs once it returns one, after this has given up waiting. A
   * `stop()` that throws is logged with the error's name; this never rejects.
   */
  async stopServices(limitMs = SERVICE_STOP_TIMEOUT_MS): Promise<void> {
    this.#servicesStopping.abort(new Error('core is stopping'))
    const services = this.#services
    this.#services = []
    if (services.length === 0) return
    const pending = new Set(services.map((s) => s.id))
    const stops = services.map(async ({ id, started }) => {
      const handle = await started
      try {
        await handle?.stop()
      } catch (err) {
        const error = err instanceof Error ? err.name : typeof err
        this.#log.warn({ plugin: id, error }, 'portal service failed to stop')
      }
      pending.delete(id)
    })
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.all(stops),
      new Promise((resolve) => {
        timer = setTimeout(resolve, limitMs)
      }),
    ])
    clearTimeout(timer)
    if (pending.size > 0) {
      this.#log.warn({ plugins: [...pending], limitMs }, 'portal services did not stop in time')
    }
  }

  /** Aborts every running action and handed-over work; core is shutting down. */
  stop(): void {
    this.#stopping.abort(new Error('core is stopping'))
  }
}
