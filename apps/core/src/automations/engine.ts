// The automations engine (#109): trigger → conditions → actions, run by core with no AI.
//
// - Event triggers come through #156's delivery: one core-side subscriber per topic the running
//   automations trigger on, and nothing else. Its callback only starts runs, so a slow run never
//   holds the topic's queue.
// - Schedule, `at` and sun triggers are checked by the `core.automations` job every minute. A
//   time missed by more than two minutes (the PC slept) is skipped, as the scheduler does.
// - One run per automation at a time: a trigger during a run is skipped and counted.
// - Calls go through PluginHost.call() with caller `automation` and the event's cause, so the
//   target's ctx.ai refuses and every write is audited. The engine itself never calls AI.
// - Latest values live in memory, for the topics the running automations' conditions read and
//   trigger on (the dry run's latest event), seeded from the bus's retained events.
//
// Rows are read again on every tick and after every change through the API, so `cli
// automations` reaches a running core within a minute. Each is checked again before it runs.
// Logs carry automation ids, topics, action names and error codes, never a payload or an input.
//
// Safety (#158), none of which a spec or a row can switch off:
// - Loop guard: an event whose chain already passed through the automation, or a run that would
//   be MAX_DEPTH deep, stops with a `loop` run row and one warning. Three in an hour switch the
//   automation off (written to its row) and raise `core.automationStopped`.
// - Rate limits: the spec's cooldown and runs per hour (clamped to their ranges at load), and at
//   most MAX_CALLS_PER_MINUTE actions a minute for all automations together. Skips are counters
//   on the automation's row, written each tick, never run rows.
// - The run log (`automation_runs`): one row per run, written after it, metadata only. A failed
//   write is logged and the run's result stands.
// - The dry run: the same checks and readings as a run, with nothing called, sent or stored.
//
// Waits (ADR-0068 decision 5): a run that reaches a `wait` parks in `automation_waits`, at most
// one per automation, with its cause and the steps done so far, never a payload, an input or a
// param's value. The tick carries on each whose minutes came; the awaited event (followed like a
// trigger's topic while a run waits for it) carries it on or stops it. A new run of the same
// automation ends the parked one; switching it off, changing or removing it ends it too. A run
// counts once against its hourly limit and cooldown, when it starts; each stretch of actions
// counts against the global limit when it runs, and every resumed call is checked again. The
// run-log row is written when the run ends, with the time it started.
import { createHash, randomUUID } from 'node:crypto'
import {
  AutomationSpec,
  clamp,
  COOLDOWN_SECONDS,
  defineAlert,
  MAX_RUNS_PER_HOUR,
  MAX_WAIT_MINUTES,
  ownerOf,
  paramValue as paramSchema,
  type AutomationSpec as Spec,
  type May,
  type OwnerProfile,
} from '@silas/sdk'
import { z } from 'zod'
import type { AlertService } from '../alerts/service.ts'
import type { CallAudit } from '../plugins/audit.ts'
import type { Db } from '../db/client.ts'
import type { AutomationRunAction } from '../db/schema/core.ts'
import type { BusEvent, EventBus } from '../events/bus.ts'
import { deeper, freshCause, MAX_DEPTH, type Cause } from '../events/cause.ts'
import { ALERT_ANSWERED } from '../events/core-events.ts'
import { targetsFor } from '../catalog/targets.ts'
import type { Delivery } from '../events/delivery.ts'
import { LATE_AFTER_MS } from '../jobs/scheduler.ts'
import type { Logger } from '../log.ts'
import type { NudgeEngine } from '../nudges/engine.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { PluginRegistry } from '../plugins/registry.ts'
import { dayKey } from '../time.ts'
import {
  AutomationError,
  effectiveParams,
  fillInput,
  foreignNudges,
  keptParams,
  loopWarnings,
  refusedAction,
  refusedCheck,
  specProblems,
  type Targets,
} from './checks.ts'
import {
  AutomationStore,
  noSkips,
  SKIP_REASONS,
  type AutomationRow,
  type AutomationSource,
  type RunOutcome,
  type RunRow,
  type SkipReason,
  type Skips,
  type TriggerKind,
  type WaitOutcome,
  type WaitRow,
} from './store.ts'
import { sunTimesOn } from './sun.ts'
import { availability, summarize, type Availability } from './summary.ts'
import {
  conditionsHold,
  isCheck,
  matchHolds,
  nextTime,
  NO_EVENT_YET,
  readCheck,
  readCondition,
  type CheckAnswer,
  type CheckCondition,
  type Latest,
  type Situation,
} from './when.ts'

/** The most actions all automations together may run in a minute (#158): not in any spec. */
export const MAX_CALLS_PER_MINUTE = 30
/** How long a portal has to answer a check (ADR-0088); past it the check is false. */
export const CHECK_TIMEOUT_MS = 2_000
/** How often in a minute one automation may ask its checks (ADR-0088): not in any spec. */
export const MAX_CHECK_ROUNDS_PER_MINUTE = 12
/** The caller a dry run asks an unsaved spec's checks as: no automation has this id. */
const DRY_RUN_CALLER = 'core.dryRun'
/** A check read for a time trigger's dry run: its portal answers for now, not for that time. */
export const CHECK_AS_OF_NOW = 'as its portal answers now'

/** Why a check has no answer, by the host's error, in the owner's words; the rest couldn't answer. */
const CHECK_WHY: Readonly<Record<string, string>> = {
  unknown_action: 'no such check runs here',
  portal_off: 'its portal is off',
  not_allowed: "the owner's settings refuse it",
  needs_ok: "the owner's settings refuse it",
  invalid_input: "its input doesn't fit",
  timeout: 'its portal took too long',
  aborted: 'its portal took too long',
  not_here: 'no core is running here to ask it',
}
/** Loop stops in an hour that switch an automation off (#158). */
export const LOOP_STRIKES = 3

/** What a `nudge` action (#525) needs of the nudge engine. */
export type AutomationNudges = Pick<NudgeEngine, 'startRun' | 'switchedOn'>

/**
 * The nudge action's outcomes that fail the run: a nudge that is off, unknown here, or refused.
 * `running`, `ended` and `dodged` don't: the day's run is already there.
 */
const NUDGE_FAILS: ReadonlySet<string> = new Set(['nudge_off', 'nudge_unknown', 'nudge_failed'])

/** An action as the run log names it: the call's or the nudge's name, "wait" or "alert". */
const actionName = (a: Spec['actions'][number]): string =>
  'call' in a ? a.call : 'nudge' in a ? a.nudge.name : 'wait' in a ? 'wait' : 'alert'
const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000

type WaitAction = Extract<Spec['actions'][number], { wait: unknown }>['wait']

/** The wait at `step` of a spec, or undefined when that step isn't one. */
const waitAt = (spec: Spec, step: number): WaitAction | undefined => {
  const a = spec.actions[step]
  return a !== undefined && 'wait' in a ? a.wait : undefined
}

/** A wait's minutes as a run parks for them: whole, from 1 to MAX_WAIT_MINUTES. */
const minutesOf = (wait: WaitAction): number => clamp(Math.trunc(wait.minutes), 1, MAX_WAIT_MINUTES)

/**
 * How a run read back after a restart ends its wait when its turn comes (ADR-0068). Only a run
 * put off by the global limit can have come by its event, and its row has no word for that: a
 * put-off drops the topic and keeps the time its turn came, which is before its minutes ended
 * when its event came, and at or after them when its time did. A one-minute wait's event still
 * reads as its time, since the store reads no resume back earlier than a minute after the park.
 */
const cameOf = (
  w: Pick<WaitRow, 'topic' | 'parkedAt' | 'resumeAt'>,
  wait: WaitAction | undefined,
): 'time' | 'event' =>
  w.topic === null &&
  wait?.until !== undefined &&
  w.resumeAt < w.parkedAt + minutesOf(wait) * MINUTE_MS
    ? 'event'
    : 'time'

/**
 * The actions from `from` to the next wait or the end: what one stretch of a run counts against
 * the global limit of actions a minute when it runs.
 */
function stretch(spec: Spec, from: number): number {
  let n = 0
  for (const a of spec.actions.slice(from)) {
    if ('wait' in a) break
    n++
  }
  return n
}

/** A run between its start and its run-log row. */
interface RunState {
  /** When it started: its run-log row's time. */
  startedAt: Date
  trigger: TriggerKind
  topic: string | null
  cause: Cause
  /** The steps done so far, as the run log keeps them. */
  done: AutomationRunAction[]
}

/** A run parked at a wait (ADR-0068), as the engine holds its `automation_waits` row. */
interface Parked {
  /** Its row's id. */
  row: number
  id: string
  n: number
  /** The automation row's `updatedAt` when it parked, and (in memory only) its spec and params. */
  mark: string
  shape: string
  step: number
  /** Epoch ms. */
  parkedAt: number
  resumeAt: number
  /** The awaited topic, aliases resolved; null for a plain wait or once put off. */
  topic: string | null
  /** How its wait ends when its turn comes: `event` for one put off by the global limit. */
  came: 'time' | 'event'
  run: RunState
}

/** What a parked run is checked against: its row's spec and params, never stored. */
const shapeOf = (row: Pick<AutomationRow, 'spec' | 'params'>): string =>
  JSON.stringify([row.spec, row.params])

/**
 * Tells the owner an automation was switched off for looping (#158), keyed by its id. The text
 * names it by its title only: never a payload or an input.
 */
export const AUTOMATION_STOPPED = defineAlert({
  name: 'core.automationStopped',
  title: 'Automation switched off',
  description: 'An automation kept triggering itself, so core switched it off.',
  options: z.object({}),
  defaultOn: true,
  onButton: () => ({ text: 'OK.', resolve: true }),
})

/** The kind of trigger a spec has, as the run log names it. */
export function triggerKind(t: Spec['trigger']): TriggerKind {
  if ('event' in t) return 'event'
  if ('schedule' in t) return 'schedule'
  if ('at' in t) return 'at'
  if ('sun' in t) return 'sun'
  return 'answer'
}

