// Runs plugin code. Builds each plugin's context (logger, clock, owner, emit, AI, database,
// exports, secrets, blobs, loopback callbacks, alerts), calls actions with checked input and
// output under a time limit, and turns plugin jobs into scheduler jobs. The HTTP route, the
// assistant and Telegram all call actions through here.
import {
  ActionError,
  checkPayload,
  ownerOf,
  type ActionImpl,
  type EventContract,
  type OwnerProfile,
  type PluginAi,
  type PluginContext,
  type PluginDb,
} from '@silas/sdk'
import type { z } from 'zod'
import { abortable, timedOut } from '../abort.ts'
import type { AiService } from '../ai/service.ts'
import { NO_ALERTS, type AlertService } from '../alerts/service.ts'
import type { EventBus } from '../events/bus.ts'
import { deeper, freshCause, type Cause } from '../events/cause.ts'
import type { Subscriber } from '../events/delivery.ts'
import type { ScheduledJob } from '../jobs/scheduler.ts'
import type { Logger } from '../log.ts'
import type { SecretStore } from '../secrets/store.ts'
import { dayKey } from '../time.ts'
import type { BlobService } from './blobs.ts'
import { ExportService } from './exports.ts'
import type { LoopbackService } from './loopback.ts'
import { portalOffMessage, type PluginRegistry } from './registry.ts'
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
 * ctx.ai for a listener and anything down its chain (ADR-0026): no AI, answered as an
 * ActionError so a listener can catch it. Reading the usage stays allowed.
 */
const noAi = (ai: PluginAi): PluginAi => {
  const refuse = () =>
    Promise.reject(
      new ActionError(
        'no_ai',
        'A listener runs without AI (ADR-0026): leave the thinking to Silas or a job.',
        409,
      ),
    )
  return { ask: refuse, askJson: refuse, usage: () => ai.usage() }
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
  readonly #alerts: AlertService | null
  readonly #extra: readonly ActionSource[]
  readonly #now: () => Date
  readonly #stopping = new AbortController()
  readonly #watchers = new Set<CallWatcher>()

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
      /** Alerts (ADR-0015); none are sent when not given. */
      alerts?: AlertService
      /** Actions from outside the compiled-in plugins: the v0.1 bridge and the assistant. */
      extraActions?: readonly ActionSource[]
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
    this.#alerts = deps.alerts ?? null
    this.#extra = deps.extraActions ?? []
    this.#now = deps.now ?? (() => new Date())
  }

  /** Every action: the plugins', then each source's in turn. */
  actions(): readonly ActionImpl[] {
    return [...this.registry.actions, ...this.#extra.flatMap((s) => s.actions)]
  }

  action(name: string): ActionImpl | undefined {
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
   * Telegram command or alert button (the owner's own). A context down a listener's chain gets a
   * ctx.ai that refuses with `no_ai`.
   */
  context(pluginId: string, signal: AbortSignal, call?: CallSite, cause?: Cause): PluginContext {
    const manifest = this.registry.plugins.find((p) => p.manifest.id === pluginId)?.manifest
    const log = this.#log.child({ plugin: pluginId })
    const chain = cause ?? freshCause(call?.via ?? 'command')
    const ai = this.#ai.forPlugin(pluginId, signal, call)
    return {
      log,
      signal,
      now: this.#now,
      owner: () => {
        const { name, timeZone, units } = this.#profile()
        return { name, timeZone, units }
      },
      dayOf: (at = this.#now()) => dayKey(at, this.#profile().timeZone),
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
      ai: chain.chain.length === 0 ? ai : noAi(ai),
      db: this.#db,
      exports: this.#exports.forPlugin(pluginId, manifest?.name ?? pluginId),
      secrets:
        this.#secrets === null ? unavailable('secrets') : pluginSecrets(this.#secrets, pluginId),
      blobs: this.#blobs === null ? unavailable('blobs') : this.#blobs.forPlugin(pluginId),
      loopback:
        this.#loopback === null
          ? unavailable('loopback callbacks')
          : this.#loopback.forPlugin(pluginId, manifest?.callbackPorts ?? [], signal),
      alerts: this.#alerts?.forOwner(pluginId) ?? NO_ALERTS,
      dataHome: this.#home,
    }
  }

  /**
   * Validates the input, runs the action under its time limit and validates its result. `via`
   * says whom the call is for; a widget or HTTP call when not given.
   */
  async call(
    name: string,
    input: unknown,
    opts: { signal?: AbortSignal; via?: CallVia } = {},
  ): Promise<ActionOutcome> {
    const action = this.action(name)
    if (action === undefined) {
      // A portal switched off in this home (#201) refuses plainly, whoever calls.
      const off = this.registry.offPlugin(ownerOf(name))
      return off === undefined
        ? { ok: false, status: 404, error: 'unknown_action' }
        : { ok: false, status: 409, error: 'portal_off', message: portalOffMessage(off) }
    }
    const { contract } = action
    const parsed = contract.input.safeParse(input)
    if (!parsed.success) {
      return { ok: false, status: 400, error: 'invalid_input', issues: parsed.error.issues }
    }
    // Noted before it runs, so a write is on record before it can land (#202).
    const end = await this.#watchStart({
      action: name,
      label: contract.label ?? name,
      writes: contract.mutates,
    })
    const outcome = await this.#execute(action, name, parsed.data, opts)
    await end(outcome.ok ? 'done' : CUT_OFF.has(outcome.error) ? 'unsure' : 'failed')
    return outcome
  }

  /**
   * Runs plugin code that is no action (a command, an alert's button) so watchers note it like
   * one (#202). `signal` is the one it runs under: aborted, it may have changed something.
   */
  async watched<T>(call: WatchedCall, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    const end = await this.#watchStart(call)
    try {
      const out = await run()
      await end('done')
      return out
    } catch (err) {
      await end(signal.aborted && !(err instanceof ActionError) ? 'unsure' : 'failed')
      throw err
    }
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
    opts: { signal?: AbortSignal; via?: CallVia },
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
    try {
      const ctx = this.context(owner, signal, { action: name, via: opts.via ?? 'http' })
      const result = await abortable(action.run(input, ctx), signal)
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
      return { ok: true, output: output.data }
    } catch (err) {
      if (err instanceof ActionError) {
        this.#log.info({ action: name, code: err.code, ms: ms() }, 'action refused')
        return { ok: false, status: err.status, error: err.code, message: err.message }
      }
      if (signal.aborted) {
        const timeout = timedOut(signal)
        this.#log.warn({ action: name, ms: ms(), timeout }, 'action aborted')
        return timeout
          ? { ok: false, status: 504, error: 'timeout' }
          : { ok: false, status: 503, error: 'aborted' }
      }
      this.#log.error({ err, action: name, ms: ms() }, 'action failed')
      return { ok: false, status: 500, error: 'action_failed' }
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
          ...this.context(ownerOf(job.name), signal, undefined, freshCause('job')),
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
          const ctx = this.context(pluginId, limited, undefined, cause)
          const { payload, at, seq } = event
          return def.run({ topic: event.topic, payload, at, seq }, ctx)
        },
      }
    })
  }

  /** Aborts every running action; core is shutting down. */
  stop(): void {
    this.#stopping.abort(new Error('core is stopping'))
  }
}
