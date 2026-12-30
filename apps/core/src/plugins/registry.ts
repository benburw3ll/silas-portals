// Checks the compiled-in plugins once, at startup, and indexes their actions, events (with their
// aliases), listeners and jobs.
// Anything inconsistent (a duplicate name, a name outside the plugin's prefix, an input that
// isn't an object) stops core from starting, so it shows up in dev and CI, not at call time.
import { fileURLToPath } from 'node:url'
import {
  COMMAND_NAME,
  isNamedEvent,
  listenerTimeoutProblem,
  listensProblems,
  masterProblems,
  namedEventProblems,
  ownerOf,
  PLUGIN_ID,
  SDK_API_VERSION,
  specNames,
  usesProblems,
  type ActionContract,
  type ActionImpl,
  type AlertDef,
  type AutomationDef,
  type CommandDef,
  type EventContract,
  type JobDef,
  type ListenerDef,
  type PluginDef,
} from '@silas/sdk'
import { z } from 'zod'
import type { MigrationSource } from '../db/migrate.ts'
import { CORE_EVENT_CONTRACTS } from '../events/core-events.ts'
import { actionSchemas } from './tools.ts'

/**
 * Ids for core's own names ("core.backup"), the retired v0.1 bridge's ("legacy.<tool>", kept so
 * no portal ever takes it) and the assistant and Telegram, which are part of core (ADR-0011). A
 * plugin's secrets are named "<id>.<name>" (ADR-0016), so "anthropic" and "groq" are reserved
 * too: core's Claude and Groq keys live under them. "ai" holds core's AI settings (the caps). "masters" holds the owner's values for the
 * portal masters (ADR-0025). "nudges" holds core's owner actions on lock nudges (ADR-0037).
 * "automations" holds core's owner actions on light rules from a portal's body (ADR-0068).
 */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
  'core',
  'legacy',
  'assistant',
  'telegram',
  'anthropic',
  'groq',
  'ai',
  'masters',
  'nudges',
  'automations',
  // A memory fact filed under no portal (#151): no portal may take the name.
  'general',
])

/**
 * Core's own actions a portal may name in `uses` (ADR-0037 decision 2, ADR-0068 decision 4): an
 * exact action name → the ids of the portals that may name it. Fixed in code, never a setting;
 * only an exact (name, portal) pair matches, never a prefix, a wildcard or an alias. Growing it
 * takes an ADR, and a test pins it.
 */
//
// ADR-0094 adds `nudges.removeGoal` and To-do (`todo`), whose Daily items hold their own bulbs:
// core's actions give a portal other than Red Light only its own nudges and the lights its own
// goals hold (nudges/owner-actions.ts).
export const PORTAL_CORE_ACTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['nudges.setTime', new Set(['red-light', 'todo'])],
  ['nudges.switchOff', new Set(['red-light'])],
  ['nudges.clearLight', new Set(['red-light', 'todo'])],
  ['nudges.setLight', new Set(['red-light', 'todo'])],
  ['nudges.allowLock', new Set(['red-light', 'todo'])],
  ['nudges.setBack', new Set(['red-light', 'todo'])],
  // A read (#740, ADR-0037's note): the lock rules' next starts, for Red Light's due view.
  ['nudges.list', new Set(['red-light', 'todo'])],
  ['nudges.removeGoal', new Set(['red-light', 'todo'])],
  // ADR-0097: the pause of every lock rule, from the lock rules' keeper's window alone.
  ['nudges.pause', new Set(['red-light'])],
  ['automations.checkOwn', new Set(['hue'])],
  ['automations.saveOwn', new Set(['hue'])],
  ['automations.switchOwn', new Set(['hue'])],
  ['automations.removeOwn', new Set(['hue'])],
  ['automations.ownFor', new Set(['hue'])],
  // A read (#1262): the events of the portals that are on, for the rule builder's When.
  ['automations.eventsFor', new Set(['hue'])],
])

/**
 * The reads on PORTAL_CORE_ACTIONS that the paired portal's own server code (`ctx.call`, caller
 * `plugin`) may call too, not only its window (#740). Every other pair stays the owner's door's
 * alone (ADR-0037 condition 1, ADR-0068 condition 1). Pinned by the same test.
 */
export const PORTAL_CODE_READS: ReadonlySet<string> = new Set(['nudges.list'])

/** Whether `portal` may name core's action `name`: an exact pair on PORTAL_CORE_ACTIONS. */
export const mayNameCoreAction = (name: string, portal: string): boolean =>
  PORTAL_CORE_ACTIONS.get(name)?.has(portal) === true