/** What the dry run (#158) answers. Values are for the admin only: never logged or stored. */
export interface DryRun {
  /** Null for an unsaved spec. */
  id: string | null
  on: boolean
  /** Why it can't run at all here, each naming its field. */
  problems: string[]
  trigger: {
    kind: TriggerKind
    topic?: string
    /** For event and answer triggers: the payload looked at, and where it came from. */
    payload?: { from: 'sample' | 'latest' | 'none'; value?: unknown; matches: boolean }
    /** For time triggers: the next time it fires, or null. */
    next?: string | null
    sun: { sunrise: string | null; sunset: string | null } | 'no location set'
  }
  conditions: {
    at: string
    holds: boolean
    value?: unknown
    ageSeconds?: number
    why?: string
  }[]
  limits: {
    cooldownSeconds: number
    cooldownLeftSeconds: number
    maxRunsPerHour: number
    runsThisHour: number
    callsThisMinute: number
    maxCallsPerMinute: number
  }
  actions: (
    | {
        at: string
        call: string
        /** With params filled in; null while a param still has no value. */
        input: Record<string, unknown> | null
        fits: boolean
        issues: string[]
        loaded: boolean
        automatable: boolean
      }
    | { at: string; alert: string }
    /** A nudge to start (#525): whether a running portal declares it, and whether it is on. */
    | { at: string; nudge: string; known: boolean; on: boolean }
    /** A wait (ADR-0068): its minutes, and the topic it waits for and what that event does. */
    | { at: string; wait: { minutes: number; until?: string; onEvent?: 'continue' | 'stop' } }
  )[]
  /**
   * `checks: 'unasked'` when the spec has checks (ADR-0088) and no portal was asked: `fires` and
   * `reason` then say what everything else allows, and each check reads false, not asked.
   */
  verdict: { fires: boolean; reason?: string; checks?: 'unasked'; warnings: string[] }
}

/**
 * The alert an automation's `alert` action raises, keyed by the automation's id. Its text is the
 * spec's own, fixed: never a payload's values.
 */
export const AUTOMATION_ALERT = defineAlert({
  name: 'core.automation',
  title: 'Automation',
  description: "An automation's own alert, with the text the automation was given.",
  options: z.object({}),
  defaultOn: true,
  onButton: () => ({ text: 'OK.', resolve: true }),
})

/** An owner-made automation's name after "core.". */
export const OWNER_SLUG = /^[a-z][a-zA-Z0-9_]{0,58}$/

/** How long the event subscriber's callback may take: it only starts runs. */
const SUBSCRIBER_TIMEOUT_MS = 5_000

/**
 * Where the owner's OK stands (ADR-0082): `held` while its stamp matches the spec and the values
 * that apply now, `lapsed` once either changed, `none` when it was never given or was taken away.
 */
export type OkState = 'held' | 'lapsed' | 'none'

/** The two presses that give the OK (ADR-0082 point 3): the desktop list's Save, the hub's switch. */
export type OkDoor = 'desktop' | 'hub'

/** The audit row's action for the OK's giving and taking away (ADR-0082 point 8): ids only. */
export const OK_AUDIT_ACTION = 'core.automationOk'

/** JSON with every object's keys sorted, so the same spec and values always read the same. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>
    const keys = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`
  }
  return v === undefined ? 'null' : JSON.stringify(v)
}

/**
 * What the owner's OK covers (ADR-0082 decision 1): a hash of the spec, of the param values that
 * apply and of its calls whose `may` is `ask` (sorted), computed by core, never taken from a
 * request. So the OK lapses when the owner later sets one of its `auto` calls to `ask`.
 */
export const okStamp = (
  spec: Spec,
  values: Record<string, unknown>,
  asks: readonly string[],
): string =>
  createHash('sha256')
    .update(stable({ spec, values, asks: [...asks].sort() }))
    .digest('hex')

/** One automation as the API and `cli automations list` show it. */
export interface AutomationView {
  /** The short number for Telegram buttons (#159). */
  n: number
  id: string
  owner: string
  source: AutomationSource
  title: string
  description: string
  /** Null when the stored spec no longer parses. */
  spec: Spec | null
  /** The owner's own values. */
  params: Record<string, unknown>
  /** The values that apply: the owner's that fit, else the defaults. */
  values: Record<string, unknown>
  on: boolean
  /** A default its portal no longer ships. */
  gone: boolean
  lastFiredAt: string | null
  /** Why it can't run now (fields named), or none. */
  problems: string[]
  running: boolean
  /** Triggers skipped, by reason (#158), with the last one's time and reason. */
  skips: Skips
  lastSkipAt: string | null
  lastSkipReason: SkipReason | null
  /** Things to know that don't stop a save, such as a call that may trigger itself (#158). */
  warnings: string[]
  /** One deterministic line from the spec and the contracts, no values (#159). */
  summary: string
  /** Whether it can run here; a switch on is refused while it can't (#159). */
  available: boolean
  /** Why it can't run, in words the hub and Telegram both show; null when it can. */
  reason: string | null
  /** The newest run-log row's time and outcome, or null. */
  lastRun: { at: string; outcome: RunOutcome } | null
  /**
   * Each choice param's `from` action, only when core checked it is loaded, automatable and
   * read-only with no input, so a door asking it for the choices changes nothing.
   */
  choicesFrom: Record<string, string>
  /** The owner's OK for its own calls (ADR-0082). */
  ok: OkState
  /** The actions its calls name whose `may` is `ask` now: what the OK lets it do by itself. */
  asks: string[]
}

/** What core needs of a row to say whether it can run (#159). */
type Placed = Pick<AutomationRow, 'spec' | 'params' | 'owner' | 'gone'>

/** A change to an automation. Spec, title and description are only for the owner's own. */
export interface AutomationPatch {
  title?: string
  description?: string
  spec?: unknown
  /** Params to set; null clears one (it falls back to its default). */
  params?: Record<string, unknown>
  on?: boolean
}

interface Live {
  row: AutomationRow
  spec: Spec
  values: Record<string, unknown>
}

export class NotFound extends Error {
  override name = 'NotFound'
}
/** A change the automation's kind doesn't allow, such as deleting a default. */
export class NotAllowed extends Error {
  override name = 'NotAllowed'
}

export class AutomationEngine {
  readonly #store: AutomationStore
  readonly #registry: PluginRegistry
  readonly #host: Pick<PluginHost, 'call'>
  readonly #nudges: () => AutomationNudges | undefined
  readonly #alerts: AlertService
  readonly #bus: EventBus
  readonly #profile: () => OwnerProfile
  readonly #log: Logger
  readonly #now: () => Date
  readonly #mayFor: ((action: string) => Promise<May>) | null
  readonly #audit: Pick<CallAudit, 'record'> | null
  /**
   * Each stretch of a run that is going, by its own key: its automation and the OK stamp of the
   * spec and values it runs with (ADR-0082). Kept in memory only, and gone when it ends or parks.
   */
  readonly #runStamps = new Map<string, { id: string; stamp: string }>()
  readonly #stop = new AbortController()
  #delivery: Delivery | null = null
  /** Runnable automations by id, from the last reload. */
  #live = new Map<string, Live>()
  /** Problems seen per id, so each is logged once until it changes. */
  readonly #warned = new Map<string, string>()
  /** Until when (epoch ms) each runnable time trigger has been looked at. */
  readonly #covered = new Map<string, number>()
  readonly #running = new Set<string>()
  readonly #runs = new Set<Promise<void>>()
  /** Skips not yet added to their rows, written on each tick (#158). */
  readonly #skips = new Map<string, { skips: Skips; at: Date; reason: SkipReason }>()
  /** When each automation's runs in the last hour started (epoch ms), seeded from the run log. */
  readonly #recent = new Map<string, number[]>()
  /** When each automation's loop stops in the last hour were (epoch ms). */
  readonly #loops = new Map<string, number[]>()
  /** The ids whose last hour was read from the run log. */
  readonly #seededRuns = new Set<string>()
  /** The ids a switch-off for looping is being written for, and when one was last tried. */
  readonly #switching = new Set<string>()
  readonly #switchTriedAt = new Map<string, number>()
  /** When the actions of the last minute were reserved, for all automations (epoch ms). */
  #calls: number[] = []
  #globalWarnAt = -Infinity
  #globalSkipped = 0
  /** When each automation asked its checks in the last minute (epoch ms, ADR-0088). */
  readonly #asked = new Map<string, number[]>()
  #askWarnAt = -Infinity
  /** The run parked at a wait, per automation id (ADR-0068): at most one each. */
  readonly #parked = new Map<string, Parked>()
  #putOffWarnAt = -Infinity
  readonly #latest = new Map<string, Latest>()
  readonly #triggerSubs = new Map<string, () => void>()
  #latestSub: { topics: string; stop: () => void } | null = null
  #stopDrops: (() => void) | null = null
  #started = false
  /** Whether the first reload after start has seeded the time triggers. */
  #seeded = false

  constructor(deps: {
    db: Db
    registry: PluginRegistry
    host: Pick<PluginHost, 'call'>
    /** The nudge engine (#525), made after this one; a `nudge` action fails without it. */
    nudges?: () => AutomationNudges | undefined
    alerts: AlertService
    bus: EventBus
    profile: () => OwnerProfile
    log: Logger
    now?: () => Date
    /** An action's `may` now, for a view's `asks` (ADR-0082); none read without it. */
    mayFor?: (action: string) => Promise<May>
    /** Where the OK's giving and taking away are audited (#157); nowhere without it. */
    audit?: Pick<CallAudit, 'record'>
  }) {
    this.#mayFor = deps.mayFor ?? null
    this.#audit = deps.audit ?? null
    this.#store = new AutomationStore(deps.db)
    this.#registry = deps.registry
    this.#host = deps.host
    this.#nudges = deps.nudges ?? (() => undefined)
    this.#alerts = deps.alerts
    this.#bus = deps.bus
    this.#profile = deps.profile
    this.#log = deps.log.child({ component: 'automations' })
    this.#now = deps.now ?? (() => new Date())
    this.targets = targetsFor(deps.registry, deps.alerts)
  }

  /** What a spec may name here: the running portals' and core's (the catalog's too, #291). */
  readonly targets: Targets

