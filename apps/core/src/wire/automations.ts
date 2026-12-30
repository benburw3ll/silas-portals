// The automations, the nudges and the coach's quiet check, wired once at start (#1154). The
// nudges' settings, their hidden alerts and what a light's lock rule reads are needed before the
// alerts and the host exist, and the two engines need the host, so wireAutomations() returns the
// engines as a later step for core.ts to call in its place. A new engine that follows events or
// ticks on a job, or a new thing a nudge reads, is wired here.
import { ownerOf, type AlertDef, type May } from '@silas/sdk'
import type { AlertService } from '../alerts/service.ts'
import type { ListedLight } from '../assistant/actions.ts'
import { AutomationEngine } from '../automations/engine.ts'
import { AutomationOwnActions, lightRuleLocks } from '../automations/own-actions.ts'
import { QuietCheck, QuietSwitch } from '../coach/quiet.ts'
import type { CoreBase } from '../core.ts'
import type { Delivery } from '../events/delivery.ts'
import { nudgeViews } from '../http/routes/nudges.ts'
import { NudgeEngine, nudgeAlerts } from '../nudges/engine.ts'
import type { LockState } from '../nudges/light-rule.ts'
import { NudgeOwnerActions } from '../nudges/owner-actions.ts'
import { LockPauseSwitch, type LockPauseDoor } from '../nudges/pause.ts'
import { lockReadiness, NudgeSettingsStore } from '../nudges/settings.ts'
import type { CallAudit } from '../plugins/audit.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { PluginRegistry } from '../plugins/registry.ts'
import type { ProposalService } from '../proposals/service.ts'
import type { Stores } from './storage.ts'

/** What a light's lock rule reads, the same for the owner's actions, Silas's tools and the inbox. */
export interface LightReads {
  /** The lights portal's room and zone ids now, or null when it can't list them. */
  rooms: () => Promise<string[] | null>
  /** Its lights, each with what it can show, its name and its room, or null the same way. */
  lights: () => Promise<ListedLight[] | null>
  /** The settings' lock action and why it can't run now (#673), read at call time. */
  lock: LockState
  /** The lock action, its portal's name and its `may` now: a lock runs only at `auto`. */
  lockMay: () => Promise<{ action: string; portal: string; may: May }>
  /** The pause of every lock rule (ADR-0097): the owner's window and Silas set the same one. */
  pause: LockPauseDoor
}

export interface Engines {
  automations: AutomationEngine
  nudges: NudgeEngine
  /** One question for a portal gone quiet (#513), off until the owner switches it on. */
  quiet: QuietCheck
  /** Once delivery runs: the nudge engine follows its events, then the automations start. */
  start: (delivery: Delivery) => Promise<void>
}

export interface AutomationsWiring {
  nudgeSettings: NudgeSettingsStore
  lights: LightReads
  /** Each nudge's message, a hidden alert (#145, ADR-0033), its presses answered by the engine. */
  nudgeDefs: AlertDef[]
  /** The owner's lock-rule actions from a portal's window (ADR-0037 decision 2). */
  ownerActions: NudgeOwnerActions
  /** The owner's light rules from the Lights body (ADR-0068 decision 4). */
  ownActions: AutomationOwnActions
  /** The automations engine, then the nudge engine, then the quiet check. */
  engines: (deps: {
    host: PluginHost
    alerts: AlertService
    proposals: Pick<ProposalService, 'propose'>
    /** Where the owner's OK is audited as it is given and taken away (ADR-0082). */
    audit: Pick<CallAudit, 'record'>
  }) => Engines
}