/**
 * Whether `portal` may propose a `nudge` (a lock rule for the owner's Approve): one paired with
 * `nudges.switchOff`, the lock rules' keeper's alone (Red Light). A portal paired only with
 * `automations.*` (ADR-0068) does not, nor To-do, whose goals are set by the owner's click only
 * (ADR-0094 decision 2).
 */
export const onCoreAllowList = (portal: string): boolean =>
  mayNameCoreAction('nudges.switchOff', portal)

/** Telegram commands core answers itself (telegram/dispatch.ts), so no plugin may take them. */
export const CORE_COMMANDS: ReadonlySet<string> = new Set([
  'start',
  'help',
  'ask',
  'think',
  'hold',
  'reset',
  'rules',
  'memory',
  'day',
  'proposals',
  'automations',
  'finding',
])

/**
 * Events core itself publishes that a manifest may list in `listens` (ADR-0026), from the one
 * list in events/core-events.ts: "core.alertAnswered" (#109).
 */
export const CORE_EVENTS: ReadonlySet<string> = new Set(CORE_EVENT_CONTRACTS.map((e) => e.topic))

/** A plugin's listener (#156), with its plugin and the topic it gets: aliases resolved. */
export interface PluginListener {
  readonly pluginId: string
  readonly def: ListenerDef
  readonly topic: string
}

/** A plugin's default automation (#109), with its plugin. */
export interface PluginAutomation {
  readonly pluginId: string
  readonly def: AutomationDef
}

/** A `listens` topic that `known` plugins don't declare, or name only by an old alias. */
export interface ListensTarget {
  readonly plugin: string
  readonly topic: string
  readonly problem: 'unknown' | 'alias'
}

/**
 * Every `listens` topic of `plugins` checked against the topics and aliases `known` declare and
 * core's events (ADR-0026). `pnpm check` runs it over every plugin and fails on an unknown one;
 * core runs it at startup over the plugins it runs and only logs.
 */
export function listensTargets(
  plugins: readonly PluginDef[],
  known: readonly PluginDef[] = plugins,
): ListensTarget[] {
  const topics = new Set(CORE_EVENTS)
  const aliases = new Set<string>()
  for (const def of known) {
    for (const event of def.events) {
      topics.add(event.topic)
      for (const alias of event.aliases ?? []) aliases.add(alias)
    }
  }
  return plugins.flatMap(({ manifest }) =>
    (manifest.listens ?? []).flatMap((topic): ListensTarget[] =>
      topics.has(topic)
        ? []
        : [{ plugin: manifest.id, topic, problem: aliases.has(topic) ? 'alias' : 'unknown' }],
    ),
  )
}

/** A `uses` name that `known` plugins don't declare, or name only by an old alias. */
export interface UsesTarget {
  readonly plugin: string
  readonly action: string
  readonly problem: 'unknown' | 'alias'
}

/**
 * Every `uses` name of `plugins` checked against the actions and aliases `known` declare
 * (ADR-0026, #157). `pnpm check` runs it over every plugin and fails on an unknown one; core
 * runs it at startup over the plugins it runs and only logs.
 */
export function usesTargets(
  plugins: readonly PluginDef[],
  known: readonly PluginDef[] = plugins,
): UsesTarget[] {
  const names = new Set<string>()
  const aliases = new Set<string>()
  for (const def of known) {
    for (const { contract } of def.actions) {
      names.add(contract.name)
      for (const alias of contract.aliases ?? []) aliases.add(alias)
    }
  }
  return plugins.flatMap(({ manifest }) =>
    (manifest.uses ?? []).flatMap((action): UsesTarget[] =>
      names.has(action) || mayNameCoreAction(action, manifest.id)
        ? []
        : [{ plugin: manifest.id, action, problem: aliases.has(action) ? 'alias' : 'unknown' }],
    ),
  )
}

/**
 * What one compiled-in portal declares, on or off in this home (#291): read from its definition
 * only, so a portal whose code never ran is listed too. `uses` and `listens` have aliases resolved.
 */
export interface PortalDeclarations {
  readonly id: string
  readonly name: string
  /** Running in this home; false for one switched off. */
  readonly on: boolean
  readonly events: readonly EventContract[]
  readonly actions: readonly ActionContract[]
  readonly uses: readonly string[]
  readonly listens: readonly string[]
  /** Its alerts' names, which an `answer` trigger names. */
  readonly alerts: readonly string[]
  readonly automations: readonly AutomationDef[]
}

/** A plugin's Telegram command, with the plugin it belongs to. */
export interface PluginCommand {
  readonly pluginId: string
  readonly def: CommandDef
}

