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
// - Latest values live in memory, for the topics the running automations' conditions read,
//   seeded from the bus's retained events.
//
// Rows are read again on every tick and after every change through the API, so `cli
// automations` reaches a running core within a minute. Each is checked again before it runs.
// Logs carry automation ids, topics, action names and error codes, never a payload or an input.
import {
  AutomationSpec,
  defineAlert,
  paramValue as paramSchema,
  type AutomationSpec as Spec,
  type OwnerProfile,
} from '@silas/sdk'
import { z } from 'zod'
import type { AlertService } from '../alerts/service.ts'
import type { Db } from '../db/client.ts'
import type { BusEvent, EventBus } from '../events/bus.ts'
import { deeper, freshCause, type Cause } from '../events/cause.ts'
import { ALERT_ANSWERED, coreEvent } from '../events/core-events.ts'
import type { Delivery } from '../events/delivery.ts'
import { LATE_AFTER_MS } from '../jobs/scheduler.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { PluginRegistry } from '../plugins/registry.ts'
import {
  AutomationError,
  effectiveParams,
  fillInput,
  keptParams,
  refusedAction,
  specProblems,
  type Targets,
} from './checks.ts'
import { AutomationStore, type AutomationRow, type AutomationSource } from './store.ts'
import { conditionsHold, nextTime, type Latest } from './when.ts'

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
  /** Triggers skipped because a run was still going, since core started. */
  skipped: number
}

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
  readonly #alerts: AlertService
  readonly #bus: EventBus
  readonly #profile: () => OwnerProfile
  readonly #log: Logger
  readonly #now: () => Date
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
  readonly #skipped = new Map<string, number>()
  readonly #latest = new Map<string, Latest>()
  readonly #triggerSubs = new Map<string, () => void>()
  #latestSub: { topics: string; stop: () => void } | null = null
  #started = false
  /** Whether the first reload after start has seeded the time triggers. */
  #seeded = false

  constructor(deps: {
    db: Db
    registry: PluginRegistry
    host: Pick<PluginHost, 'call'>
    alerts: AlertService
    bus: EventBus
    profile: () => OwnerProfile
    log: Logger
    now?: () => Date
  }) {
    this.#store = new AutomationStore(deps.db)
    this.#registry = deps.registry
    this.#host = deps.host
    this.#alerts = deps.alerts
    this.#bus = deps.bus
    this.#profile = deps.profile
    this.#log = deps.log.child({ component: 'automations' })
    this.#now = deps.now ?? (() => new Date())
  }

  /** What a spec may name here: the running portals' and core's. */
  readonly targets: Targets = {
    event: (topic) => this.#registry.event(this.#registry.resolveTopic(topic)) ?? coreEvent(topic),
    action: (name) => this.#registry.action(name),
    alert: (name) => this.#alerts.def(name),
  }

  /** Upserts the portals' defaults, then starts delivering events and checking times. */
  async start(delivery: Delivery): Promise<void> {
    this.#delivery = delivery
    await this.#upsertDefaults(this.#now())
    this.#started = true
    await this.reload()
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
      const problems = specProblems(def.spec, effectiveParams(def.spec, {}).values, this.targets)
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
  #problems(row: AutomationRow): {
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
    return { spec: row.spec, values, problems }
  }

  /** Reads every row again, checks the ones switched on, and follows their topics. */
  async reload(now = this.#now()): Promise<void> {
    if (!this.#started) return
    const live = new Map<string, Live>()
    for (const row of await this.#store.list()) {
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
    }
    this.#live = live
    for (const id of this.#covered.keys()) if (!live.has(id)) this.#covered.delete(id)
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
    this.#follow()
  }

  /** Subscribes to exactly the topics the runnable automations trigger on and read. */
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

  /** An event one of the runnable automations triggers on. */
  #onEvent(event: BusEvent): void {
    for (const live of this.#live.values()) {
      const t = live.spec.trigger
      const hit =
        ('event' in t && this.#registry.resolveTopic(t.event) === event.topic) ||
        ('answer' in t && event.topic === ALERT_ANSWERED.topic && answers(t.answer, event.payload))
      if (hit) this.#fire(live, this.#now(), event)
    }
  }

  /**
   * The `core.automations` job, every minute: reloads, then fires each time trigger whose time
   * came since it was last looked at, unless that time was missed by more than two minutes.
   */
  async tick(now = this.#now()): Promise<void> {
    if (!this.#started || this.#stop.signal.aborted) return
    await this.reload(now)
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

  /** Starts a run when its conditions hold and none is going. */
  #fire(live: Live, now: Date, event?: BusEvent): void {
    const { id } = live.row
    if (this.#stop.signal.aborted) return
    if (this.#running.has(id)) {
      this.#skipped.set(id, (this.#skipped.get(id) ?? 0) + 1)
      this.#log.debug({ automation: id }, 'automation trigger skipped: a run is going')
      return
    }
    const { timeZone, location } = this.#profile()
    const holds = conditionsHold(live.spec, {
      now,
      timeZone,
      location,
      values: live.values,
      ...(event === undefined ? {} : { payload: event.payload }),
      latest: (topic) => this.#latest.get(this.#registry.resolveTopic(topic)),
    })
    if (!holds) return
    this.#running.add(id)
    const step = `automation:${id}`
    const cause =
      event === undefined
        ? freshCause('automation')
        : deeper(event.cause ?? freshCause('job'), step)
    const run = this.#run(live, now, cause)
      .catch((err: unknown) => {
        // #run catches what it expects; this keeps a bug from becoming an unhandled rejection.
        const error = err instanceof Error ? err.name : typeof err
        this.#log.error({ automation: id, error }, 'automation run failed')
      })
      .finally(() => {
        this.#running.delete(id)
        this.#runs.delete(run)
      })
    this.#runs.add(run)
  }

  /** Runs the actions in order, stopping at the first that fails. Never throws. */
  async #run(live: Live, now: Date, cause: Cause): Promise<void> {
    const { id } = live.row
    const t0 = performance.now()
    try {
      await this.#store.fired(id, now)
    } catch (err) {
      // Only what the list shows: the run itself goes on.
      this.#log.warn(
        { automation: id, error: (err as Error).name },
        "couldn't note an automation's run",
      )
    }
    let done = 0
    for (const [i, action] of live.spec.actions.entries()) {
      if (this.#stop.signal.aborted) return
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
          return
        }
        done++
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
        return
      }
      const outcome = await this.#host.call(action.call, input, {
        caller: { kind: 'automation', id },
        cause,
        signal: this.#stop.signal,
      })
      if (!outcome.ok) {
        this.#log.warn(
          { automation: id, step: i, action: action.call, error: outcome.error },
          'automation call failed; the run stops',
        )
        return
      }
      done++
    }
    this.#log.info(
      { automation: id, actions: done, ms: Math.round(performance.now() - t0) },
      'automation ran',
    )
  }

  async list(): Promise<AutomationView[]> {
    return (await this.#store.list()).map((row) => this.#view(row))
  }

  async get(id: string): Promise<AutomationView | undefined> {
    const row = await this.#store.get(id)
    return row === undefined ? undefined : this.#view(row)
  }

  #view(row: AutomationRow): AutomationView {
    const { values, problems } = this.#problems(row)
    return {
      ...row,
      values,
      problems,
      running: this.#running.has(row.id),
      skipped: this.#skipped.get(row.id) ?? 0,
    }
  }

  /** Makes an owner's automation, `core.<slug>`. Refused with every problem named. */
  async create(input: {
    slug: string
    title: string
    description?: string
    spec: unknown
    params?: Record<string, unknown>
    on?: boolean
  }): Promise<AutomationView> {
    if (!OWNER_SLUG.test(input.slug)) {
      throw new AutomationError(['slug: lowerCamelCase or snake_case, like "porchLight"'])
    }
    const id = `core.${input.slug}`
    if ((await this.#store.get(id)) !== undefined) throw new NotAllowed(`"${id}" already exists.`)
    const spec = parseSpec(input.spec)
    const params = setParams(spec, {}, input.params ?? {})
    const on = input.on ?? false
    this.#check(spec, params, on, true)
    await this.#store.insert({
      id,
      owner: 'core',
      source: 'owner',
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
    await this.reload()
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
  }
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