  /** Upserts the portals' defaults, then starts delivering events and checking times. */
  async start(delivery: Delivery): Promise<void> {
    this.#delivery = delivery
    // A topic dropped from the bus (ADR-0036 decision 4) goes from the conditions' copy too.
    this.#stopDrops = this.#bus.onDrop((topic) => {
      this.#latest.delete(topic)
    })
    await this.#upsertDefaults(this.#now())
    this.#started = true
    await this.#loadParked()
    await this.reload()
  }

  /**
   * The runs parked before a restart (ADR-0068). The next reload keeps each whose automation is
   * still on and unchanged and ends the rest; one whose time passed carries on at the first tick.
   * An event that came while core was down is missed. A failed read leaves them in the table for
   * the next start.
   */
  async #loadParked(): Promise<void> {
    let waits
    let rows
    try {
      ;[waits, rows] = await Promise.all([this.#store.waits(), this.#store.list()])
    } catch (err) {
      this.#log.warn({ error: (err as Error).name }, "couldn't read the parked automation runs")
      return
    }
    const byN = new Map(rows.map((r) => [r.n, r]))
    for (const w of waits) {
      const row = byN.get(w.automation)
      if (row === undefined || this.#parked.has(row.id)) {
        // Its automation is gone (or a second row slipped in): nothing to carry on or log.
        await this.#unpark(w.id, String(w.automation))
        continue
      }
      this.#parked.set(row.id, {
        row: w.id,
        id: row.id,
        n: row.n,
        mark: w.automationAt,
        shape: shapeOf(row),
        step: w.step,
        parkedAt: w.parkedAt,
        resumeAt: w.resumeAt,
        topic: w.topic,
        came: cameOf(w, row.spec === null ? undefined : waitAt(row.spec, w.step)),
        run: {
          startedAt: w.startedAt,
          trigger: w.trigger,
          topic: w.triggerTopic,
          cause: w.cause,
          done: w.done,
        },
      })
    }
  }

  /**
   * Code owns a default's spec; the owner's switch and params are kept. A param value that no
   * longer fits falls back to its default; a required one left with no value switches it off.
   * A default its running portal no longer ships is kept, off, and marked gone. Each row is one
   * write, so a failure leaves it as it was and the next start tries again.
   */
  async #upsertDefaults(now: Date): Promise<void> {
    const rows = new Map((await this.#store.list()).map((r) => [r.id, r]))
    const shipped = new Set<string>()
    for (const { pluginId, def } of this.#registry.automations) {
      shipped.add(def.id)
      const row = rows.get(def.id)
      const { missing } = effectiveParams(def.spec, row?.params ?? {})
      const problems = [
        ...specProblems(def.spec, effectiveParams(def.spec, {}).values, this.targets),
        ...foreignNudges(def.spec, pluginId),
      ]
      if (problems.length > 0) {
        this.#log.warn({ automation: def.id, problems }, 'a default automation can not run here')
      }
      if (row === undefined) {
        await this.#store.insert({
          id: def.id,
          owner: pluginId,
          source: 'default',
          title: def.title,
          description: def.description,
          spec: def.spec,
          params: {},
          on: false,
          at: now,
        })
        continue
      }
      if (row.source !== 'default' || row.owner !== pluginId) {
        this.#log.warn({ automation: def.id }, 'a default automation clashes with a stored one')
        continue
      }
      const params = keptParams(def.spec, row.params)
      const dropped = Object.keys(row.params).filter((k) => !(k in params))
      if (dropped.length > 0) {
        this.#log.info(
          { automation: def.id, params: dropped },
          'automation params no longer fit; their defaults apply',
        )
      }
      const on = row.on && missing.length === 0
      if (row.on && !on) {
        this.#log.warn(
          { automation: def.id, params: missing },
          'automation switched off: a required param has no value',
        )
      }
      const changed =
        JSON.stringify([row.spec, row.params, row.title, row.description, row.on, row.gone]) !==
        JSON.stringify([def.spec, params, def.title, def.description, on, false])
      if (changed) {
        await this.#store.update(
          def.id,
          {
            spec: def.spec,
            params,
            title: def.title,
            description: def.description,
            on,
            gone: false,
          },
          now,
        )
      }
    }
    const running = new Set(this.#registry.plugins.map((p) => p.manifest.id))
    for (const row of rows.values()) {
      if (row.source !== 'default' || row.gone || shipped.has(row.id)) continue
      if (!running.has(row.owner)) continue // its portal is off here, not gone
      await this.#store.update(row.id, { on: false, gone: true }, now)
      this.#log.info({ automation: row.id }, 'a default automation is gone from code; kept, off')
    }
  }

  /** Why a stored automation can't run now, or none. */
  #problems(row: Pick<AutomationRow, 'spec' | 'params' | 'owner'>): {
    spec: Spec | null
    values: Record<string, unknown>
    problems: string[]
  } {
    if (row.spec === null) return { spec: null, values: {}, problems: ['spec: no longer valid'] }
    const { values, missing } = effectiveParams(row.spec, row.params)
    const problems = missing.map((m) => `params.${m}: required, and it has no value`)
    const portal =
      row.owner === 'core' || this.#registry.plugins.some((p) => p.manifest.id === row.owner)
    if (!portal) problems.push(`owner: the "${row.owner}" portal is off`)
    problems.push(...specProblems(row.spec, values, this.targets))
    problems.push(...foreignNudges(row.spec, row.owner))
    return { spec: row.spec, values, problems }
  }

  /** Reads every row again, checks the ones switched on, and follows their topics. */
  async reload(now = this.#now()): Promise<void> {
    if (!this.#started) return
    const live = new Map<string, Live>()
    const rows = await this.#store.list()
    for (const row of rows) {
      if (!row.on || row.gone) {
        this.#warned.delete(row.id)
        continue
      }
      const { spec, values, problems } = this.#problems(row)
      if (spec === null || problems.length > 0) {
        const said = problems.join('; ')
        if (this.#warned.get(row.id) !== said) {
          this.#warned.set(row.id, said)
          this.#log.warn({ automation: row.id, problems }, 'automation is on but can not run')
        }
        continue
      }
      this.#warned.delete(row.id)
      live.set(row.id, { row, spec, values })
      if (!this.#seededRuns.has(row.id)) await this.#seedRuns(row, now)
    }
    this.#live = live
    for (const id of this.#covered.keys()) if (!live.has(id)) this.#covered.delete(id)
    for (const id of this.#asked.keys()) if (!live.has(id)) this.#asked.delete(id)
    for (const [id, { row }] of live) {
      if (this.#covered.has(id)) continue
      // At start, a time trigger counts from its last run, so a time due in the two minutes
      // core was down still fires; one switched on later counts from now.
      const last = this.#seeded ? NaN : Date.parse(row.lastFiredAt ?? '')
      const since = Number.isNaN(last)
        ? now.getTime()
        : Math.max(last, now.getTime() - LATE_AFTER_MS)
      this.#covered.set(id, Math.min(since, now.getTime()))
    }
    this.#seeded = true
    this.#sweepParked(new Map(rows.map((r) => [r.id, r])), now)
    this.#follow()
  }

  /**
   * Ends each parked run whose automation can't carry it on any more (ADR-0068): removed, off,
   * gone, unable to run here, or changed since it parked (its row's time, or its spec and params),
   * or whose step is no longer a wait. A removed automation's run gets no run-log row.
   */
  #sweepParked(rows: ReadonlyMap<string, AutomationRow>, now: Date): void {
    for (const p of [...this.#parked.values()]) {
      const row = rows.get(p.id)
      const live = this.#live.get(p.id)
      const wait = live === undefined ? undefined : waitAt(live.spec, p.step)
      if (row !== undefined && live !== undefined && wait !== undefined && this.#same(p, row)) {
        // The topic is the spec's, resolved again; one put off waits for nothing.
        if (p.topic !== null) {
          p.topic = wait.until === undefined ? null : this.#registry.resolveTopic(wait.until.event)
        }
        continue
      }
      this.#parked.delete(p.id)
      this.#track(this.#finish(p, 'ended', now, row !== undefined), p.id)
    }
  }

  /** Whether the automation is as it was when the run parked. */
  #same(p: Parked, row: AutomationRow): boolean {
    return row.updatedAt === p.mark && shapeOf(row) === p.shape
  }

  /**
   * The last hour's runs and loop stops from the run log, so a restart doesn't reset the hourly
   * limit or the three strikes. A failed read starts from none and is tried again next reload.
   */
  async #seedRuns(row: AutomationRow, now: Date): Promise<void> {
    const since = new Date(now.getTime() - HOUR_MS)
    try {
      const [ran, loops] = await Promise.all([
        this.#store.runTimes(row.n, since, 'ran'),
        this.#store.runTimes(row.n, since, 'loop'),
      ])
      // Merged with what this engine counted meanwhile; the same start is in both at most once.
      const merge = (stored: number[], kept: number[] | undefined) =>
        [...new Set([...stored, ...(kept ?? [])])].sort((a, b) => a - b)
      this.#recent.set(row.id, merge(ran, this.#recent.get(row.id)))
      this.#loops.set(row.id, merge(loops, this.#loops.get(row.id)))
      this.#seededRuns.add(row.id)
    } catch (err) {
      this.#log.warn(
        { automation: row.id, error: (err as Error).name },
        "couldn't read an automation's recent runs",
      )
    }
  }

  /** The automation's run starts in the hour before `now`. */
  #recentRuns(id: string, now: Date): number[] {
    let list = this.#recent.get(id)
    if (list === undefined) {
      list = []
      this.#recent.set(id, list)
    }
    return within(list, now, HOUR_MS)
  }

  /**
   * Subscribes to exactly the topics the runnable automations trigger on and read. A trigger's
   * topic is kept as latest too, so the dry run sees the last event of a topic that isn't retained.
   */
  #follow(): void {
    const delivery = this.#delivery
    if (delivery === null || this.#stop.signal.aborted) return
    const triggers = new Set<string>()
    const reads = new Set<string>()
    for (const { spec } of this.#live.values()) {
      const t = spec.trigger
      if ('event' in t) triggers.add(this.#registry.resolveTopic(t.event))
      if ('answer' in t) triggers.add(ALERT_ANSWERED.topic)
      for (const c of spec.conditions) {
        if ('latest' in c) reads.add(this.#registry.resolveTopic(c.latest))
      }
    }
    for (const topic of triggers) reads.add(topic)
    // A parked run's awaited topic is delivered like a trigger's while it waits (ADR-0068).
    for (const p of this.#parked.values()) if (p.topic !== null) triggers.add(p.topic)
    for (const [topic, stop] of this.#triggerSubs) {
      if (triggers.has(topic)) continue
      stop()
      this.#triggerSubs.delete(topic)
    }
    for (const topic of triggers) {
      if (this.#triggerSubs.has(topic)) continue
      this.#triggerSubs.set(
        topic,
        delivery.subscribe({
          owner: 'core',
          name: `automations:${topic}`,
          topics: [topic],
          timeoutMs: SUBSCRIBER_TIMEOUT_MS,
          run: (event) => {
            this.#onEvent(event)
            return Promise.resolve()
          },
        }),
      )
    }
    const key = [...reads].sort().join(',')
    if (this.#latestSub?.topics === key) return
    this.#latestSub?.stop()
    this.#latestSub = null
    for (const topic of this.#latest.keys()) if (!reads.has(topic)) this.#latest.delete(topic)
    if (reads.size === 0) return
    const keep = (e: BusEvent) => {
      this.#latest.set(e.topic, { payload: e.payload, at: Date.parse(e.at) })
    }
    for (const e of this.#bus.retainedFor([...reads])) {
      if (!this.#latest.has(e.topic)) keep(e)
    }
    this.#latestSub = { topics: key, stop: this.#bus.subscribe([...reads], keep) }
  }

  /**
   * An event one of the runnable automations triggers on, or a parked run waits for. Triggers
   * come first, so a new run ends its automation's parked one before that one could hear it.
   */
  #onEvent(event: BusEvent): void {
    const now = this.#now()
    for (const live of this.#live.values()) {
      const t = live.spec.trigger
      const hit =
        ('event' in t && this.#registry.resolveTopic(t.event) === event.topic) ||
        ('answer' in t && event.topic === ALERT_ANSWERED.topic && answers(t.answer, event.payload))
      if (hit) this.#fire(live, now, event)
    }
    for (const p of [...this.#parked.values()]) {
      if (p.topic !== event.topic) continue
      const live = this.#live.get(p.id)
      const wait = live === undefined ? undefined : waitAt(live.spec, p.step)
      const until = wait?.until
      if (live === undefined || wait === undefined || until === undefined) continue
      // The event counts when its payload fits its contract and every match holds.
      const contract = this.targets.event(until.event)
      if (contract?.payload.safeParse(event.payload).success !== true) continue
      const matches = until.payload ?? []
      if (!matches.every((m) => matchHolds(m, event.payload, live.values))) continue
      if (wait.onEvent === 'stop') {
        this.#parked.delete(p.id)
        this.#follow()
        this.#track(this.#finish(p, 'stopped', now, true), p.id)
      } else {
        this.#resume(p, 'event', now)
      }
    }
  }

  /**
   * The `core.automations` job, every minute: reloads, then fires each time trigger whose time
   * came since it was last looked at, unless that time was missed by more than two minutes.
   */
  async tick(now = this.#now()): Promise<void> {
    if (!this.#started || this.#stop.signal.aborted) return
    await this.flushSkips(now)
    await this.reload(now)
    // Parked runs whose minutes came (or that were put off) carry on before new runs start.
    for (const p of [...this.#parked.values()]) {
      if (p.resumeAt <= now.getTime()) this.#resume(p, p.came, now)
    }
    const { timeZone, location } = this.#profile()
    for (const live of this.#live.values()) {
      const covered = this.#covered.get(live.row.id)
      if (covered === undefined) continue
      const due = nextTime(live.spec.trigger, live.values, new Date(covered), timeZone, location)
      if (due === null || due.getTime() > now.getTime()) continue
      this.#covered.set(live.row.id, now.getTime())
      if (now.getTime() - due.getTime() > LATE_AFTER_MS) {
        this.#log.info(
          { automation: live.row.id, missed: due.toISOString() },
          'missed automation time skipped',
        )
        continue
      }
      this.#fire(live, now)
    }
  }

  /**
   * Starts a run, unless the loop guard stops it or a skip applies (#158): its conditions are
   * false, it is inside its cooldown or over its hourly limit, all automations are over theirs,
   * or a run is going. The loop guard comes first and reads only the cause, which the engine
   * makes: no spec, param or row can switch it off.
   */
  #fire(live: Live, now: Date, event?: BusEvent): void {
    const { id } = live.row
    if (this.#stop.signal.aborted) return
    const step = `automation:${id}`
    const trigger = triggerKind(live.spec.trigger)
    // Conditions first: a trigger that wouldn't run anyway (its own change made the condition
    // false) is a skip, not a loop.
    const { timeZone, location } = this.#profile()
    const holds = conditionsHold(live.spec, {
      now,
      timeZone,
      location,
      values: live.values,
      ...(event === undefined ? {} : { payload: event.payload }),
      latest: (topic) => this.#latest.get(this.#registry.resolveTopic(topic)),
    })
    if (!holds) {
      this.#skip(id, 'condition', now)
      return
    }
    let cause: Cause
    if (event === undefined) {
      cause = freshCause('automation')
    } else {
      const from = event.cause ?? freshCause('job')
      cause = deeper(from, step)
      if (from.chain.includes(step) || cause.depth >= MAX_DEPTH) {
        this.#loopStop(live, now, { trigger, topic: event.topic, cause })
        return
      }
    }
    if (this.#running.has(id)) {
      this.#skip(id, 'running', now)
      return
    }
    const at = { trigger, topic: event?.topic ?? null }
    const checks = live.spec.conditions.filter(isCheck)
    if (checks.length === 0) {
      this.#begin(live, now, cause, at)
      return
    }
    // Checks come last (ADR-0088): a portal is asked only for a trigger that would run otherwise,
    // and by one automation only so often. Asking takes a moment, so the automation counts as
    // running meanwhile, and the limits are read again before its run starts.
    const limited = this.#limited(live, now)
    if (limited !== null) {
      this.#skip(id, limited, now)
      return
    }
    let asked = this.#asked.get(id)
    if (asked === undefined) {
      asked = []
      this.#asked.set(id, asked)
    }
    if (within(asked, now, MINUTE_MS).length >= MAX_CHECK_ROUNDS_PER_MINUTE) {
      if (now.getTime() - this.#askWarnAt >= MINUTE_MS) {
        this.#askWarnAt = now.getTime()
        this.#log.warn(
          { automation: id, max: MAX_CHECK_ROUNDS_PER_MINUTE },
          'an automation asked its checks too often in a minute; triggers skipped',
        )
      }
      // Not asked, so not known to hold: false, like any other doubt.
      this.#skip(id, 'condition', now)
      return
    }
    asked.push(now.getTime())
    this.#running.add(id)
    this.#track(this.#askThenBegin(live, checks, now, cause, at), id)
  }

  /**
   * The limit a run starting at `now` would pass (#158), or null: its cooldown, its hour, or all
   * automations' minute. Reserves nothing.
   */
  #limited(live: Live, now: Date): SkipReason | null {
    const { id } = live.row
    const limits = this.#limits(live.spec, now, this.#recentRuns(id, now), live.row.lastFiredAt)
    if (limits.cooldownLeftSeconds > 0) return 'cooldown'
    if (limits.runsThisHour >= limits.maxRunsPerHour) return 'hourly'
    // Only the actions before the first wait run now; the rest count when they run (ADR-0068).
    if (limits.callsThisMinute + stretch(live.spec, 0) <= MAX_CALLS_PER_MINUTE) return null
    this.#globalSkipped++
    if (now.getTime() - this.#globalWarnAt >= MINUTE_MS) {
      this.#globalWarnAt = now.getTime()
      this.#log.warn(
        { skipped: this.#globalSkipped, max: MAX_CALLS_PER_MINUTE },
        'automations over their limit of actions a minute; runs skipped',
      )
      this.#globalSkipped = 0
    }
    return 'global'
  }

  /** Starts the run of a trigger whose conditions hold, unless a limit skips it (#158). */
  #begin(
    live: Live,
    now: Date,
    cause: Cause,
    at: { trigger: TriggerKind; topic: string | null },
  ): void {
    const { id } = live.row
    const limited = this.#limited(live, now)
    if (limited !== null) {
      this.#skip(id, limited, now)
      return
    }
    // Reserved before the run starts, so runs that start together can't pass the limits.
    const n = stretch(live.spec, 0)
    within(this.#calls, now, MINUTE_MS)
    this.#recentRuns(id, now).push(now.getTime())
    for (let i = 0; i < n; i++) this.#calls.push(now.getTime())
    this.#running.add(id)
    // One parked run per automation: the new run ends the one parked (ADR-0068), before it starts.
    const replaced = this.#parked.get(id)
    if (replaced !== undefined) {
      this.#parked.delete(id)
      this.#follow()
    }
    this.#track(
      this.#run(live, now, cause, at, replaced).finally(() => {
        this.#running.delete(id)
      }),
      id,
    )
  }

  /**
   * Asks a trigger's checks (ADR-0088), then starts its run when every one holds. A false check
   * is a skip like any false condition: no run, no run-log row, no cooldown used, and a parked
   * run left as it is. Never throws.
   */
  async #askThenBegin(
    live: Live,
    checks: readonly CheckCondition[],
    now: Date,
    cause: Cause,
    at: { trigger: TriggerKind; topic: string | null },
  ): Promise<void> {
    const { id } = live.row
    const holds = await this.#checksHold(live, checks, cause).finally(() => {
      this.#running.delete(id)
    })
    if (this.#stop.signal.aborted) return
    if (holds) {
      // Switched off, removed or changed while its portal answered: the answer was for another rule.
      const current = this.#live.get(id)
      if (current !== undefined && shapeOf(current.row) === shapeOf(live.row)) {
        this.#begin(current, now, cause, at)
      }
    } else {
      this.#skip(id, 'condition', now)
    }
    // A parked run whose turn came while the portal answered (the event it waits for can be the
    // one that asked, or come during the asking) carries on now, unless the new run replaced it.
    // Its turn is weighed against the time the asking ended, not the trigger's.
    const after = this.#now()
    const waiting = this.#parked.get(id)
    if (waiting !== undefined && waiting.resumeAt <= after.getTime()) {
      this.#resume(waiting, waiting.came, after)
    }
  }

  /** Whether every check holds, asked in the spec's order; the first false one ends the asking. */
  async #checksHold(live: Live, checks: readonly CheckCondition[], cause: Cause): Promise<boolean> {
    for (const c of checks) {
      const answer = await this.#ask(c, live.spec, live.values, live.row.id, cause)
      if (!readCheck(c, answer, live.values).holds) return false
    }
    return true
  }

  /**
   * Asks one check's portal about now (ADR-0088), as the automation's own read: its `may` applies,
   * no AI runs under it and it has `CHECK_TIMEOUT_MS`. Whatever goes wrong is no answer, with the
   * reason in words. Logs hold the automation, the action and the outcome, never an input or an
   * answer.
   */
  async #ask(
    c: CheckCondition,
    spec: Spec,
    values: Record<string, unknown>,
    id: string,
    cause: Cause,
  ): Promise<CheckAnswer> {
    // Checked again here, so a row changed by hand can't ask what a save refuses: a write least.
    if (refusedCheck(this.#registry.action(c.check), c.check) !== null) {
      this.#log.warn({ automation: id, check: c.check }, 'automation check refused; it reads false')
      return { ok: false, why: "it isn't a check here" }
    }
    const input = fillInput(c.input, spec, values)
    if (input === null) return { ok: false, why: 'a param has no value' }
    const result = await this.#host.call(c.check, input, {
      caller: { kind: 'automation', id },
      cause,
      signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
    })
    if (result.ok) return { ok: true, output: result.output }
    this.#log.debug(
      { automation: id, check: c.check, error: result.error },
      'automation check had no answer; it reads false',
    )
    return { ok: false, why: CHECK_WHY[result.error] ?? "its portal couldn't answer" }
  }

  /**
   * A parked run's turn (ADR-0068): its minutes came, or its event did with `continue`. It
   * carries on with the next action when its automation is still as it parked, else it ends. A
   * stretch that would pass the global limit of actions a minute is put off to the next tick, so
   * a wait lifts no limit and "then off" still happens, late.
   */
  #resume(p: Parked, how: 'time' | 'event', now: Date): void {
    const live = this.#live.get(p.id)
    if (live === undefined || waitAt(live.spec, p.step) === undefined || !this.#same(p, live.row)) {
      this.#parked.delete(p.id)
      this.#follow()
      this.#track(this.#finish(p, 'ended', now, true), p.id)
      return
    }
    // A new trigger of it is asking its checks (ADR-0088), the one time a run counts as going
    // while one is parked: its turn is kept, and comes when the asking ends or at the next tick.
    if (this.#running.has(p.id)) {
      p.came = how
      p.resumeAt = Math.min(p.resumeAt, now.getTime())
      return
    }
    const n = stretch(live.spec, p.step + 1)
    const calls = this.#calls.filter((ms) => ms > now.getTime() - MINUTE_MS).length
    if (calls + n > MAX_CALLS_PER_MINUTE) {
      p.came = how
      p.resumeAt = now.getTime()
      if (p.topic !== null) {
        p.topic = null
        this.#follow()
      }
      if (now.getTime() - this.#putOffWarnAt >= MINUTE_MS) {
        this.#putOffWarnAt = now.getTime()
        this.#log.warn(
          { automation: p.id, max: MAX_CALLS_PER_MINUTE },
          'automations over their limit of actions a minute; a parked run waits for the next tick',
        )
      }
      this.#track(this.#putOff(p), p.id)
      return
    }
    this.#parked.delete(p.id)
    this.#follow()
    within(this.#calls, now, MINUTE_MS)
    for (let i = 0; i < n; i++) this.#calls.push(now.getTime())
    this.#running.add(p.id)
    this.#track(
      this.#carryOn(live, p, how, now).finally(() => {
        this.#running.delete(p.id)
      }),
      p.id,
    )
  }

  /** Writes a put-off resume time; a failure is logged, and a restart resumes it at its own. */
  async #putOff(p: Parked): Promise<void> {
    try {
      await this.#store.putOff(p.row, p.resumeAt)
    } catch (err) {
      this.#log.warn(
        { automation: p.id, error: (err as Error).name },
        "couldn't put off a parked automation run",
      )
    }
  }

  /** Drops a parked run's row; a failure is logged, and the next start ends or resumes it. */
  async #unpark(row: number, id: string): Promise<void> {
    try {
      await this.#store.unpark(row)
    } catch (err) {
      this.#log.warn(
        { automation: id, error: (err as Error).name },
        "couldn't drop a parked automation run",
      )
    }
  }

  /** A parked run carries on: its wait ends as `how`, then the actions after it run. */
  async #carryOn(live: Live, p: Parked, how: WaitOutcome, now: Date): Promise<void> {
    await this.#unpark(p.row, p.id)
    p.run.done.push({ name: 'wait', outcome: how, ms: Math.max(0, now.getTime() - p.parkedAt) })
    await this.#steps(live, p.run, p.step + 1, now)
  }

  /**
   * A parked run ends at its wait (`stopped` by its event, or `ended`): its row goes, and its
   * run-log row is written with the time it started and outcome `done`, since nothing failed. An
   * automation that was removed gets none.
   */
  async #finish(p: Parked, how: 'stopped' | 'ended', now: Date, log: boolean): Promise<void> {
    await this.#unpark(p.row, p.id)
    p.run.done.push({ name: 'wait', outcome: how, ms: Math.max(0, now.getTime() - p.parkedAt) })
    this.#log.info(
      { automation: p.id, step: p.step, wait: how, actions: p.run.done.length },
      'automation run ended at its wait',
    )
    if (!log) return
    await this.#logRun(p.id, p.n, {
      at: p.run.startedAt.toISOString(),
      trigger: p.run.trigger,
      topic: p.run.topic,
      causeId: p.run.cause.origin,
      depth: p.run.cause.depth,
      outcome: 'done',
      actions: p.run.done,
    })
  }

  /**
   * Parks a run at the wait at `step`: one row with its cause and its steps so far, never a
   * payload, an input or a param's value. Answers false when the row couldn't be written.
   */
  async #park(
    live: Live,
    run: RunState,
    step: number,
    wait: WaitAction,
    now: Date,
  ): Promise<boolean> {
    const { id, n } = live.row
    const minutes = minutesOf(wait)
    const topic = wait.until === undefined ? null : this.#registry.resolveTopic(wait.until.event)
    const parked: Omit<Parked, 'row'> = {
      id,
      n,
      mark: live.row.updatedAt,
      shape: shapeOf(live.row),
      step,
      parkedAt: now.getTime(),
      resumeAt: now.getTime() + minutes * MINUTE_MS,
      topic,
      came: 'time',
      run,
    }
    let row: number
    try {
      row = await this.#store.park({
        automation: n,
        automationAt: parked.mark,
        step,
        parkedAt: parked.parkedAt,
        resumeAt: parked.resumeAt,
        topic,
        startedAt: run.startedAt,
        trigger: run.trigger,
        triggerTopic: run.topic,
        cause: run.cause,
        done: run.done,
      })
    } catch (err) {
      this.#log.warn(
        { automation: id, step, error: (err as Error).name },
        "couldn't park an automation run; the run stops",
      )
      return false
    }
    this.#parked.set(id, { ...parked, row })
    this.#follow()
    this.#log.info(
      { automation: id, step, minutes, until: topic !== null },
      'automation run parked',
    )
    return true
  }

  /** Keeps a run's promise for idle(), and keeps a bug from becoming an unhandled rejection. */
  #track(work: Promise<void>, id: string): void {
    const run = work
      .catch((err: unknown) => {
        const error = err instanceof Error ? err.name : typeof err
        this.#log.error({ automation: id, error }, 'automation run failed')
      })
      .finally(() => {
        this.#runs.delete(run)
      })
    this.#runs.add(run)
  }

  /** The rate limits as they stand at `now`: the spec's, clamped again, and the global one. */
  #limits(
    spec: Spec,
    now: Date,
    recent: readonly number[],
    lastFiredAt: string | null,
  ): DryRun['limits'] {
    const cooldownSeconds = Math.min(
      COOLDOWN_SECONDS.max,
      Math.max(COOLDOWN_SECONDS.min, spec.cooldownSeconds),
    )
    const maxRunsPerHour = Math.min(
      MAX_RUNS_PER_HOUR.max,
      Math.max(MAX_RUNS_PER_HOUR.min, spec.maxRunsPerHour),
    )
    const stored = Date.parse(lastFiredAt ?? '')
    const last = Math.max(recent.at(-1) ?? -Infinity, Number.isNaN(stored) ? -Infinity : stored)
    const left = last + cooldownSeconds * 1000 - now.getTime()
    return {
      cooldownSeconds,
      cooldownLeftSeconds: left > 0 ? Math.ceil(left / 1000) : 0,
      maxRunsPerHour,
      runsThisHour: recent.length,
      callsThisMinute: this.#calls.filter((ms) => ms > now.getTime() - MINUTE_MS).length,
      maxCallsPerMinute: MAX_CALLS_PER_MINUTE,
    }
  }

  /** Counts a skip, written to the row on the next tick; logged at debug only. */
  #skip(id: string, reason: SkipReason, now: Date): void {
    const pending = this.#skips.get(id) ?? { skips: noSkips(), at: now, reason }
    pending.skips[reason]++
    pending.at = now
    pending.reason = reason
    this.#skips.set(id, pending)
    this.#log.debug({ automation: id, reason }, 'automation trigger skipped')
  }

  /**
   * Adds the counted skips to their rows, one statement each. A failed write keeps its counts for
   * the next tick.
   */
  async flushSkips(now = this.#now()): Promise<void> {
    for (const [id, pending] of [...this.#skips]) {
      this.#skips.delete(id)
      try {
        await this.#store.skipped(id, pending.skips, pending)
      } catch (err) {
        const later = this.#skips.get(id)
        if (later !== undefined) {
          for (const r of SKIP_REASONS) later.skips[r] += pending.skips[r]
        } else {
          this.#skips.set(id, pending)
        }
        this.#log.warn(
          { automation: id, error: (err as Error).name, at: now.toISOString() },
          "couldn't count an automation's skips",
        )
      }
    }
  }

  /**
   * The loop guard stopped a run: one `loop` row and one warning. The third in an hour switches
   * the automation off, on its row first, then tells the owner; a failed alert leaves it off.
   */
  #loopStop(
    live: Live,
    now: Date,
    at: { trigger: TriggerKind; topic: string; cause: Cause },
  ): void {
    const { id } = live.row
    const loops = this.#loops.get(id) ?? []
    this.#loops.set(id, loops)
    within(loops, now, HOUR_MS)
    if (loops.length >= LOOP_STRIKES) {
      // Past its third strike, so it is being switched off: no more rows or warnings, and the
      // switch-off is tried again at most once a minute.
      this.#log.debug({ automation: id }, 'automation stopped again: it is being switched off')
      if (now.getTime() - (this.#switchTriedAt.get(id) ?? -Infinity) >= MINUTE_MS) {
        this.#track(this.#switchOff(live, loops.length, now), id)
      }
      return
    }
    loops.push(now.getTime())
    this.#log.warn(
      { automation: id, depth: at.cause.depth, cause: at.cause.origin, stops: loops.length },
      'automation stopped: it is in a loop',
    )
    const row: RunRow = {
      at: now.toISOString(),
      trigger: at.trigger,
      topic: at.topic,
      causeId: at.cause.origin,
      depth: at.cause.depth,
      outcome: 'loop',
      actions: [],
    }
    this.#track(this.#afterLoop(live, row, loops.length, now), id)
  }

  async #afterLoop(live: Live, row: RunRow, stops: number, now: Date): Promise<void> {
    const { id } = live.row
    await this.#logRun(id, live.row.n, row)
    if (stops >= LOOP_STRIKES) await this.#switchOff(live, stops, now)
  }

  /**
   * Switches a looping automation off on its row (one statement), then tells the owner. One at a
   * time per automation; the alert goes only when this call switched it.
   */
  async #switchOff(live: Live, stops: number, now: Date): Promise<void> {
    const { id } = live.row
    if (this.#switching.has(id)) return
    this.#switching.add(id)
    this.#switchTriedAt.set(id, now.getTime())
    let off: boolean
    try {
      off = await this.#store.switchOff(id, now)
    } catch (err) {
      // Still on: a later stop tries again, and the guard keeps stopping each loop meanwhile.
      this.#log.error(
        { automation: id, error: (err as Error).name },
        "couldn't switch off a looping automation",
      )
      return
    } finally {
      this.#switching.delete(id)
    }
    this.#live.delete(id)
    // Switched off: its parked run ends too (ADR-0068).
    const parked = this.#parked.get(id)
    if (parked !== undefined) {
      this.#parked.delete(id)
      this.#follow()
      await this.#finish(parked, 'ended', now, true)
    }
    if (!off) return
    this.#log.warn(
      { automation: id, stops, strikes: LOOP_STRIKES },
      'automation switched off: it looped too often in an hour',
    )
    try {
      await this.#alerts.forOwner('core').raise(AUTOMATION_STOPPED, id, {
        text: `"${live.row.title}" kept triggering itself, so it is switched off. Check it, then switch it on again.`,
      })
    } catch (err) {
      this.#log.warn(
        { automation: id, error: (err as Error).name },
        "couldn't tell the owner an automation was switched off; it stays off",
      )
    }
  }

  /** Writes one run-log row; a failure is logged and changes nothing else. */
  async #logRun(id: string, n: number, row: RunRow): Promise<void> {
    try {
      await this.#store.logRun(n, row)
    } catch (err) {
      this.#log.warn(
        { automation: id, outcome: row.outcome, error: (err as Error).name },
        "couldn't write an automation's run to the run log",
      )
    }
  }

  /**
   * Starts a run: ends the parked run it replaces first (ADR-0068), notes the run, then runs its
   * actions from the first. Never throws.
   */
  async #run(
    live: Live,
    now: Date,
    cause: Cause,
    at: { trigger: TriggerKind; topic: string | null },
    replaced?: Parked,
  ): Promise<void> {
    const { id } = live.row
    if (replaced !== undefined) await this.#finish(replaced, 'ended', now, true)
    try {
      await this.#store.fired(id, now)
    } catch (err) {
      // Only what the list shows: the run itself goes on.
      this.#log.warn(
        { automation: id, error: (err as Error).name },
        "couldn't note an automation's run",
      )
    }
    const run: RunState = { startedAt: now, trigger: at.trigger, topic: at.topic, cause, done: [] }
    await this.#steps(live, run, 0, now)
  }

  /**
   * Runs the actions from `from` in order, stopping at the first that fails, then writes the
   * run-log row, with the time the run started. A wait parks the run instead, and the row waits
   * for its end (ADR-0068). Every call is checked again here, with the params as they are now.
   */
  async #steps(live: Live, run: RunState, from: number, now: Date): Promise<void> {
    const { id } = live.row
    // This stretch's own key and the stamp of the spec and values it runs with (ADR-0082): a
    // started run, and one carried on from its wait (after a restart too), each compute it from
    // what they run, so an OK given later for other values never reaches their calls.
    const key = randomUUID()
    this.#runStamps.set(key, { id, stamp: await this.#stampNow(live.spec, live.values) })
    try {
      await this.#stretch(live, run, from, now, key)
    } finally {
      this.#runStamps.delete(key)
    }
  }

  async #stretch(live: Live, run: RunState, from: number, now: Date, key: string): Promise<void> {
    const { id } = live.row
    const { cause, done } = run
    const t0 = performance.now()
    let outcome: RunOutcome = 'done'
    for (const [i, action] of live.spec.actions.entries()) {
      if (i < from) continue
      const a0 = performance.now()
      const ms = () => Math.round(performance.now() - a0)
      if (this.#stop.signal.aborted) {
        done.push({ name: actionName(action), outcome: 'aborted', ms: 0 })
        outcome = 'failed'
        break
      }
      if ('wait' in action) {
        if (await this.#park(live, run, i, action.wait, now)) return
        done.push({ name: 'wait', outcome: 'park_failed', ms: 0 })
        outcome = 'failed'
        break
      }
      if ('nudge' in action) {
        const result = await this.#startNudge(action.nudge, id, now, cause)
        done.push({ name: action.nudge.name, outcome: result, ms: ms() })
        if (NUDGE_FAILS.has(result)) {
          this.#log.warn(
            { automation: id, step: i, nudge: action.nudge.name, error: result },
            'automation nudge refused; the run stops',
          )
          outcome = 'failed'
          break
        }
        continue
      }
      if ('alert' in action) {
        try {
          await this.#alerts
            .forOwner('core')
            .raise(AUTOMATION_ALERT, id, { text: action.alert.text })
        } catch (err) {
          this.#log.warn(
            { automation: id, step: i, error: (err as Error).name },
            'automation alert failed; the run stops',
          )
          done.push({ name: 'alert', outcome: 'alert_failed', ms: ms() })
          outcome = 'failed'
          break
        }
        done.push({ name: 'alert', outcome: 'ok', ms: ms() })
        continue
      }
      // Checked again here, so a row changed by hand can't reach what a save refuses.
      const refused = refusedAction(this.#registry.action(action.call), action.call)
      const input = fillInput(action.input, live.spec, live.values)
      if (refused !== null || input === null) {
        this.#log.warn(
          { automation: id, step: i, action: action.call },
          'automation call refused; the run stops',
        )
        done.push({ name: action.call, outcome: 'refused', ms: 0 })
        outcome = 'failed'
        break
      }
      const result = await this.#host.call(action.call, input, {
        caller: { kind: 'automation', id, run: key },
        cause,
        signal: this.#stop.signal,
      })
      done.push({ name: action.call, outcome: result.ok ? 'ok' : result.error, ms: ms() })
      if (!result.ok) {
        this.#log.warn(
          { automation: id, step: i, action: action.call, error: result.error },
          'automation call failed; the run stops',
        )
        outcome = result.error === 'timeout' ? 'timeout' : 'failed'
        break
      }
    }
    this.#log.info(
      {
        automation: id,
        trigger: run.trigger,
        outcome,
        actions: done.length,
        depth: cause.depth,
        ms: Math.round(performance.now() - t0),
      },
      'automation ran',
    )
    // After the run, so a failed write can't undo what it did.
    await this.#logRun(id, live.row.n, {
      at: run.startedAt.toISOString(),
      trigger: run.trigger,
      topic: run.topic,
      causeId: cause.origin,
      depth: cause.depth,
      outcome,
      actions: done,
    })
  }

  /**
   * A `nudge` action (#525): starts the nudge through the nudge engine, as this automation, in
   * the run's chain, only when the owner switched it on. Answers the run log's outcome: `ok` once
   * started (held or not), the engine's reason when it didn't start, `nudge_failed` when it threw.
   */
  async #startNudge(
    a: { name: string; key?: string | undefined },
    id: string,
    now: Date,
    cause: Cause,
  ): Promise<string> {
    const engine = this.#nudges()
    if (engine === undefined) return 'nudge_failed'
    const key = a.key ?? `${id}:${dayKey(now, this.#profile().timeZone)}`
    try {
      const answer = await engine.startRun(a.name, key, { automation: id }, cause)
      if (answer.started) return 'ok'
      return answer.reason === 'off' || answer.reason === 'unknown'
        ? `nudge_${answer.reason}`
        : answer.reason
    } catch (err) {
      this.#log.warn(
        { automation: id, nudge: a.name, error: (err as Error).name },
        "automation couldn't start a nudge",
      )
      return 'nudge_failed'
    }
  }

  /** One automation's newest runs first (#158). */
  async runs(id: string, limit = 50): Promise<RunRow[]> {
    const row = await this.#store.get(id)
    if (row === undefined) throw new NotFound(`No automation "${id}".`)
    return this.#store.runs(row.n, limit)
  }

  /** The prune (#158): runs older than 30 days, and all but each one's newest 500. */
  async trimRuns(): Promise<number> {
    return this.#store.trimRuns(this.#now())
  }

  /**
   * What would happen if the automation's trigger came now (#158), with the same readings and
   * checks a run makes, and nothing changed, sent, logged or stored. An event trigger looks at
   * `payload` when given, else the topic's latest; a time trigger at its next time. A check's
   * portal is asked (ADR-0088): a read, which answers for now whatever time the trigger looks at.
   */
  async dryRun(input: {
    id?: string
    spec?: unknown
    params?: Record<string, unknown>
    payload?: unknown
    /**
     * Ask each check's portal (ADR-0088). Only the admin's own screens do: a check's reading, and
     * so the verdict, tells what its portal knows. Silas's and a portal body's previews never do.
     */
    ask?: boolean
  }): Promise<DryRun> {
    let row: AutomationRow | undefined
    let spec: Spec
    let values: Record<string, unknown>
    let problems: string[]
    if (input.id !== undefined) {
      row = await this.#store.get(input.id)
      if (row === undefined) throw new NotFound(`No automation "${input.id}".`)
      const checked = this.#problems(row)
      if (checked.spec === null) throw new AutomationError(checked.problems)
      ;({ spec, values, problems } = { ...checked, spec: checked.spec })
    } else {
      spec = parseSpec(input.spec)
      const params = setParams(spec, {}, input.params ?? {})
      const eff = effectiveParams(spec, params)
      values = eff.values
      problems = [
        ...eff.missing.map((m) => `params.${m}: required, and it has no value`),
        ...specProblems(spec, values, this.targets),
      ]
    }
    const now = this.#now()
    const { timeZone, location } = this.#profile()
    const t = spec.trigger
    const kind = triggerKind(t)
    const latestOf = (topic: string): Latest | undefined => {
      const resolved = this.#registry.resolveTopic(topic)
      const kept = this.#latest.get(resolved)
      if (kept !== undefined) return kept
      const e = this.#bus.retainedFor([resolved]).at(-1)
      return e === undefined ? undefined : { payload: e.payload, at: Date.parse(e.at) }
    }
    const sunToday = location === null ? null : sunTimesOn(now, location, timeZone)
    const trigger: DryRun['trigger'] = {
      kind,
      sun:
        sunToday === null
          ? 'no location set'
          : {
              sunrise: sunToday.sunrise?.toISOString() ?? null,
              sunset: sunToday.sunset?.toISOString() ?? null,
            },
    }
    let reason: string | undefined
    let payload: unknown
    let at = now
    if ('event' in t || 'answer' in t) {
      const topic = 'event' in t ? this.#registry.resolveTopic(t.event) : ALERT_ANSWERED.topic
      trigger.topic = topic
      const latest = input.payload === undefined ? latestOf(topic) : undefined
      payload = input.payload ?? latest?.payload
      const from = input.payload !== undefined ? 'sample' : latest !== undefined ? 'latest' : 'none'
      const contract = this.targets.event(topic)
      const matches =
        payload !== undefined &&
        (contract?.payload.safeParse(payload).success ?? false) &&
        ('answer' in t ? answers(t.answer, payload) : true)
      trigger.payload = { from, matches, ...(payload === undefined ? {} : { value: payload }) }
      if (from === 'none') reason = NO_EVENT_YET
      else if (!matches) reason = `the ${from} payload doesn't match the trigger`
    } else {
      const next = nextTime(t, values, now, timeZone, location)
      trigger.next = next?.toISOString() ?? null
      if (next === null) {
        reason = 'sun' in t && location === null ? 'no location set' : 'it has no next time'
      } else {
        at = next
      }
    }
    // With `ask`, each check's portal is asked as a run would (ADR-0088): a read, as this
    // automation. All of them, so the admin sees every reading; a spec that can't run here asks
    // nothing. Without it no portal is asked, and the verdict says what the rest allows.
    const checks = spec.conditions.filter(isCheck)
    const unasked = checks.length > 0 && input.ask !== true
    const told = new Map<CheckCondition, CheckAnswer>()
    if (!unasked && problems.length === 0) {
      const cause = freshCause('automation')
      const caller = row?.id ?? DRY_RUN_CALLER
      await Promise.all(
        checks.map(async (c) => {
          told.set(c, await this.#ask(c, spec, values, caller, cause))
        }),
      )
    }
    const situation: Situation = {
      now: at,
      timeZone,
      location,
      values,
      ...(payload === undefined ? {} : { payload }),
      latest: latestOf,
      answers: told,
    }
    const timed = !('event' in t || 'answer' in t)
    const conditions = spec.conditions.map((c, i) => {
      const reading = readCondition(c, situation)
      // A time trigger is looked at its next time, but a portal can only answer for now.
      const asOfNow = timed && isCheck(c) && !reading.holds && reading.why === undefined
      return {
        at: `conditions.${String(i)}`,
        ...reading,
        ...(asOfNow ? { why: CHECK_AS_OF_NOW } : {}),
      }
    })
    // The hour's runs as a run would count them: the engine's, else the run log's (read only).
    let recent: number[] = []
    if (row !== undefined) {
      const kept = this.#recent.get(row.id)
      recent =
        kept === undefined
          ? await this.#store.runTimes(row.n, new Date(at.getTime() - HOUR_MS), 'ran')
          : kept.filter((ms) => ms > at.getTime() - HOUR_MS)
    }
    const limits = this.#limits(spec, at, recent, row?.lastFiredAt ?? null)
    const actions: DryRun['actions'] = spec.actions.map((a, i) => {
      const where = `actions.${String(i)}`
      if ('alert' in a) return { at: where, alert: a.alert.text }
      if ('wait' in a) {
        const { minutes, until, onEvent } = a.wait
        return {
          at: where,
          wait: {
            minutes,
            ...(until === undefined ? {} : { until: this.#registry.resolveTopic(until.event) }),
            ...(onEvent === undefined ? {} : { onEvent }),
          },
        }
      }
      if ('nudge' in a) {
        const { name } = a.nudge
        const known = this.targets.nudge(name) !== undefined
        return { at: where, nudge: name, known, on: this.#nudges()?.switchedOn(name) ?? false }
      }
      // A target, so an internal action reads as one that isn't here (ADR-0036 decision 6).
      const action = this.targets.action(a.call)
      const filled = fillInput(a.input, spec, values)
      const parsed =
        filled === null || action === undefined ? null : action.contract.input.safeParse(filled)
      return {
        at: where,
        call: a.call,
        input: filled,
        fits: parsed?.success ?? false,
        issues:
          parsed === null
            ? [filled === null ? 'a param has no value' : `no action "${a.call}" runs here`]
            : (parsed.error?.issues.map(
                (x) => `${[where, 'input', ...x.path.map(String)].join('.')}: ${x.message}`,
              ) ?? []),
        loaded: this.#registry.plugins.some((p) => p.manifest.id === ownerOf(a.call)),
        automatable: refusedAction(action, a.call) === null,
      }
    })
    // The verdict names a condition or an action by its number from 1, as the owner counts (#812);
    // each entry's `at` keeps its place in the spec.
    const falseAt = conditions.findIndex((c, i) => {
      const asked = spec.conditions[i]
      return !c.holds && !(unasked && asked !== undefined && isCheck(asked))
    })
    const why = conditions[falseAt]?.why
    const n = stretch(spec, 0)
    reason ??=
      problems[0] !== undefined
        ? `it can't run here: ${problems[0]}`
        : row !== undefined && this.#running.has(row.id)
          ? 'a run is going'
          : falseAt >= 0
            ? `condition ${String(falseAt + 1)} is false${why === undefined ? '' : ` (${why})`}`
            : limits.cooldownLeftSeconds > 0
              ? `inside its cooldown for ${String(limits.cooldownLeftSeconds)} more second${limits.cooldownLeftSeconds === 1 ? '' : 's'}`
              : limits.runsThisHour >= limits.maxRunsPerHour
                ? 'over its limit of runs this hour'
                : limits.callsThisMinute + n > MAX_CALLS_PER_MINUTE
                  ? 'all automations are over their limit of actions a minute'
                  : undefined
    if (reason === undefined) {
      const bad = actions.findIndex((a) => 'call' in a && (!a.fits || !a.loaded || !a.automatable))
      if (bad >= 0) reason = `action ${String(bad + 1)} can't run`
    }
    if (reason === undefined) {
      const off = actions.findIndex((a) => 'nudge' in a && !(a.known && a.on))
      if (off >= 0) reason = `action ${String(off + 1)} can't run: its nudge isn't switched on`
    }
    return {
      id: row?.id ?? null,
      on: row?.on ?? false,
      problems,
      trigger,
      conditions,
      limits,
      actions,
      verdict: {
        fires: reason === undefined,
        ...(reason === undefined ? {} : { reason }),
        ...(unasked ? { checks: 'unasked' as const } : {}),
        warnings: loopWarnings(spec),
      },
    }
  }

  async list(): Promise<AutomationView[]> {
    const views: AutomationView[] = []
    for (const row of await this.#store.list()) views.push(await this.#view(row))
    return views
  }

  async get(id: string): Promise<AutomationView | undefined> {
    const row = await this.#store.get(id)
    return row === undefined ? undefined : this.#view(row)
  }

  async #view(row: AutomationRow): Promise<AutomationView> {
    const { values, problems } = this.#problems(row)
    // The newest run-log row, read like the rest of the view: a failed read fails the list.
    const [run] = await this.#store.runs(row.n, 1)
    // The stamp itself stays in core: a door reads only where the OK stands.
    const shown: Omit<AutomationRow, 'okStamp'> & Partial<Pick<AutomationRow, 'okStamp'>> = {
      ...row,
    }
    delete shown.okStamp
    return {
      ...shown,
      ok: await this.#okState(row),
      asks: await this.#asks(row.spec),
      values,
      problems,
      running: this.#running.has(row.id),
      ...this.#skipView(row),
      warnings: row.spec === null ? [] : loopWarnings(row.spec),
      summary: row.spec === null ? row.description : summarize(row.spec, this.targets),
      ...this.#availability(row),
      lastRun: run === undefined ? null : { at: run.at, outcome: run.outcome },
      choicesFrom: row.spec === null ? {} : this.#choicesFrom(row.spec),
    }
  }

  /** Whether a row can run here and why not: the one place core decides it (#159). */
  #availability(row: Placed): Availability {
    const { problems } = this.#problems(row)
    return availability({
      spec: row.spec,
      owner: row.owner,
      gone: row.gone,
      missing: row.spec === null ? [] : effectiveParams(row.spec, row.params).missing,
      problems,
      loaded: new Set(this.#registry.plugins.map((p) => p.manifest.id)),
      hasLocation: this.#profile().location !== null,
    })
  }

  /** Switching on what can't run changes nothing, whichever door asks (#159). */
  #refuseUnavailable(row: Placed): void {
    const { reason } = this.#availability(row)
    if (reason !== null) throw new AutomationError([reason])
  }

  /** The stamp of a spec and its values with its `ask` calls as they are now (ADR-0082). */
  async #stampNow(spec: Spec, values: Record<string, unknown>): Promise<string> {
    return okStamp(spec, values, await this.#asks(spec))
  }

  /** Where the owner's OK stands for a row: its stamp against one computed now (ADR-0082). */
  async #okState(row: AutomationRow): Promise<OkState> {
    if (row.okStamp === null) return 'none'
    if (row.spec === null) return 'lapsed'
    const { values } = effectiveParams(row.spec, row.params)
    return (await this.#stampNow(row.spec, values)) === row.okStamp ? 'held' : 'lapsed'
  }

  /** The actions a spec calls whose `may` is `ask` now, once each; none without `mayFor`. */
  async #asks(spec: Spec | null): Promise<string[]> {
    const mayFor = this.#mayFor
    if (spec === null || mayFor === null) return []
    const calls = [...new Set(spec.actions.flatMap((a) => ('call' in a ? [a.call] : [])))]
    const mays = await Promise.all(calls.map((c) => mayFor(c)))
    return calls.filter((_, i) => mays[i] === 'ask')
  }

  /**
   * Whether the automation's OK holds now for the run making a call (ADR-0082 decision 2): the
   * host's guard asks it for each of the automation's own calls, with the run's key. It holds
   * only while the stored stamp is the one computed now and the one of the spec and values that
   * run uses, so a run that started before an OK was given (on another spec or other values)
   * never gains it. With no key, or another automation's, it never holds.
   */
  async okHolds(id: string, run: string | undefined): Promise<boolean> {
    const mine = run === undefined ? undefined : this.#runStamps.get(run)
    if (mine?.id !== id) return false
    const row = await this.#store.get(id)
    if (row === undefined || row.gone || row.okStamp !== mine.stamp) return false
    return (await this.#okState(row)) === 'held'
  }

  /**
   * Gives the owner's OK (ADR-0082 decision 3): the stamp of the stored spec and the values that
   * apply now. Called only for the owner's own press, the desktop list's Save of a ticked item or
   * the hub's switch; nothing else in core calls it. Audited with the id and the door only.
   */
  async giveOk(id: string, from: OkDoor): Promise<AutomationView> {
    const row = await this.#store.get(id)
    if (row === undefined) throw new NotFound(`No automation "${id}".`)
    if (row.spec === null) throw new AutomationError(['spec: no longer valid; send a new one'])
    if (row.gone) throw new NotAllowed(`"${id}" is gone from its portal's code.`)
    const { values } = effectiveParams(row.spec, row.params)
    await this.#store.setOk(id, await this.#stampNow(row.spec, values))
    await this.#auditOk(id, `given:${from}`)
    this.#log.info({ automation: id, from }, 'the owner gave an automation its OK')
    return this.#mustView(id)
  }

  /**
   * Takes the OK away: the hub's switch, or a change of the automation saved without the tick
   * (`replaced`), so a change never carries an OK over, even one that left its stamp the same.
   */
  async takeOk(id: string, from: OkDoor | 'replaced'): Promise<AutomationView> {
    const row = await this.#store.get(id)
    if (row === undefined) throw new NotFound(`No automation "${id}".`)
    if (row.okStamp !== null) {
      await this.#store.setOk(id, null)
      await this.#auditOk(id, `taken:${from}`)
      this.#log.info({ automation: id, from }, "an automation's OK was taken away")
    }
    return this.#mustView(id)
  }

  /** An audit row for the OK's giving or taking away: the automation's id and the door only. */
  async #auditOk(id: string, outcome: string): Promise<void> {
    if (this.#audit === null) return
    try {
      await this.#audit.record({
        at: this.#now().toISOString(),
        callerKind: 'automation',
        callerId: id,
        action: OK_AUDIT_ACTION,
        outcome,
        ms: 0,
        causeId: 'none',
        depth: 0,
      })
    } catch (err) {
      this.#log.error({ automation: id, error: (err as Error).name }, 'the OK audit write failed')
    }
  }

  #choicesFrom(spec: Spec): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [name, p] of Object.entries(spec.params)) {
      if (p.type !== 'choice') continue
      const action = this.targets.action(p.from)
      if (refusedAction(action, p.from) !== null || action === undefined) continue
      if (action.contract.mutates || !action.contract.input.safeParse({}).success) continue
      out[name] = action.contract.name
    }
    return out
  }

  /** The row's skip counters with the ones not yet written added. */
  #skipView(row: AutomationRow): Pick<AutomationView, 'skips' | 'lastSkipAt' | 'lastSkipReason'> {
    const pending = this.#skips.get(row.id)
    if (pending === undefined) {
      return { skips: row.skips, lastSkipAt: row.lastSkipAt, lastSkipReason: row.lastSkipReason }
    }
    const skips = noSkips()
    for (const r of SKIP_REASONS) skips[r] = row.skips[r] + pending.skips[r]
    return { skips, lastSkipAt: pending.at.toISOString(), lastSkipReason: pending.reason }
  }

  /**
   * Makes an owner's automation, `core.<slug>`. Refused with every problem named. `source` is
   * `proposal` for one the owner approved from the inbox (#148); the API's are `owner`.
   */
  async create(input: {
    slug: string
    title: string
    description?: string
    spec: unknown
    params?: Record<string, unknown>
    on?: boolean
    source?: Exclude<AutomationSource, 'default'>
  }): Promise<AutomationView> {
    if (!OWNER_SLUG.test(input.slug)) {
      throw new AutomationError(['slug: lowerCamelCase or snake_case, like "porchLight"'])
    }
    const id = `core.${input.slug}`
    if ((await this.#store.get(id)) !== undefined) throw new NotAllowed(`"${id}" already exists.`)
    const spec = parseSpec(input.spec)
    const params = setParams(spec, {}, input.params ?? {})
    const on = input.on ?? false
    if (on) this.#refuseUnavailable({ owner: 'core', gone: false, spec, params })
    this.#check(spec, params, on, true)
    await this.#store.insert({
      id,
      owner: 'core',
      source: input.source ?? 'owner',
      title: input.title,
      description: input.description ?? '',
      spec,
      params,
      on,
      at: this.#now(),
    })
    await this.reload()
    return this.#mustView(id)
  }

  /**
   * Switches any automation, sets its params, and edits the owner's own. Every check runs before
   * the one write, so a refused change leaves the row as it was.
   */
  async edit(id: string, patch: AutomationPatch): Promise<AutomationView> {
    const row = await this.#store.get(id)
    if (row === undefined) throw new NotFound(`No automation "${id}".`)
    const editing =
      patch.spec !== undefined || patch.title !== undefined || patch.description !== undefined
    if (editing && row.source === 'default') {
      throw new NotAllowed(`"${id}" is its portal's default: only its switch and params change.`)
    }
    const spec = patch.spec === undefined ? row.spec : parseSpec(patch.spec)
    if (spec === null) throw new AutomationError(['spec: no longer valid; send a new one'])
    const params = setParams(spec, keptParams(spec, row.params), patch.params ?? {})
    const on = patch.on ?? row.on
    if (on && row.gone) throw new NotAllowed(`"${id}" is gone from its portal's code.`)
    if (on && !row.on) this.#refuseUnavailable({ ...row, spec, params })
    this.#check(spec, params, on, row.source !== 'default' || on)
    await this.#store.update(
      id,
      {
        params,
        on,
        ...(patch.spec === undefined ? {} : { spec }),
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.description === undefined ? {} : { description: patch.description }),
      },
      this.#now(),
    )
    // Switched on again by the owner, after a loop stop maybe: the strikes start over.
    if (on && !row.on) this.#loops.delete(id)
    await this.reload()
    return this.#mustView(id)
  }

  /** Deletes the owner's own; a portal's default can only be switched off. */
  async remove(id: string): Promise<void> {
    const row = await this.#store.get(id)
    if (row === undefined) throw new NotFound(`No automation "${id}".`)
    if (row.source === 'default') {
      throw new NotAllowed(`"${id}" is its portal's default: switch it off instead.`)
    }
    await this.#store.remove(id)
    this.#forget(id)
    try {
      await this.#store.removeRuns(row.n)
    } catch (err) {
      // The automation is gone either way; the prune drops its runs within 30 days.
      this.#log.warn({ automation: id, error: (err as Error).name }, "couldn't delete its runs")
    }
    await this.reload()
  }

  /**
   * Drops what this engine kept by a removed automation's id: its last hour of runs and loop
   * stops, its unwritten skips and the rest. Ids are reused lowest-first, so an automation made
   * again under the same id would otherwise start with the removed one's limits and strikes.
   */
  #forget(id: string): void {
    this.#recent.delete(id)
    this.#loops.delete(id)
    this.#seededRuns.delete(id)
    this.#skips.delete(id)
    this.#switchTriedAt.delete(id)
    this.#asked.delete(id)
    this.#covered.delete(id)
    this.#warned.delete(id)
  }

  /** Refuses a spec with problems; with `on`, a required param with no value too. */
  #check(spec: Spec, params: Record<string, unknown>, on: boolean, strict: boolean): void {
    const { values, missing } = effectiveParams(spec, params)
    const problems = strict ? specProblems(spec, values, this.targets) : []
    if (on)
      problems.push(...missing.map((m) => `params.${m}: required; set it before switching on`))
    if (problems.length > 0) throw new AutomationError(problems)
  }

  async #mustView(id: string): Promise<AutomationView> {
    const view = await this.get(id)
    if (view === undefined) throw new NotFound(`No automation "${id}".`)
    return view
  }

  /** Settles once no run is going (for tests). */
  async idle(): Promise<void> {
    while (this.#runs.size > 0) await Promise.all([...this.#runs])
  }

  /** Stops for good: no more runs start, and running calls are aborted. */
  stop(): void {
    this.#stop.abort(new Error('core is stopping'))
    for (const stop of this.#triggerSubs.values()) stop()
    this.#triggerSubs.clear()
    this.#latestSub?.stop()
    this.#latestSub = null
    this.#stopDrops?.()
    this.#stopDrops = null
  }
}

/** The times in `list` (oldest first) within `ms` before `now`, pruned in place. */
function within(list: number[], now: Date, ms: number): number[] {
  const from = now.getTime() - ms
  while (list.length > 0 && (list[0] ?? 0) <= from) list.shift()
  return list
}

/** Whether a `core.alertAnswered` payload is the answer an `answer` trigger waits for. */
function answers(want: { alert: string; button?: string | undefined }, payload: unknown): boolean {
  const p = payload as { alert?: unknown; button?: unknown } | null
  return p?.alert === want.alert && (want.button === undefined || p.button === want.button)
}

function parseSpec(raw: unknown): Spec {
  const parsed = AutomationSpec.safeParse(raw)
  if (parsed.success) return parsed.data
  throw new AutomationError(
    parsed.error.issues.map((i) => `${['spec', ...i.path.map(String)].join('.')}: ${i.message}`),
  )
}

/** The saved params with `changes` applied: each checked against its type; null clears one. */
function setParams(
  spec: Spec,
  saved: Record<string, unknown>,
  changes: Record<string, unknown>,
): Record<string, unknown> {
  const params = { ...saved }
  const problems: string[] = []
  for (const [name, value] of Object.entries(changes)) {
    const def = spec.params[name]
    if (def === undefined) {
      problems.push(`params.${name}: no such param`)
      continue
    }
    if (value === null) {
      Reflect.deleteProperty(params, name)
      continue
    }
    const fits = paramFits(def, value)
    if (fits === null) params[name] = value
    else problems.push(`params.${name}: ${fits}`)
  }
  if (problems.length > 0) throw new AutomationError(problems)
  return params
}

function paramFits(def: Spec['params'][string], value: unknown): string | null {
  const parsed = paramSchema(def).safeParse(value)
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? 'invalid')
}