export class PluginError extends Error {
  override name = 'PluginError'
}

/** What a caller is told when it reaches a portal that's switched off in this home (#201). */
export const portalOffMessage = ({ manifest }: PluginDef): string =>
  `The ${manifest.name} portal is off. Switch it on on the hub's Portals page to use it.`

export class PluginRegistry {
  readonly plugins: readonly PluginDef[]
  readonly #actions = new Map<string, ActionImpl>()
  readonly #events = new Map<string, EventContract>()
  readonly #jobs = new Map<string, JobDef>()
  readonly #commands = new Map<string, PluginCommand>()
  readonly #alerts = new Map<string, AlertDef>()
  /** Old topic → the event's topic now. */
  readonly #aliases = new Map<string, string>()
  readonly #listeners: PluginListener[] = []
  readonly #automations = new Map<string, PluginAutomation>()
  /** Each plugin's `listens`, aliases resolved. */
  readonly #listens = new Map<string, ReadonlySet<string>>()
  /** Old action name → the action's name now (#157). */
  readonly #actionAliases = new Map<string, string>()
  /** Each plugin's `uses`, aliases resolved. */
  readonly #uses = new Map<string, ReadonlySet<string>>()
  readonly #off = new Map<string, PluginDef>()
  readonly #offCommands = new Map<string, PluginDef>()