export function wireAutomations(
  base: CoreBase,
  deps: {
    registry: PluginRegistry
    stores: Pick<Stores, 'profile' | 'masters' | 'timeZone'>
    /** The host, made after this step: read at call time, never while wiring. */
    host: () => PluginHost
    /** The nudge engine, made by `engines` below: read at call time too. */
    nudges: () => NudgeEngine | undefined
  },
): AutomationsWiring {
  const { db, log, bus } = base
  const { registry } = deps
  const { profile, masters, timeZone } = deps.stores
  const nudgeSettings = new NudgeSettingsStore(db)
  const lock: LockState = async () => {
    const s = await nudgeSettings.get()
    return { action: s.lockAction, why: (await lockReadiness(deps.host(), s)).why }
  }
  // A read of the portal the lock step calls (`hue.rooms`, `hue.lights` by default), with no AI:
  // only a read, never one the owner set to Never; null when it can't be read (a portal off).
  const lightsRead = async (what: 'rooms' | 'lights') => {
    const name = `${ownerOf((await nudgeSettings.get()).lockAction)}.${what}`
    const host = deps.host()
    const read = host.action(name)
    if (read === undefined || read.contract.mutates) return null
    if ((await host.mayFor(name)) === 'never') return null
    const out = await host.call(name, {}, { via: 'automation' })
    if (!out.ok) return null
    const { choices } = out.output as {
      choices?: { id: string; kind?: unknown; label?: unknown; room?: unknown }[]
    }
    return Array.isArray(choices) ? choices : null
  }
  // The one pause of the lock rules (ADR-0097); the engine is made by `engines` below.
  const pause = new LockPauseSwitch({ settings: nudgeSettings, engine: deps.nudges, bus, log })
  const lights: LightReads = {
    rooms: async () => {
      const choices = await lightsRead('rooms')
      return choices?.map((c) => c.id) ?? null
    },
    // Its lights (`hue.lights`), each with what it can show (ADR-0037 decision 8), with its name
    // and room for Silas's light-rule tools (#671).
    lights: async () => {
      const choices = await lightsRead('lights')
      return (
        choices?.flatMap((c) =>
          typeof c.kind === 'string'
            ? [
                {
                  id: c.id,
                  kind: c.kind,
                  label: typeof c.label === 'string' ? c.label : '',
                  room: typeof c.room === 'string' ? c.room : null,
                },
              ]
            : [],
        ) ?? null
      )
    },
    lock,
    lockMay: async () => {
      const action = (await nudgeSettings.get()).lockAction
      const owner = ownerOf(action)
      const portal = registry.plugins.find((p) => p.manifest.id === owner)?.manifest.name
      return { action, portal: portal ?? owner, may: await deps.host().mayFor(action) }
    },
    pause,
  }
  const nudgeDefs = nudgeAlerts(
    registry.plugins,
    new Set(registry.alerts.map((a) => a.name)),
    log,
    deps.nudges,
  )
  const ownerActions = new NudgeOwnerActions({
    plugins: () => registry.plugins,
    masters: {
      update: (plugin, patch) => masters.update(plugin, patch),
      clearLight: (light, at, only) => masters.clearLight(light, at, only),
      setBack: (light, minutes, at, only) => masters.setBack(light, minutes, at, only),
      holderOf: (light) => masters.holderOf(light),
    },
    // The same read the approval makes.
    lights: lights.lights,
    lock,
    // `nudges.list` (#740): the same next start as GET /v1/nudges, one per owner goal (ADR-0094).
    nudges: () =>
      nudgeViews(
        {
          db,
          plugins: () => registry.plugins,
          masters: { refresh: () => masters.refresh(), values: (id) => masters.values(id) },
          timeZone,
        },
        { goals: true },
      ),
    // A removed goal's open run ends at once (ADR-0094); the engine is made below.
    engine: deps.nudges,
    pause,
    log,
  })
  // The engine is made by `engines` below, after the host: read at call time.
  let engine: AutomationEngine | undefined
  const ownActions = new AutomationOwnActions({
    engine: () => engine,
    registry,
    mayFor: (name) => deps.host().mayFor(name),
    // The game's own actions, as set now and as shipped: never in a light rule (condition 3).
    locks: async () => lightRuleLocks(await nudgeSettings.get()),
    profile: () => profile.get(),
    log,
  })
  return {
    nudgeSettings,
    lights,
    nudgeDefs,
    ownerActions,
    ownActions,
    engines: ({ host, alerts, proposals, audit }) => {
      // Automations (#109): defaults upserted and events followed once delivery starts.
      const automations = new AutomationEngine({
        db,
        registry,
        host,
        // A view's `ask` calls, and the OK's audit rows (ADR-0082).
        mayFor: (name) => host.mayFor(name),
        audit,
        // A `nudge` action (#525) goes to the one nudge engine, made next.
        nudges: deps.nudges,
        alerts,
        bus,
        profile: () => profile.get(),
        log,
      })
      engine = automations
      // Nudges (#145): every lock and every nudge ships off; the job moves the switched-on ones.
      const nudges = new NudgeEngine({
        db,
        plugins: () => registry.plugins,
        host,
        alerts,
        defs: nudgeDefs,
        bus,
        masters,
        settings: nudgeSettings,
        timeZone,
        log,
      })
      const quiet = new QuietCheck({
        db,
        host,
        log,
        timeZone,
        switch: new QuietSwitch(db),
        file: (input) => proposals.propose(input, 'core'),
      })
      const start = async (delivery: Delivery) => {
        nudges.start()
        // A failure here leaves automations stopped (none run, the safe side); core still starts.
        await automations.start(delivery).catch((err: unknown) => {
          log.error(
            { error: err instanceof Error ? err.name : typeof err },
            "automations didn't start",
          )
        })
      }
      return { automations, nudges, quiet, start }
    },
  }
}