  /**
   * `plugins` are the ones that run. `off` are compiled in but switched off in this home (#201):
   * none of their code runs, and they're known only so a caller can be told they're off. Core
   * first checks every compiled-in plugin, on or off, in a registry of its own.
   */
  constructor(plugins: readonly PluginDef[], off: readonly PluginDef[] = []) {
    this.plugins = plugins
    for (const def of off) {
      this.#off.set(def.manifest.id, def)
      for (const { command } of def.commands) this.#offCommands.set(command, def)
    }
    const ids = new Set<string>()
    const ports = new Map<number, string>()
    const listening: { pluginId: string; def: ListenerDef }[] = []
    for (const plugin of plugins) {
      const { manifest, actions, events, jobs, commands, alerts, listeners, automations } = plugin
      const { id } = manifest
      const fail = (problem: string): never => {
        throw new PluginError(`Plugin "${id}": ${problem}`)
      }
      const own = (kind: string, name: string, index: Map<string, unknown>) => {
        if (ownerOf(name) !== id) fail(`${kind} "${name}" must start with "${id}."`)
        if (index.has(name)) fail(`${kind} "${name}" is defined twice`)
      }

      if (!PLUGIN_ID.test(id) || RESERVED_IDS.has(id)) fail('the id is invalid or reserved')
      if (ids.has(id)) fail('another plugin has the same id')
      ids.add(id)
      if (manifest.apiVersion !== SDK_API_VERSION) {
        fail(`it targets plugin API ${manifest.apiVersion}, but core implements ${SDK_API_VERSION}`)
      }
      for (const port of manifest.callbackPorts ?? []) {
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          fail(`callback port ${String(port)} must be a whole number from 1024 to 65535`)
        }
        const taken = ports.get(port)
        if (taken !== undefined) {
          fail(
            taken === id
              ? `callback port ${String(port)} is listed twice`
              : `callback port ${String(port)} is already "${taken}"'s`,
          )
        }
        ports.set(port, id)
      }

      for (const action of actions) {
        const { name, input } = action.contract
        own('action', name, this.#actions)
        if (!(input instanceof z.ZodObject)) fail(`action "${name}" must take a z.object() input`)
        try {
          actionSchemas(action.contract)
        } catch (err) {
          fail(`action "${name}" has a schema JSON Schema can't express (${String(err)})`)
        }
        this.#actions.set(name, action)
        for (const alias of action.contract.aliases ?? []) {
          // Its own prefix only, so no plugin can take over another's action by an alias.
          if (ownerOf(alias) !== id) fail(`action alias "${alias}" must start with "${id}."`)
          if (this.#actionAliases.has(alias)) fail(`action alias "${alias}" is listed twice`)
          this.#actionAliases.set(alias, name)
        }
      }
      for (const alias of this.#actionAliases.keys()) {
        if (this.#actions.has(alias)) fail(`action alias "${alias}" is also an action's name`)
      }
      const uses = manifest.uses ?? []
      const usesWrong = usesProblems(id, uses)
      for (const name of uses) {
        // Core's, but for an exact (name, portal) pair on PORTAL_CORE_ACTIONS (ADR-0037).
        if (RESERVED_IDS.has(ownerOf(name)) && !mayNameCoreAction(name, id)) {
          usesWrong.push(`"${name}" in uses is core's`)
        }
      }
      if (usesWrong.length > 0) fail(usesWrong.join('; '))
      for (const event of events) {
        own('event', event.topic, this.#events)
        // Named events carry ids, numbers, switches, enums and times only (ADR-0026, #205).
        if (isNamedEvent(event.topic)) {
          const problems = namedEventProblems(event)
          if (problems.length > 0) fail(problems.join('; '))
        }
        this.#events.set(event.topic, event)
        for (const alias of event.aliases ?? []) {
          // Its own prefix only, so no plugin can take over another's topic by an alias.
          if (ownerOf(alias) !== id) fail(`event alias "${alias}" must start with "${id}."`)
          if (this.#aliases.has(alias)) fail(`event alias "${alias}" is listed twice`)
          this.#aliases.set(alias, event.topic)
        }
      }
      for (const alias of this.#aliases.keys()) {
        if (this.#events.has(alias)) fail(`event alias "${alias}" is also an event's topic`)
      }
      const listens = manifest.listens ?? []
      const listensWrong = listensProblems(id, listens)
      if (listensWrong.length > 0) fail(listensWrong.join('; '))
      // A listener names one of its own events, or a topic its manifest listens to (ADR-0026).
      for (const def of listeners) {
        const mine = ownerOf(def.topic) === id
        if (mine && !this.#events.has(this.resolveTopic(def.topic))) {
          fail(`listener on "${def.topic}": it is not one of its events`)
        }
        if (!mine && !listens.includes(def.topic)) {
          fail(`listener on "${def.topic}": add the topic to the manifest's "listens" first`)
        }
        const slow = listenerTimeoutProblem(def.timeoutMs)
        if (slow !== null) fail(`listener on "${def.topic}": ${slow}`)
        listening.push({ pluginId: id, def })
      }
      for (const job of jobs) {
        own('job', job.name, this.#jobs)
        this.#jobs.set(job.name, job)
      }
      for (const def of commands) {
        const name = def.command
        if (!COMMAND_NAME.test(name)) fail(`command "/${name}" is not a valid Telegram command`)
        if (CORE_COMMANDS.has(name)) fail(`command "/${name}" is core's own`)
        const taken = this.#commands.get(name)
        if (taken !== undefined) {
          fail(
            taken.pluginId === id
              ? `command "/${name}" is defined twice`
              : `command "/${name}" is already "${taken.pluginId}"'s`,
          )
        }
        this.#commands.set(name, { pluginId: id, def })
      }
      for (const alert of alerts) {
        own('alert', alert.name, this.#alerts)
        this.#alerts.set(alert.name, alert)
      }
      if (manifest.master !== undefined) {
        const problems = masterProblems(id, manifest.master, {
          actions: actions.map((a) => ({ name: a.contract.name, mutates: a.contract.mutates })),
          commands: commands.map((c) => c.command),
          // A nudge's `resolveOn` names one of the portal's own declared events (#145).
          events: events.map((e) => e.topic),
          // `learns.quiet` asks the portal's `knows.active` (#513).
          active: plugin.knows?.active !== undefined,
        })
        if (problems.length > 0) fail(problems.join('; '))
      }
      // Default automations (#109) name only the portal's own events, alerts and actions, or
      // its `listens` and `uses`. Whether another portal's targets exist and fit is checked
      // when core loads them, since that portal may be off in this home.
      for (const def of automations) {
        own('automation', def.id, this.#automations)
        const at = (field: string, problem: string) =>
          fail(`automation "${def.id}" ${field}: ${problem}`)
        const names = specNames(def.spec)
        for (const { name, at: field } of names.topics) {
          if (ownerOf(name) === id) {
            if (!this.#events.has(this.resolveTopic(name))) at(field, `"${name}" isn't its event`)
          } else if (!listens.includes(name)) {
            at(field, `add "${name}" to the manifest's "listens" first`)
          }
        }
        for (const { name, at: field } of names.actions) {
          if (ownerOf(name) === id) {
            const action = this.#actions.get(this.resolveAction(name))
            if (action === undefined) at(field, `"${name}" isn't its action`)
            if (action?.contract.automatable === false) {
              at(field, `"${name}" is marked automatable: false`)
            }
          } else if (!uses.includes(name)) {
            at(field, `add "${name}" to the manifest's "uses" first`)
          }
        }
        for (const { name, at: field } of names.alerts) {
          if (!this.#alerts.has(name) || ownerOf(name) !== id) {
            at(field, `"${name}" isn't one of its alerts`)
          }
        }
        this.#automations.set(def.id, { pluginId: id, def })
      }
    }
    // Resolved once every plugin's aliases are known: a target may come after its listener.
    for (const { manifest } of plugins) {
      const topics = (manifest.listens ?? []).map((t) => this.resolveTopic(t))
      this.#listens.set(manifest.id, new Set(topics))
      const actions = (manifest.uses ?? []).map((a) => this.resolveAction(a))
      this.#uses.set(manifest.id, new Set(actions))
    }
    for (const { pluginId, def } of listening) {
      this.#listeners.push({ pluginId, def, topic: this.resolveTopic(def.topic) })
    }
  }

  /** The event's topic now, for a topic or an old alias of one. */
  resolveTopic(topic: string): string {
    return this.#aliases.get(topic) ?? topic
  }

  /** The topics a running plugin's manifest `listens` to, aliases resolved; none for others. */
  listensOf(id: string): ReadonlySet<string> {
    return this.#listens.get(id) ?? new Set()
  }

  /** The action's name now, for a name or an old alias of one. */
  resolveAction(name: string): string {
    return this.#actionAliases.get(name) ?? name
  }

  /** The actions a running plugin's manifest `uses`, aliases resolved; none for others. */
  usesOf(id: string): ReadonlySet<string> {
    return this.#uses.get(id) ?? new Set()
  }

  /** Every running plugin's default automations (#109), in plugin order. */
  get automations(): readonly PluginAutomation[] {
    return [...this.#automations.values()]
  }

  /** Every running plugin's listeners, in plugin order. */
  get listeners(): readonly PluginListener[] {
    return this.#listeners
  }

  /** The compiled-in plugin with this id, when it's switched off in this home. */
  offPlugin(id: string): PluginDef | undefined {
    return this.#off.get(id)
  }

  /** What a portal declares, running or switched off (#291); undefined for an unknown id. */
  declarationsOf(id: string): PortalDeclarations | undefined {
    const running = this.plugins.find((p) => p.manifest.id === id)
    const def = running ?? this.#off.get(id)
    if (def === undefined) return undefined
    const { topics, actions } = this.#allAliases()
    const { manifest } = def
    return {
      id,
      name: manifest.name,
      on: running !== undefined,
      events: def.events,
      actions: def.actions.map((a) => a.contract),
      uses: (manifest.uses ?? []).map((a) => actions.get(a) ?? a),
      listens: (manifest.listens ?? []).map((t) => topics.get(t) ?? t),
      alerts: def.alerts.map((a) => a.name),
      automations: def.automations,
    }
  }

  /** Every compiled-in portal's declarations, running ones first, in plugin order. */
  declarations(): PortalDeclarations[] {
    const ids = [...this.plugins.map((p) => p.manifest.id), ...this.#off.keys()]
    return ids.flatMap((id) => this.declarationsOf(id) ?? [])
  }

  /** Old name → name now, over running and switched-off portals alike. */
  #allAliases(): { topics: Map<string, string>; actions: Map<string, string> } {
    const topics = new Map<string, string>()
    const actions = new Map<string, string>()
    for (const def of [...this.plugins, ...this.#off.values()]) {
      for (const e of def.events) for (const a of e.aliases ?? []) topics.set(a, e.topic)
      for (const { contract: c } of def.actions) {
        for (const a of c.aliases ?? []) actions.set(a, c.name)
      }
    }
    return { topics, actions }
  }

  /** The switched-off plugin whose Telegram command this is, if one's is. */
  offCommand(name: string): PluginDef | undefined {
    return this.#commands.has(name) ? undefined : this.#offCommands.get(name)
  }

  /** Every plugin's alerts (ADR-0015), in plugin order. */
  get alerts(): AlertDef[] {
    return [...this.#alerts.values()]
  }

  /** Every plugin's Telegram commands, in plugin order. */
  get commands(): PluginCommand[] {
    return [...this.#commands.values()]
  }

  command(name: string): PluginCommand | undefined {
    return this.#commands.get(name)
  }

  get actions(): ActionImpl[] {
    return [...this.#actions.values()]
  }

  /** The action by its name or an old alias of it. */
  action(name: string): ActionImpl | undefined {
    return this.#actions.get(this.resolveAction(name))
  }

  event(topic: string): EventContract | undefined {
    return this.#events.get(topic)
  }

  get jobs(): JobDef[] {
    return [...this.#jobs.values()]
  }

  /** Each plugin's migrations, applied after core's. */
  migrationSources(): MigrationSource[] {
    return this.plugins.flatMap(({ manifest, migrations }) =>
      migrations === null ? [] : [{ owner: manifest.id, dir: fileURLToPath(migrations) }],
    )
  }
}
